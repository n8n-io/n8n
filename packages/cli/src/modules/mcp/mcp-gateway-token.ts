import { MCP_GATEWAY_TOKEN_SCOPE } from '@n8n/api-types';

/** The scope that lets an MCP client fetch a Gateway credits token. */
export const GATEWAY_TOKEN_SCOPE = MCP_GATEWAY_TOKEN_SCOPE;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * Whether an authorization code sent to this redirect URI stays on the user's own computer
 * (an app such as the Nod desktop app, on any port) or reaches a URI the operator allowlisted.
 * Allowlisted URIs must match exactly. A client registration can claim any name, so the
 * redirect URI is the only part n8n can rely on.
 */
export function isGatewayTokenRedirectUri(
	redirectUri: string,
	allowedRedirectUris: readonly string[],
): boolean {
	let url: URL;
	try {
		url = new URL(redirectUri);
	} catch {
		return false;
	}
	if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return true;
	return url.protocol === 'https:' && allowedRedirectUris.includes(url.href);
}

/**
 * Every registered redirect URI must qualify, so no code for this client can go elsewhere.
 * The consent screen and the token endpoint both use this check, so a user is never asked
 * to grant a scope that the endpoint then refuses.
 */
export function canClientHoldGatewayToken(
	redirectUris: readonly string[],
	allowedRedirectUris: readonly string[],
): boolean {
	return (
		redirectUris.length > 0 &&
		redirectUris.every((uri) => isGatewayTokenRedirectUri(uri, allowedRedirectUris))
	);
}
