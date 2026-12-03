import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
	InvalidGrantError,
	InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
	AuthorizationParams,
	OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
	type OAuthClientInformationFull,
	OAuthClientInformationFullSchema,
	type OAuthTokenRevocationRequest,
	type OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { AgentDto, OAuthDecisionDto, OAuthRequestDto } from '@n8n/connectors-manifest';
import type { Response } from 'express';

import type { Config } from '../config';
import { generateId, generateToken, hashToken } from '../crypto';
import type { OAuthRequest, Store } from '../db/store';
import { notFound } from '../errors';

const REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_S = 60 * 60;
const REFRESH_TOKEN_TTL_S = 30 * 24 * 60 * 60;

export const ACCESS_TOKEN_PREFIX = 'n8nc_at_';
const REFRESH_TOKEN_PREFIX = 'n8nc_rt_';
export const PERSONAL_TOKEN_PREFIX = 'n8nc_pat_';

/** The user and the agent name of a valid MCP token. */
export interface AgentIdentity {
	userId: string;
	agentName: string;
}

function isExpired(isoDate: string): boolean {
	return new Date(isoDate).getTime() <= Date.now();
}

function inSeconds(seconds: number): string {
	return new Date(Date.now() + seconds * 1000).toISOString();
}

/**
 * The OAuth authorization server for agents, stored in SQLite. The MCP SDK
 * handles the protocol: metadata, registration, PKCE checks and redirect URI checks.
 * Approval happens in the UI, so `authorize` only stores the request.
 */
export class OAuthProvider implements OAuthServerProvider {
	readonly clientsStore: OAuthRegisteredClientsStore;

	constructor(
		private readonly store: Store,
		private readonly config: Config,
	) {
		this.clientsStore = {
			getClient: (clientId) => this.getClient(clientId),
			registerClient: (client) => {
				// The SDK generates the client ID and passes it in, although the type omits it.
				const clientId =
					'client_id' in client && typeof client.client_id === 'string'
						? client.client_id
						: generateId();
				const full: OAuthClientInformationFull = {
					...client,
					client_id: clientId,
					client_id_issued_at: Math.floor(Date.now() / 1000),
				};
				this.store.createOAuthClient(full.client_id, JSON.stringify(full));
				return full;
			},
		};
	}

	getClient(clientId: string): OAuthClientInformationFull | undefined {
		const data = this.store.findOAuthClient(clientId);
		if (!data) return undefined;
		const parsed = OAuthClientInformationFullSchema.safeParse(JSON.parse(data));
		return parsed.success ? parsed.data : undefined;
	}

	clientName(clientId: string): string {
		const client = this.getClient(clientId);
		return client?.client_name?.trim() || 'Unnamed agent';
	}

	async authorize(
		client: OAuthClientInformationFull,
		params: AuthorizationParams,
		res: Response,
	): Promise<void> {
		const id = generateId();
		this.store.createOAuthRequest({
			id,
			clientId: client.client_id,
			redirectUri: params.redirectUri,
			state: params.state ?? null,
			codeChallenge: params.codeChallenge,
			resource: params.resource?.href ?? null,
			expiresAt: new Date(Date.now() + REQUEST_TTL_MS).toISOString(),
		});
		res.redirect(302, `/oauth/approve?request=${encodeURIComponent(id)}`);
	}

	private findRequest(id: string): OAuthRequest {
		const request = this.store.findOAuthRequest(id);
		if (!request || isExpired(request.expiresAt)) throw notFound('Authorization request');
		return request;
	}

	getRequest(id: string): OAuthRequestDto {
		const request = this.findRequest(id);
		return {
			id: request.id,
			clientName: this.clientName(request.clientId),
			redirectUri: request.redirectUri,
			expiresAt: request.expiresAt,
		};
	}

	/** Approves or denies a pending request. Returns where the browser goes next. */
	decide(id: string, userId: string, approve: boolean): OAuthDecisionDto {
		const request = this.findRequest(id);
		if (!this.store.deleteOAuthRequest(id)) throw notFound('Authorization request');
		const redirect = new URL(request.redirectUri);
		if (request.state !== null) redirect.searchParams.set('state', request.state);

		if (!approve) {
			redirect.searchParams.set('error', 'access_denied');
			redirect.searchParams.set('error_description', 'The user denied access');
			return { redirectUrl: redirect.href };
		}

		const code = generateToken('');
		this.store.createOAuthCode(hashToken(code), {
			clientId: request.clientId,
			userId,
			redirectUri: request.redirectUri,
			codeChallenge: request.codeChallenge,
			resource: request.resource,
			expiresAt: new Date(Date.now() + CODE_TTL_MS).toISOString(),
		});
		redirect.searchParams.set('code', code);
		return { redirectUrl: redirect.href };
	}

	async challengeForAuthorizationCode(
		client: OAuthClientInformationFull,
		authorizationCode: string,
	): Promise<string> {
		const code = this.store.findOAuthCode(hashToken(authorizationCode));
		if (!code || code.clientId !== client.client_id || isExpired(code.expiresAt)) {
			throw new InvalidGrantError('Invalid authorization code');
		}
		return code.codeChallenge;
	}

