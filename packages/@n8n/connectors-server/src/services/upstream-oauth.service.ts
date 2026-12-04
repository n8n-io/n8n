import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
	StartN8nInstanceOAuthBody,
	StartUpstreamOAuthBody,
	StartUpstreamOAuthResultDto,
} from '@n8n/connectors-manifest';
import { isRecord } from '@n8n/utils/is-record';

import {
	parseUpstreamOAuthState,
	UpstreamOAuthClient,
	type UpstreamOAuthState,
	upstreamRedirectUrl,
} from '../auth/upstream-oauth-client';
import type { Config } from '../config';
import { generateToken, hashToken, type SecretBox } from '../crypto';
import type { Store, UpstreamOAuthFlow } from '../db/store';
import { badRequest, errorMessage, HttpError } from '../errors';
import type { RegistryService } from '../registry/registry.service';
import type { ConnectLinkService } from './connect-link.service';
import type { ConnectionService } from './connection.service';
import { N8N_OAUTH_SCOPE, n8nResourceUrl, normalizeN8nUrl, type N8nService } from './n8n.service';

const FLOW_TTL_MS = 10 * 60 * 1000;

/** Accepts only a path on this server, so the callback cannot send the browser elsewhere. */
function safeReturnPath(path: string): string {
	return path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\')
		? path
		: '/connections';
}

function withQuery(path: string, params: Record<string, string>): string {
	const url = new URL(path, 'http://localhost');
	for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
	return `${url.pathname}${url.search}`;
}

type FlowFields = Omit<UpstreamOAuthFlow, 'encryptedData' | 'expiresAt'>;

/**
 * Signs in to a server that uses OAuth: the MCP server of an integration, or the
 * public API of an n8n instance. The user signs in in the browser. n8n Connectors
 * registers itself as an OAuth client with dynamic client registration, once for
 * each server, and uses PKCE.
 */
export class UpstreamOAuthService {
	// Set after construction, because the n8n service depends on the connection service.
	n8n?: N8nService;

	constructor(
		private readonly store: Store,
		private readonly secrets: SecretBox,
		private readonly config: Config,
		private readonly registry: RegistryService,
		private readonly connections: ConnectionService,
		private readonly connectLinks: ConnectLinkService,
	) {}

	private integrationTarget(integrationSlug: string, authMethodId: string) {
		const integration = this.registry.getIntegration(integrationSlug);
		if (!integration) throw badRequest(`The catalog has no integration "${integrationSlug}"`);
		const method = integration.manifest.auth.find((m) => m.id === authMethodId);
		const binding = integration.manifest.mcp;
		if (method?.type !== 'mcpOAuth' || !binding?.auth.includes(method.id)) {
			throw badRequest(
				`"${authMethodId}" is not an OAuth sign-in of ${integration.manifest.title}`,
			);
		}
		return {
			title: integration.manifest.title,
			serverUrl: binding.url,
			scope: method.scopes?.join(' '),
		};
	}

	/** Where to sign in for a flow, and what to ask for. */
	private flowTarget(
		flow: Pick<UpstreamOAuthFlow, 'kind' | 'targetUrl' | 'integrationSlug' | 'authMethodId'>,
	) {
		if (flow.kind === 'n8nInstance') {
			if (!flow.targetUrl) throw new Error('The sign-in has no n8n URL');
			return { title: 'n8n', serverUrl: n8nResourceUrl(flow.targetUrl), scope: N8N_OAUTH_SCOPE };
		}
		return this.integrationTarget(flow.integrationSlug, flow.authMethodId);
	}

	/** One registration for each server and redirect URL. */
	private clientKey(serverUrl: string) {
		return `${serverUrl} ${upstreamRedirectUrl(this.config)}`;
	}

	private sharedClient(key: string): UpstreamOAuthState['client'] {
		const stored = this.store.findUpstreamOAuthClient(key);
		return stored
			? parseUpstreamOAuthState({ client: this.secrets.decrypt(stored) }).client
			: undefined;
	}

	private provider(
		key: string,
		scope: string | undefined,
		state: string,
		flow: { value: UpstreamOAuthState },
	) {
		return new UpstreamOAuthClient({
			redirectUrl: upstreamRedirectUrl(this.config),
			scope,
			interactive: true,
			state,
			load: () => flow.value,
			save: (next) => {
				if (next.client && next.client !== flow.value.client) {
					this.store.saveUpstreamOAuthClient(key, this.secrets.encrypt(next.client));
				} else if (!next.client && flow.value.client) {
					// The server rejected the client, so the next sign-in registers a new one.
					this.store.deleteUpstreamOAuthClient(key);
				}
				flow.value = next;
			},
		});
	}

	/** Gets the sign-in URL and stores the flow until the callback. */
	private async begin(fields: FlowFields): Promise<StartUpstreamOAuthResultDto> {
		const { title, serverUrl, scope } = this.flowTarget(fields);
		this.store.deleteExpiredUpstreamOAuthFlows();
		const key = this.clientKey(serverUrl);
		const state = generateToken('');
		const flow = { value: { client: this.sharedClient(key) } };
		const provider = this.provider(key, scope, state, flow);
		try {
			await auth(provider, { serverUrl, scope });
		} catch (error) {
			throw new HttpError(502, `Couldn't start the sign-in to ${title}: ${errorMessage(error)}`);
		}
		if (!provider.authorizationUrl) {
			throw new HttpError(502, `${title} did not return a sign-in page`);
		}
		this.store.createUpstreamOAuthFlow({
			...fields,
			stateHash: hashToken(state),
			encryptedData: this.secrets.encrypt(flow.value),
			expiresAt: new Date(Date.now() + FLOW_TTL_MS).toISOString(),
		});
		return { authorizationUrl: provider.authorizationUrl.href };
	}

