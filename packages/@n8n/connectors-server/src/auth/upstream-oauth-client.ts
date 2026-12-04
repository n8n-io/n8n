import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import {
	type OAuthClientInformationMixed,
	OAuthClientInformationFullSchema,
	type OAuthClientMetadata,
	type OAuthTokens,
	OAuthTokensSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { isRecord } from '@n8n/utils/is-record';

import type { Config } from '../config';

/** Where upstream authorization servers send the browser back after the sign-in. */
export function upstreamRedirectUrl(config: Pick<Config, 'publicUrl'>): string {
	return `${config.publicUrl}/oauth/upstream/callback`;
}

/** What n8n Connectors keeps for an OAuth client of an upstream MCP server. */
export interface UpstreamOAuthState {
	client?: OAuthClientInformationMixed;
	tokens?: OAuthTokens;
	codeVerifier?: string;
}

/** Reads a stored state. Values that do not parse are dropped, so the user signs in again. */
export function parseUpstreamOAuthState(value: unknown): UpstreamOAuthState {
	if (!isRecord(value)) return {};
	const client = OAuthClientInformationFullSchema.partial({ redirect_uris: true }).safeParse(
		value.client,
	);
	const tokens = OAuthTokensSchema.safeParse(value.tokens);
	return {
		...(client.success ? { client: client.data } : {}),
		...(tokens.success ? { tokens: tokens.data } : {}),
		...(typeof value.codeVerifier === 'string' ? { codeVerifier: value.codeVerifier } : {}),
	};
}

/** The upstream server needs a new sign-in, for example because the refresh token expired. */
export class ReauthorizationRequiredError extends Error {
	constructor() {
		super('The sign-in to the service expired');
	}
}

interface Options {
	redirectUrl: string;
	scope?: string;
	/** `false` for tool calls: they can refresh tokens, but cannot send the user to sign in. */
	interactive: boolean;
	/** The OAuth `state` of the authorization request. */
	state?: string;
	load(): UpstreamOAuthState;
	save(state: UpstreamOAuthState): void;
}

/**
 * The MCP SDK's OAuth client hooks, backed by storage that the caller provides.
 * The SDK does discovery, dynamic client registration, PKCE and token refresh.
 */
export class UpstreamOAuthClient implements OAuthClientProvider {
	/** Set when the SDK wants to send the user to the authorization server. */
	authorizationUrl?: URL;

	constructor(private readonly options: Options) {}

	get redirectUrl() {
		return this.options.redirectUrl;
	}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: 'n8n Connectors',
			redirect_uris: [this.options.redirectUrl],
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			...(this.options.scope ? { scope: this.options.scope } : {}),
		};
	}

	state() {
		return this.options.state ?? '';
	}

	clientInformation() {
		return this.options.load().client;
	}

	saveClientInformation(client: OAuthClientInformationMixed) {
		this.options.save({ ...this.options.load(), client });
	}

	tokens() {
		return this.options.load().tokens;
	}

	saveTokens(tokens: OAuthTokens) {
		this.options.save({ ...this.options.load(), tokens });
	}

	redirectToAuthorization(url: URL) {
		if (!this.options.interactive) throw new ReauthorizationRequiredError();
		this.authorizationUrl = url;
	}

	saveCodeVerifier(codeVerifier: string) {
		this.options.save({ ...this.options.load(), codeVerifier });
	}

	codeVerifier() {
		const verifier = this.options.load().codeVerifier;
		if (!verifier) throw new Error('The OAuth flow has no code verifier');
		return verifier;
	}

	invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
		const { client, tokens, codeVerifier } = this.options.load();
		if (scope === 'all') this.options.save({});
		else if (scope === 'client') this.options.save({ tokens, codeVerifier });
		else if (scope === 'tokens') this.options.save({ client, codeVerifier });
		else if (scope === 'verifier') this.options.save({ client, tokens });
	}
}