	private issueTokens(clientId: string, userId: string, resource: string | null): OAuthTokens {
		const accessToken = generateToken(ACCESS_TOKEN_PREFIX);
		const refreshToken = generateToken(REFRESH_TOKEN_PREFIX);
		this.store.createOAuthToken(hashToken(accessToken), {
			kind: 'access',
			clientId,
			userId,
			resource,
			expiresAt: inSeconds(ACCESS_TOKEN_TTL_S),
		});
		this.store.createOAuthToken(hashToken(refreshToken), {
			kind: 'refresh',
			clientId,
			userId,
			resource,
			expiresAt: inSeconds(REFRESH_TOKEN_TTL_S),
		});
		return {
			access_token: accessToken,
			token_type: 'Bearer',
			expires_in: ACCESS_TOKEN_TTL_S,
			refresh_token: refreshToken,
		};
	}

	async exchangeAuthorizationCode(
		client: OAuthClientInformationFull,
		authorizationCode: string,
		_codeVerifier?: string,
		redirectUri?: string,
	): Promise<OAuthTokens> {
		const codeHash = hashToken(authorizationCode);
		const code = this.store.findOAuthCode(codeHash);
		if (!code || code.clientId !== client.client_id || isExpired(code.expiresAt)) {
			throw new InvalidGrantError('Invalid authorization code');
		}
		if (redirectUri !== undefined && redirectUri !== code.redirectUri) {
			throw new InvalidGrantError('The redirect URI does not match the authorization request');
		}
		// Deleting the code first makes it single-use, even with parallel requests.
		if (!this.store.consumeOAuthCode(codeHash))
			throw new InvalidGrantError('Invalid authorization code');
		return this.issueTokens(client.client_id, code.userId, code.resource);
	}

	async exchangeRefreshToken(
		client: OAuthClientInformationFull,
		refreshToken: string,
	): Promise<OAuthTokens> {
		const tokenHash = hashToken(refreshToken);
		const token = this.store.findOAuthToken(tokenHash);
		if (
			!token ||
			token.kind !== 'refresh' ||
			token.clientId !== client.client_id ||
			isExpired(token.expiresAt)
		) {
			throw new InvalidGrantError('Invalid refresh token');
		}
		// Refresh tokens rotate: each one works once.
		if (!this.store.deleteOAuthToken(tokenHash))
			throw new InvalidGrantError('Invalid refresh token');
		return this.issueTokens(client.client_id, token.userId, token.resource);
	}

	async verifyAccessToken(token: string): Promise<AuthInfo> {
		const identity = this.resolveToken(token);
		if (!identity) throw new InvalidTokenError('Invalid or expired token');
		return {
			token,
			clientId: identity.clientId,
			scopes: [],
			expiresAt: identity.expiresAt,
			extra: { userId: identity.userId, agentName: identity.agentName },
		};
	}

	/** Resolves an OAuth access token or a personal access token. */
	private resolveToken(
		token: string,
	): (AgentIdentity & { clientId: string; expiresAt?: number }) | undefined {
		const tokenHash = hashToken(token);
		if (token.startsWith(PERSONAL_TOKEN_PREFIX)) {
			const personal = this.store.usePersonalToken(tokenHash);
			if (!personal) return undefined;
			return {
				userId: personal.userId,
				agentName: `Token: ${personal.name}`,
				clientId: `personal-token:${personal.id}`,
				// Personal tokens last until they are revoked. The SDK needs an expiry, so report one hour.
				expiresAt: Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_S,
			};
		}
		const access = this.store.findOAuthToken(tokenHash);
		if (!access || access.kind !== 'access' || isExpired(access.expiresAt)) return undefined;
		this.store.touchOAuthToken(tokenHash);
		return {
			userId: access.userId,
			agentName: this.clientName(access.clientId),
			clientId: access.clientId,
			expiresAt: Math.floor(new Date(access.expiresAt).getTime() / 1000),
		};
	}

	async revokeToken(
		client: OAuthClientInformationFull,
		request: OAuthTokenRevocationRequest,
	): Promise<void> {
		const tokenHash = hashToken(request.token);
		const token = this.store.findOAuthToken(tokenHash);
		if (token && token.clientId === client.client_id) this.store.deleteOAuthToken(tokenHash);
	}

	listAgents(userId: string): AgentDto[] {
		return this.store.listUserAgents(userId).map((agent) => {
			const client = this.getClient(agent.clientId);
			return {
				clientId: agent.clientId,
				name: client?.client_name?.trim() || 'Unnamed agent',
				redirectUris: client?.redirect_uris.map(String) ?? [],
				connectedAt: agent.connectedAt,
				lastUsedAt: agent.lastUsedAt,
			};
		});
	}

	revokeAgent(userId: string, clientId: string) {
		if (!this.store.deleteOAuthTokensOf(userId, clientId)) throw notFound('Agent');
	}

	get issuerUrl(): URL {
		return new URL(this.config.publicUrl);
	}
}
