import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import type { StartUpstreamOAuthBody, StartUpstreamOAuthResultDto } from '@n8n/connectors-manifest';
import { isRecord } from '@n8n/utils/is-record';

import {
	parseUpstreamOAuthState,
	UpstreamOAuthClient,
	type UpstreamOAuthState,
	upstreamRedirectUrl,
} from '../auth/upstream-oauth-client';
import type { Config } from '../config';
import { generateToken, hashToken, type SecretBox } from '../crypto';
import type { Store } from '../db/store';
import { badRequest, errorMessage, HttpError } from '../errors';
import type { RegistryService } from '../registry/registry.service';
import type { ConnectLinkService } from './connect-link.service';
import type { ConnectionService } from './connection.service';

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

/**
 * Connects an integration whose MCP server uses OAuth. The user signs in to the
 * service in the browser. n8n Connectors registers itself as an OAuth client with
 * dynamic client registration, once for each MCP server, and uses PKCE.
 */
export class UpstreamOAuthService {
	constructor(
		private readonly store: Store,
		private readonly secrets: SecretBox,
		private readonly config: Config,
		private readonly registry: RegistryService,
		private readonly connections: ConnectionService,
		private readonly connectLinks: ConnectLinkService,
	) {}

	private target(integrationSlug: string, authMethodId: string) {
		const integration = this.registry.getIntegration(integrationSlug);
		if (!integration) throw badRequest(`The catalog has no integration "${integrationSlug}"`);
		const method = integration.manifest.auth.find((m) => m.id === authMethodId);
		const binding = integration.manifest.mcp;
		if (method?.type !== 'mcpOAuth' || !binding?.auth.includes(method.id)) {
			throw badRequest(
				`"${authMethodId}" is not an OAuth sign-in of ${integration.manifest.title}`,
			);
		}
		return { integration, method, binding };
	}

	/** One registration for each MCP server and redirect URL. */
	private clientKey(mcpUrl: string) {
		return `${mcpUrl} ${upstreamRedirectUrl(this.config)}`;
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

	async start(userId: string, body: StartUpstreamOAuthBody): Promise<StartUpstreamOAuthResultDto> {
		const { integration, method, binding } = this.target(body.integrationSlug, body.authMethodId);
		const connectLinkHash = body.connectLinkCode
			? this.connectLinks.requirePending(userId, body.connectLinkCode, integration.manifest.slug)
			: null;
		this.store.deleteExpiredUpstreamOAuthFlows();

		const key = this.clientKey(binding.url);
		const state = generateToken('');
		const scope = method.scopes?.join(' ');
		const flow = { value: { client: this.sharedClient(key) } };
		const provider = this.provider(key, scope, state, flow);
		try {
			await auth(provider, { serverUrl: binding.url, scope });
		} catch (error) {
			throw new HttpError(
				502,
				`Couldn't start the sign-in to ${integration.manifest.title}: ${errorMessage(error)}`,
			);
		}
		if (!provider.authorizationUrl) {
			throw new HttpError(502, `${integration.manifest.title} did not return a sign-in page`);
		}

		this.store.createUpstreamOAuthFlow({
			stateHash: hashToken(state),
			userId,
			integrationSlug: integration.manifest.slug,
			authMethodId: method.id,
			name: body.name?.trim() || null,
			connectLinkHash,
			returnPath: safeReturnPath(body.returnPath),
			encryptedData: this.secrets.encrypt(flow.value),
			expiresAt: new Date(Date.now() + FLOW_TTL_MS).toISOString(),
		});
		return { authorizationUrl: provider.authorizationUrl.href };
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
			return fail(`The service did not allow the sign-in: ${description}`);
		}
		const code = typeof query.code === 'string' ? query.code : '';
		if (!code) return fail('The service returned no authorization code.');

		let integration;
		try {
			integration = this.target(flow.integrationSlug, flow.authMethodId);
		} catch (error) {
			return fail(errorMessage(error));
		}
		const { method, binding } = integration;
		const title = integration.integration.manifest.title;
		const decrypted = this.secrets.decrypt(flow.encryptedData);
		const stored = { value: parseUpstreamOAuthState(isRecord(decrypted) ? decrypted : {}) };
		const provider = this.provider(
			this.clientKey(binding.url),
			method.scopes?.join(' '),
			state,
			stored,
		);
		try {
			await auth(provider, {
				serverUrl: binding.url,
				authorizationCode: code,
				scope: method.scopes?.join(' '),
			});
		} catch (error) {
			return fail(`Couldn't finish the sign-in to ${title}: ${errorMessage(error)}`);
		}
		if (!stored.value.tokens) return fail(`${title} returned no tokens.`);

		const connection = this.connections.createOAuth(flow.userId, {
			integrationSlug: flow.integrationSlug,
			authMethodId: flow.authMethodId,
			name: flow.name ?? title,
			state: stored.value,
		});
		if (flow.connectLinkHash) {
			this.connectLinks.useWithConnection(flow.userId, flow.connectLinkHash, connection);
		} else {
			this.connections.activateIfFirst(flow.userId, connection);
		}
		await this.connections.test(flow.userId, connection.id);
		return withQuery(flow.returnPath, { oauth: 'connected', connection: connection.id });
	}
}
