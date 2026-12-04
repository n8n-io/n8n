import type {
	CreateN8nInstanceBody,
	ImportResultDto,
	N8nCredentialDto,
	N8nInstanceDto,
	TestResultDto,
} from '@n8n/connectors-manifest';
import { getN8nCredentialTypeName, isApiKeyAuthMethod } from '@n8n/connectors-manifest';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { isRecord } from '@n8n/utils/is-record';
import { compactDecrypt, exportJWK, generateKeyPair } from 'jose';
import { z } from 'zod';

import {
	parseUpstreamOAuthState,
	ReauthorizationRequiredError,
	UpstreamOAuthClient,
	type UpstreamOAuthState,
	upstreamRedirectUrl,
} from '../auth/upstream-oauth-client';
import type { Config } from '../config';
import type { SecretBox } from '../crypto';
import type { N8nInstance, Store } from '../db/store';
import { badRequest, errorMessage, HttpError, notFound } from '../errors';
import type { RegistryService } from '../registry/registry.service';
import type { ConnectionService } from './connection.service';

const credentialListSchema = z.object({
	data: z.array(z.object({ id: z.string(), name: z.string(), type: z.string() }).passthrough()),
	nextCursor: z.string().nullish(),
});

const exportResponseSchema = z.object({
	data: z.array(z.object({ id: z.string(), name: z.string(), type: z.string(), jwe: z.string() })),
});

const EXPORT_KEY_ALG = 'ECDH-ES+A256KW';
const MAX_CREDENTIAL_PAGES = 20;

/** The access that n8n Connectors asks for when the user signs in to n8n. */
export const N8N_OAUTH_SCOPE = 'credential:list credential:export';

/** The n8n public API is the OAuth protected resource. */
export function n8nResourceUrl(instanceUrl: string): string {
	return `${instanceUrl}/api/v1`;
}

/** Checks an n8n URL and removes a trailing slash. */
export function normalizeN8nUrl(value: string): string {
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		throw badRequest('Enter a valid URL, for example http://localhost:5678');
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw badRequest('The URL must start with http:// or https://');
	}
	return url.origin + url.pathname.replace(/\/+$/, '');
}

/** Talks to n8n instances: lists credentials and imports them as connections. */
export class N8nService {
	constructor(
		private readonly store: Store,
		private readonly secrets: SecretBox,
		private readonly registry: RegistryService,
		private readonly connections: ConnectionService,
		private readonly config: Config,
	) {}

	toDto(instance: N8nInstance): N8nInstanceDto {
		return {
			id: instance.id,
			name: instance.name,
			url: instance.url,
			authType: instance.authType,
			createdAt: instance.createdAt,
		};
	}

	list(ownerId: string): N8nInstanceDto[] {
		return this.store.listInstances(ownerId).map((i) => this.toDto(i));
	}

	get(ownerId: string, id: string): N8nInstance {
		const instance = this.store.findInstance(ownerId, id);
		if (!instance) throw notFound('n8n instance');
		return instance;
	}

	create(ownerId: string, body: CreateN8nInstanceBody): N8nInstance {
		return this.store.createInstance({
			ownerId,
			name: body.name,
			url: normalizeN8nUrl(body.url),
			authType: 'apiKey',
			encryptedData: this.secrets.encrypt(body.apiKey),
		});
	}

	private encryptOAuthState(state: UpstreamOAuthState): string {
		return this.secrets.encrypt({ oauth: { client: state.client, tokens: state.tokens } });
	}

	/**
	 * Stores a finished sign-in to n8n. A new sign-in to an existing instance replaces its
	 * credentials, also an API key. A new URL creates an instance named after its host.
	 */
	saveOAuthInstance(
		ownerId: string,
		input: {
			instanceId: string | null;
			url: string;
			name: string | null;
			state: UpstreamOAuthState;
		},
	): N8nInstance {
		const encryptedData = this.encryptOAuthState(input.state);
		if (input.instanceId) {
			this.get(ownerId, input.instanceId);
			this.store.updateInstanceAuth(ownerId, input.instanceId, 'oauth', encryptedData);
			return this.get(ownerId, input.instanceId);
		}
		return this.store.createInstance({
			ownerId,
			name: input.name ?? new URL(input.url).host,
			url: input.url,
			authType: 'oauth',
			encryptedData,
		});
	}

