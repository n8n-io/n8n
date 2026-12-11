/**
 * Standard RFC 6749 OAuth 2.0 error codes shared between the backend callback
 * handler and frontend OAuth error reporting.
 *
 * Reference: https://datatracker.ietf.org/doc/html/rfc6749#section-4.1.2.1
 */
export const OAUTH2_ERROR_CODES = [
	'invalid_request',
	'invalid_client',
	'invalid_grant',
	'unauthorized_client',
	'unsupported_grant_type',
	'access_denied',
	'unsupported_response_type',
	'invalid_scope',
	'server_error',
	'temporarily_unavailable',
] as const;

export type OAuth2ErrorCode = (typeof OAUTH2_ERROR_CODES)[number];

const OAUTH2_ERROR_CODE_SET: ReadonlySet<string> = new Set(OAUTH2_ERROR_CODES);

export function isOAuth2ErrorCode(value: unknown): value is OAuth2ErrorCode {
	return typeof value === 'string' && OAUTH2_ERROR_CODE_SET.has(value);
}
