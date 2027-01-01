import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

import { isSameUrl } from '../api-url';
import { ApiError } from '../api-error';
import type { OAuthSession } from '../config';

/** Shorter than the stale time of the config lock, because a refresh runs under that lock. */
const REQUEST_TIMEOUT_MS = 8_000;

export const REDIRECT_PATH = '/callback';
/** The server ignores the port of a loopback redirect URI, so one registration fits every port. */
export const REGISTERED_REDIRECT_URI = `http://127.0.0.1${REDIRECT_PATH}`;

export interface AuthorizationServer {
	resource: string;
	issuer: string;
	authorizationEndpoint: string;
	tokenEndpoint: string;
	registrationEndpoint: string;
	revocationEndpoint?: string;
}

export type OAuthTokens = Pick<OAuthSession, 'accessToken' | 'refreshToken' | 'expiresAt'>;

/** An error response from the authorization server. `code` is the OAuth `error` value. */
export class OAuthError extends Error {
	constructor(
		readonly status: number,
		readonly code: string | undefined,
		message: string,
	) {
		super(message);
		this.name = 'OAuthError';
	}
}

/** The instance does not offer browser sign-in for its public API. */
export class OAuthNotSupportedError extends Error {
	constructor() {
		super('This instance does not support browser sign-in');
		this.name = 'OAuthNotSupportedError';
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHttpUrl(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		URL.canParse(value) &&
		['http:', 'https:'].includes(new URL(value).protocol)
	);
}

async function send(url: string, init: RequestInit): Promise<Response> {
	try {
		return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new ApiError(
			0,
			`Could not connect to n8n at ${new URL(url).origin}`,
			`Connection error: ${message}. Check the URL and ensure the instance is running.`,
		);
	}
}

async function readJson(response: Response): Promise<Record<string, unknown> | undefined> {
	try {
		const body: unknown = await response.json();
		return isRecord(body) ? body : undefined;
	} catch {
		return undefined;
	}
}

/** Secrets are in the body, so a redirect to a different server must fail. */
async function post(url: string, body: URLSearchParams | string): Promise<Record<string, unknown>> {
	const response = await send(url, {
		method: 'POST',
		redirect: 'error',
		headers: {
			Accept: 'application/json',
			'Content-Type':
				typeof body === 'string' ? 'application/json' : 'application/x-www-form-urlencoded',
		},
		body,
	});
	const json = await readJson(response);
	if (!response.ok) {
		const code = typeof json?.error === 'string' ? json.error : undefined;
		const description = typeof json?.error_description === 'string' ? json.error_description : code;
		throw new OAuthError(
			response.status,
			code,
			description ?? `The sign-in server answered with status ${response.status}`,
		);
	}
	return json ?? {};
}

async function getMetadata(url: string): Promise<Record<string, unknown>> {
	const response = await send(url, { headers: { Accept: 'application/json' } });
	if (response.status === 429 || response.status >= 500) {
		throw new ApiError(
			response.status,
			'Could not read the sign-in settings of the instance',
			'Try again later.',
		);
	}
	// An older instance answers with a 404 or with the HTML of the editor.
	const metadata = response.ok ? await readJson(response) : undefined;
	if (!metadata) throw new OAuthNotSupportedError();
	return metadata;
}

/** Find the authorization server of the instance for its public API. */
export async function discover(instanceUrl: string, apiUrl: string): Promise<AuthorizationServer> {
	const resourceMetadata = await getMetadata(
		`${instanceUrl}/.well-known/oauth-protected-resource${new URL(apiUrl).pathname}`,
	);
	const { resource, authorization_servers: servers } = resourceMetadata;
	if (typeof resource !== 'string' || !Array.isArray(servers)) throw new OAuthNotSupportedError();

	// Without this check, a fake instance can name a real one here, let the user approve
	// access there, and then receive the token (RFC 9728, section 3.3).
	if (!isSameUrl(resource, apiUrl)) {
		throw new ApiError(
			0,
			`The instance reports a different address: ${resource}`,
			"Log in with that address, or correct N8N_EDITOR_BASE_URL on the instance. You can also run 'n8n-cli login --api-key'.",
		);
	}

	// The list can also hold external identity providers. The CLI uses the instance itself.
	if (!servers.some((server) => typeof server === 'string' && isSameUrl(server, instanceUrl))) {
		throw new OAuthNotSupportedError();
	}

	const server = await getMetadata(`${instanceUrl}/.well-known/oauth-authorization-server`);
	if (
		typeof server.issuer !== 'string' ||
		!isSameUrl(server.issuer, instanceUrl) ||
		!isHttpUrl(server.authorization_endpoint) ||
		!isHttpUrl(server.token_endpoint) ||
		!isHttpUrl(server.registration_endpoint)
	) {
		throw new OAuthNotSupportedError();
	}

	return {
		resource,
		issuer: server.issuer,
		authorizationEndpoint: server.authorization_endpoint,
		tokenEndpoint: server.token_endpoint,
		registrationEndpoint: server.registration_endpoint,
		...(isHttpUrl(server.revocation_endpoint) && {
			revocationEndpoint: server.revocation_endpoint,
		}),
	};
}

/** Each computer registers its own client, so the name helps a user find the one to revoke. */
function clientName(): string {
	// The rest of the host name is the network domain, for example `.local`.
	const computer = hostname().split('.')[0].slice(0, 63);
	return computer ? `n8n CLI (${computer})` : 'n8n CLI';
}

export async function registerClient(server: AuthorizationServer): Promise<string> {
	const client = await post(
		server.registrationEndpoint,
		JSON.stringify({
			client_name: clientName(),
			redirect_uris: [REGISTERED_REDIRECT_URI],
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
		}),
	);
	if (typeof client.client_id !== 'string') {
		throw new Error('The instance did not return a client ID');
	}
	return client.client_id;
}

/**
 * Whether the server still has this client. The authorize endpoint reports an unknown client
 * only in the browser. The revoke endpoint checks the client first and accepts any token.
 */
export async function isClientRegistered(
	server: AuthorizationServer,
	clientId: string,
): Promise<boolean> {
	if (!server.revocationEndpoint) return true;
	try {
		await post(
			server.revocationEndpoint,
			new URLSearchParams({ client_id: clientId, token: 'client-check' }),
		);
		return true;
	} catch (error) {
		if (error instanceof OAuthError) return error.code !== 'invalid_client';
		throw error;
	}
}

export function createPkce(): { verifier: string; challenge: string } {
	const verifier = randomBytes(32).toString('base64url');
	return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function createState(): string {
	return randomBytes(32).toString('base64url');
}

/** `scope` is left out, so the consent screen offers every scope that the user's role allows. */
export function buildAuthorizationUrl(
	server: AuthorizationServer,
	params: { clientId: string; redirectUri: string; state: string; challenge: string },
): string {
	const url = new URL(server.authorizationEndpoint);
	url.searchParams.set('response_type', 'code');
	url.searchParams.set('client_id', params.clientId);
	url.searchParams.set('redirect_uri', params.redirectUri);
	url.searchParams.set('state', params.state);
	url.searchParams.set('code_challenge', params.challenge);
	url.searchParams.set('code_challenge_method', 'S256');
	url.searchParams.set('resource', server.resource);
	return url.href;
}

async function requestTokens(tokenEndpoint: string, params: Record<string, string>) {
	const body = await post(tokenEndpoint, new URLSearchParams(params));
	if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') {
		throw new Error('The instance did not return the expected tokens');
	}
	const expiresInSeconds = typeof body.expires_in === 'number' ? body.expires_in : 3600;
	return {
		accessToken: body.access_token,
		refreshToken: body.refresh_token,
		expiresAt: Date.now() + expiresInSeconds * 1000,
	} satisfies OAuthTokens;
}

export async function exchangeCode(
	server: AuthorizationServer,
	params: { clientId: string; code: string; redirectUri: string; verifier: string },
): Promise<OAuthTokens> {
	return await requestTokens(server.tokenEndpoint, {
		grant_type: 'authorization_code',
		client_id: params.clientId,
		code: params.code,
		redirect_uri: params.redirectUri,
		code_verifier: params.verifier,
		resource: server.resource,
	});
}

export async function refreshTokens(session: OAuthSession): Promise<OAuthTokens> {
	return await requestTokens(session.tokenEndpoint, {
		grant_type: 'refresh_token',
		client_id: session.clientId,
		refresh_token: session.refreshToken,
		resource: session.resource,
	});
}

/** End the session on the server. Returns false when the server did not confirm it. */
export async function revokeSession(session: OAuthSession): Promise<boolean> {
	if (!session.revocationEndpoint) return false;
	try {
		await post(
			session.revocationEndpoint,
			new URLSearchParams({
				client_id: session.clientId,
				token: session.refreshToken,
				token_type_hint: 'refresh_token',
			}),
		);
		return true;
	} catch (error) {
		// The server deletes the sessions of a client together with the client.
		return error instanceof OAuthError && error.code === 'invalid_client';
	}
}