	/** The OAuth hooks of an instance. Refreshed tokens are written back to the database. */
	private oauthProvider(instance: N8nInstance) {
		return new UpstreamOAuthClient({
			redirectUrl: upstreamRedirectUrl(this.config),
			scope: N8N_OAUTH_SCOPE,
			interactive: false,
			load: () => {
				const stored = this.store.findInstanceData(instance.id);
				const data = stored ? this.secrets.decrypt(stored) : undefined;
				return parseUpstreamOAuthState(isRecord(data) ? data.oauth : undefined);
			},
			save: (state) => this.store.saveInstanceData(instance.id, this.encryptOAuthState(state)),
		});
	}

	/** The `Authorization` or API key header of an instance. */
	private authHeaders(instance: N8nInstance): Record<string, string> {
		if (instance.authType === 'oauth') {
			const token = this.oauthProvider(instance).tokens()?.access_token;
			// 409, not 401: the UI treats a 401 as an expired n8n Connectors session.
			if (!token) throw new HttpError(409, 'Reconnect the n8n instance: it has no token');
			return { Authorization: `Bearer ${token}` };
		}
		const apiKey = this.secrets.decrypt(instance.encryptedData);
		if (typeof apiKey !== 'string') throw new HttpError(500, 'The stored API key is not valid');
		return { 'X-N8N-API-KEY': apiKey };
	}

	/** Refreshes the access token of an instance. Returns `false` when the user must sign in again. */
	private async refresh(instance: N8nInstance): Promise<boolean> {
		try {
			const result = await auth(this.oauthProvider(instance), {
				serverUrl: n8nResourceUrl(instance.url),
				scope: N8N_OAUTH_SCOPE,
			});
			return result === 'AUTHORIZED';
		} catch (error) {
			if (error instanceof ReauthorizationRequiredError) return false;
			throw new HttpError(502, `Couldn't refresh the sign-in to n8n: ${errorMessage(error)}`);
		}
	}

	delete(ownerId: string, id: string) {
		if (!this.store.deleteInstance(ownerId, id)) throw notFound('n8n instance');
	}

	private async send(
		instance: N8nInstance,
		path: string,
		init?: { method: string; body: unknown },
	): Promise<Response> {
		try {
			return await fetch(`${n8nResourceUrl(instance.url)}${path}`, {
				method: init?.method ?? 'GET',
				headers: {
					...this.authHeaders(instance),
					Accept: 'application/json',
					...(init ? { 'Content-Type': 'application/json' } : {}),
				},
				body: init ? JSON.stringify(init.body) : undefined,
				signal: AbortSignal.timeout(this.config.requestTimeoutMs),
			});
		} catch (error) {
			throw new HttpError(502, `Could not reach n8n at ${instance.url}: ${errorMessage(error)}`);
		}
	}

	private async request(
		instance: N8nInstance,
		path: string,
		init?: { method: string; body: unknown },
	) {
		let response = await this.send(instance, path, init);
		if (response.status === 401 && instance.authType === 'oauth') {
			if (!(await this.refresh(instance))) {
				throw new HttpError(
					409,
					'The sign-in to n8n expired. Reconnect the n8n instance, then try again',
				);
			}
			response = await this.send(instance, path, init);
		}
		const text = await response.text();
		let body: unknown = text;
		try {
			body = JSON.parse(text);
		} catch {
			// Keep the text body.
		}
		if (!response.ok) {
			const detail = isRecord(body) && typeof body.message === 'string' ? `: ${body.message}` : '';
			const denied = response.status === 401 || response.status === 403;
			const hint = !denied
				? ''
				: instance.authType === 'oauth'
					? ' Reconnect the n8n instance and allow access to credentials.'
					: ' Check that the API key is valid and has the credential:list and credential:export scopes.';
			throw new HttpError(502, `n8n returned ${response.status}${detail}.${hint}`);
		}
		return body;
	}

	async test(ownerId: string, id: string): Promise<TestResultDto> {
		try {
			await this.request(this.get(ownerId, id), '/credentials?limit=1');
			return { ok: true, message: null };
		} catch (error) {
			return { ok: false, message: errorMessage(error) };
		}
	}

	/** Maps the n8n credential type names of the catalog to their integration and auth method. */
	private importableTypes(): Map<string, { slug: string; authMethodId: string }> {
		const types = new Map<string, { slug: string; authMethodId: string }>();
		for (const integration of this.registry.getCatalog().integrations) {
			// n8n generates credential types only for API key methods.
			for (const method of integration.manifest.auth.filter(isApiKeyAuthMethod)) {
				types.set(getN8nCredentialTypeName(integration.manifest.slug, method.id), {
					slug: integration.manifest.slug,
					authMethodId: method.id,
				});
			}
		}
		return types;
	}

