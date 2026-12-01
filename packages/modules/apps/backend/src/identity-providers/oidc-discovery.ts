import type { Configuration } from 'openid-client';

/** Reads the OIDC metadata of an issuer. A missing secret makes a public client. */
export async function discoverOidc(
	issuer: string,
	clientId: string,
	clientSecret: string | undefined,
): Promise<Configuration> {
	const client = await import('openid-client');
	return clientSecret
		? await client.discovery(new URL(issuer), clientId, clientSecret)
		: await client.discovery(new URL(issuer), clientId, undefined, client.None());
}
