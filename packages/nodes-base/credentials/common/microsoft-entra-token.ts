import { OperationalError } from '@n8n/errors';
import { buildClientAssertion, CLIENT_ASSERTION_TYPE } from '@n8n/utils/client-assertion';

import { getTokenRequestClient, hasAccessToken, TOKEN_REQUEST_TIMEOUT } from './token-request';

// A `tenantId` is either a GUID or a verified domain (e.g. `contoso.onmicrosoft.com`).
// Anything carrying `/ \ @ ? #` or whitespace is rejected so it cannot reshape the
// token URL path or turn into a confusing Microsoft 400.
const TENANT_ID_GUID = /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;
const TENANT_ID_DOMAIN = /^[A-Za-z0-9.-]+$/;

// Keep the rejection generic — never echo the value.
export function assertValidTenantId(tenantId: string): void {
	if (!TENANT_ID_GUID.test(tenantId) && !TENANT_ID_DOMAIN.test(tenantId)) {
		throw new OperationalError('Microsoft Entra tenant ID is not a valid GUID or domain');
	}
}

export interface EntraClientCredentials {
	authentication: string;
	clientId: string;
	clientSecret: string;
	privateKey: string;
	certificate: string;
}

/**
 * Returns the body fields that authenticate the client on a token request: a client
 * secret, or a client assertion signed with the certificate key. Every other way to
 * prove the client (a managed identity or federated assertion) is one more branch here.
 */
export function clientAuthenticationFields(
	credentials: EntraClientCredentials,
	tokenUrl: string,
): Record<string, string> {
	if (credentials.authentication === 'certificate') {
		return assertionFields(
			buildClientAssertion({
				clientId: credentials.clientId,
				accessTokenUri: tokenUrl,
				privateKey: credentials.privateKey,
				certificate: credentials.certificate,
			}),
		);
	}
	return { client_secret: credentials.clientSecret };
}

export function assertionFields(assertion: string): Record<string, string> {
	return { client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: assertion };
}

function aadstsCode(response: unknown): string {
	if (typeof response !== 'object' || response === null || !('error_codes' in response)) return '';
	const codes = response.error_codes;
	return Array.isArray(codes) && typeof codes[0] === 'number' ? ` (AADSTS${codes[0]})` : '';
}

/**
 * POSTs one token request to a Microsoft Entra token endpoint and returns the raw
 * `access_token`. The fields are sent in the given order.
 *
 * With a `tokenName`, a refused request rejects with the name and the AADSTS number
 * of the refusal. Without it, an HTTP error status rejects as the HTTP client does.
 */
export async function requestEntraToken(
	tokenUrl: string,
	fields: Record<string, string>,
	tokenName?: string,
): Promise<string> {
	// The token URL is a fixed Microsoft host plus a validated tenant path segment,
	// so the origin is not user-controlled — `fixed-vendor` keeps the SSRF guard off.
	const http = getTokenRequestClient('fixed-vendor');

	const response = await http.request({
		url: tokenUrl,
		method: 'POST',
		body: new URLSearchParams(fields).toString(),
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		json: true,
		timeout: TOKEN_REQUEST_TIMEOUT,
		...(tokenName ? { ignoreHttpStatusErrors: true } : {}),
	});

	// Static message only — an AADSTS error body can carry correlation IDs / reflected
	// material, so never interpolate or log the response, body, or credentials. The
	// AADSTS number is the one exception: it names the cause and carries no data.
	if (!hasAccessToken(response)) {
		throw new OperationalError(
			tokenName
				? `Microsoft Entra did not return the ${tokenName}${aadstsCode(response)}`
				: 'Microsoft Entra authentication did not return an access token',
		);
	}

	return response.access_token;
}
