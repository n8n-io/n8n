/**
 * API key header resolution shared between the credential's authenticate
 * function and the request/connection-test code paths.
 *
 * Kept free of node-level imports so the credential file can use it without
 * pulling in the request builder.
 */

import { sanitizeHeaderValue } from './SecurityUtils';

/** Default header name used by the SAP Business Accelerator Hub */
export const DEFAULT_API_KEY_HEADER = 'APIKey';

/** Minimal shape needed to resolve the API key header */
export interface IApiKeyCredentialFields {
	authentication?: string;
	apiKey?: string;
	headerName?: string;
}

/**
 * Resolve the API key header for credentials configured with API key auth.
 *
 * Returns null for every other authentication mode. Unlike custom headers the
 * configured name keeps its original casing — HTTP header names are
 * case-insensitive per RFC 7230, but some gateways are written against the
 * documented spelling.
 */
export function getApiKeyHeader(
	credentials: IApiKeyCredentialFields | undefined,
): { name: string; value: string } | null {
	if (credentials?.authentication !== 'apiKey' || !credentials.apiKey) {
		return null;
	}

	const configuredName = (credentials.headerName || '').trim();
	const name = /^[A-Za-z0-9-]+$/.test(configuredName) ? configuredName : DEFAULT_API_KEY_HEADER;

	return { name, value: sanitizeHeaderValue(credentials.apiKey) };
}