	async listCredentials(ownerId: string, id: string): Promise<N8nCredentialDto[]> {
		const instance = this.get(ownerId, id);
		const types = this.importableTypes();
		const result: N8nCredentialDto[] = [];
		let cursor: string | null | undefined;
		for (let page = 0; page < MAX_CREDENTIAL_PAGES; page++) {
			const query = cursor ? `?limit=250&cursor=${encodeURIComponent(cursor)}` : '?limit=250';
			const parsed = credentialListSchema.safeParse(
				await this.request(instance, `/credentials${query}`),
			);
			if (!parsed.success) throw new HttpError(502, 'n8n returned an unexpected credential list');
			for (const credential of parsed.data.data) {
				const target = types.get(credential.type);
				if (!target) continue;
				result.push({
					id: credential.id,
					name: credential.name,
					type: credential.type,
					integrationSlug: target.slug,
					authMethodId: target.authMethodId,
					importedConnectionId:
						this.store.findConnectionBySource(ownerId, instance.id, credential.id)?.id ?? null,
				});
			}
			cursor = parsed.data.nextCursor;
			if (!cursor) break;
		}
		return result;
	}

	/**
	 * Imports credentials as connections. n8n encrypts each credential to a key
	 * pair that exists only for this import, so the secrets are never readable in transit.
	 */
	async importCredentials(
		ownerId: string,
		id: string,
		credentialIds: string[],
		onlyIntegration?: string,
	): Promise<ImportResultDto> {
		const instance = this.get(ownerId, id);
		if (credentialIds.length === 0) throw badRequest('Select at least one credential');
		const types = this.importableTypes();

		const { publicKey, privateKey } = await generateKeyPair(EXPORT_KEY_ALG, { crv: 'P-256' });
		const recipientPublicKey = await exportJWK(publicKey);
		const parsed = exportResponseSchema.safeParse(
			await this.request(instance, '/credentials/export', {
				method: 'POST',
				body: { ids: credentialIds, recipientPublicKey },
			}),
		);
		if (!parsed.success) throw new HttpError(502, 'n8n returned an unexpected export response');

		const result: ImportResultDto = { imported: [], errors: [] };
		for (const exported of parsed.data.data) {
			try {
				const target = types.get(exported.type);
				if (!target) throw new Error(`The catalog has no integration for type "${exported.type}"`);
				if (onlyIntegration && target.slug !== onlyIntegration) {
					throw new Error(`This credential is not a ${onlyIntegration} credential`);
				}
				const integration = this.registry.getIntegration(target.slug);
				if (!integration) throw new Error(`The catalog has no integration "${target.slug}"`);

				const { plaintext, protectedHeader } = await compactDecrypt(exported.jwe, privateKey);
				if (protectedHeader.alg !== EXPORT_KEY_ALG) throw new Error('Unexpected encryption');
				const decoded: unknown = JSON.parse(new TextDecoder().decode(plaintext));
				if (!isRecord(decoded)) throw new Error('The exported credential has no data');

				// Synthetic credential types use the manifest field names, so fields map 1:1.
				const data: Record<string, string> = {};
				for (const [key, value] of Object.entries(decoded)) {
					if (typeof value === 'string') data[key] = value;
					else if (typeof value === 'number' || typeof value === 'boolean')
						data[key] = value.toString();
				}
				const clean = this.connections.cleanData(integration, target.authMethodId, data);
				const encryptedData = this.secrets.encrypt(clean);

				const existing = this.store.findConnectionBySource(ownerId, instance.id, exported.id);
				if (existing) {
					// A second import of the same credential refreshes the existing connection.
					this.store.updateConnection(ownerId, existing.id, {
						encryptedData,
						sourceCredentialName: exported.name,
					});
				}
				const connection =
					existing ??
					this.store.createConnection({
						ownerId,
						integrationSlug: target.slug,
						authMethodId: target.authMethodId,
						name: `${exported.name} (from ${instance.name})`,
						encryptedData,
						source: 'n8n',
						sourceInstanceId: instance.id,
						sourceCredentialId: exported.id,
						sourceCredentialName: exported.name,
					});

				if (!existing) this.connections.activateIfFirst(ownerId, connection);
				const test = await this.connections.test(ownerId, connection.id);
				result.imported.push({
					connection: this.connections.toDto(this.connections.get(ownerId, connection.id)),
					test,
				});
			} catch (error) {
				result.errors.push({ credentialId: exported.id, message: errorMessage(error) });
			}
		}
		return result;
	}
}