	async start(userId: string, body: StartUpstreamOAuthBody): Promise<StartUpstreamOAuthResultDto> {
		this.integrationTarget(body.integrationSlug, body.authMethodId);
		const connectLinkHash = body.connectLinkCode
			? this.connectLinks.requirePending(userId, body.connectLinkCode, body.integrationSlug)
			: null;
		return await this.begin({
			userId,
			kind: 'integration',
			targetUrl: null,
			instanceId: null,
			integrationSlug: body.integrationSlug,
			authMethodId: body.authMethodId,
			name: body.name?.trim() || null,
			connectLinkHash,
			returnPath: safeReturnPath(body.returnPath),
		});
	}

	/** Signs in to an n8n instance, so n8n Connectors can list and export its credentials. */
	async startN8nInstance(
		userId: string,
		body: StartN8nInstanceOAuthBody,
	): Promise<StartUpstreamOAuthResultDto> {
		if (!this.n8n) throw new Error('The n8n service is not set');
		const existing = body.instanceId ? this.n8n.get(userId, body.instanceId) : undefined;
		const url = existing?.url ?? normalizeN8nUrl(body.url);
		return await this.begin({
			userId,
			kind: 'n8nInstance',
			targetUrl: url,
			instanceId: existing?.id ?? null,
			integrationSlug: '',
			authMethodId: '',
			name: body.name?.trim() || null,
			connectLinkHash: null,
			returnPath: safeReturnPath(body.returnPath ?? '/connections'),
		});
	}

	/**
	 * Handles the browser's return from the authorization server. Returns the path to
	 * send the browser to, with `oauth=connected` or `oauthError=<message>`.
	 */
	async finish(userId: string | undefined, query: Record<string, unknown>): Promise<string> {
		const state = typeof query.state === 'string' ? query.state : '';
		const flow = state ? this.store.takeUpstreamOAuthFlow(hashToken(state)) : undefined;
		if (!flow || new Date(flow.expiresAt).getTime() <= Date.now()) {
			return withQuery('/connections', {
				oauthError: 'The sign-in expired or was already used. Try again.',
			});
		}
		const fail = (message: string) => withQuery(flow.returnPath, { oauthError: message });
		if (flow.userId !== userId) return fail('Sign in to n8n Connectors as the same user.');
		if (typeof query.error === 'string') {
			const description =
				typeof query.error_description === 'string' ? query.error_description : query.error;
			return fail(`The sign-in was not allowed: ${description}`);
		}
		const code = typeof query.code === 'string' ? query.code : '';
		if (!code) return fail('The server returned no authorization code.');

		let target;
		try {
			target = this.flowTarget(flow);
		} catch (error) {
			return fail(errorMessage(error));
		}
		const decrypted = this.secrets.decrypt(flow.encryptedData);
		const stored = { value: parseUpstreamOAuthState(isRecord(decrypted) ? decrypted : {}) };
		const provider = this.provider(this.clientKey(target.serverUrl), target.scope, state, stored);
		try {
			await auth(provider, {
				serverUrl: target.serverUrl,
				authorizationCode: code,
				scope: target.scope,
			});
		} catch (error) {
			return fail(`Couldn't finish the sign-in to ${target.title}: ${errorMessage(error)}`);
		}
		if (!stored.value.tokens) return fail(`${target.title} returned no tokens.`);

		if (flow.kind === 'n8nInstance') return await this.finishN8nInstance(flow, stored.value, fail);
		return await this.finishConnection(flow, target.title, stored.value);
	}

	private async finishConnection(
		flow: UpstreamOAuthFlow,
		title: string,
		state: UpstreamOAuthState,
	): Promise<string> {
		const connection = this.connections.createOAuth(flow.userId, {
			integrationSlug: flow.integrationSlug,
			authMethodId: flow.authMethodId,
			name: flow.name ?? title,
			state,
		});
		if (flow.connectLinkHash) {
			this.connectLinks.useWithConnection(flow.userId, flow.connectLinkHash, connection);
		} else {
			this.connections.activateIfFirst(flow.userId, connection);
		}
		await this.connections.test(flow.userId, connection.id);
		return withQuery(flow.returnPath, { oauth: 'connected', connection: connection.id });
	}

	private async finishN8nInstance(
		flow: UpstreamOAuthFlow,
		state: UpstreamOAuthState,
		fail: (message: string) => string,
	): Promise<string> {
		if (!this.n8n || !flow.targetUrl) return fail('The sign-in has no n8n instance.');
		try {
			const instance = this.n8n.saveOAuthInstance(flow.userId, {
				instanceId: flow.instanceId,
				url: flow.targetUrl,
				name: flow.name,
				state,
			});
			return withQuery(flow.returnPath, { oauth: 'connected', instance: instance.id });
		} catch (error) {
			return fail(errorMessage(error));
		}
	}
}
