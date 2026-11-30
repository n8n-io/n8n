/** The scope that lets an MCP client fetch a Gateway credits token. */
export const GATEWAY_TOKEN_SCOPE = 'aiGateway:token';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * Whether an authorization code sent to this redirect URI stays on the user's own computer
 * (an app such as the Nod desktop app) or reaches an origin the operator allowlisted. A client
 * registration can claim any name, so the redirect URI is the only part n8n can rely on.
 */
export function isGatewayTokenRedirectUri(
	redirectUri: string,
	allowedOrigins: readonly string[],
): boolean {
	let url: URL;
	try {
		url = new URL(redirectUri);
	} catch {
		return false;
	}
	if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return true;
	return url.protocol === 'https:' && allowedOrigins.includes(url.origin);
}

/** Every registered redirect URI must qualify, so no code for this client can go elsewhere. */
export function canClientHoldGatewayToken(
	redirectUris: readonly string[],
	allowedOrigins: readonly string[],
): boolean {
	return (
		redirectUris.length > 0 &&
		redirectUris.every((uri) => isGatewayTokenRedirectUri(uri, allowedOrigins))
	);
}
