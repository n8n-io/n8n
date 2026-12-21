/**
 * Why an OIDC login with the SSO trusted source flag on used the settings row and not the trusted
 * source. The values are bounded, because they go to telemetry.
 */
export type OidcLoginFallbackReason =
	/** The store read failed, or the inbound-auth-core module is not active. */
	| 'source-unreadable'
	/** No source, or more than one source, holds the OIDC login. */
	| 'no-holder'
	/** Discovery with the settings of the source failed. */
	| 'discovery-failed'
	/** The provider sent an error, and no code, to the callback. A cancel by the user does not count. */
	| 'idp-error'
	/** The code exchange failed, or openid-client refused the ID token. */
	| 'code-exchange-failed'
	/** The claims of the ID token could not be read, or there are none. */
	| 'token-invalid'
	/** The UserInfo request failed. */
	| 'userinfo-failed'
	/** Another step of the login start failed, for example the build of the authorization URL. */
	| 'unexpected-error';

/** The step of the OIDC flow where the fallback happened. */
export type OidcLoginFallbackStage = 'login-start' | 'callback' | 'logout' | 'test';

/** Where the settings of one OIDC login came from. */
export type OidcLoginPath = {
	path: 'trusted-source' | 'settings-row';
	fallbackReason?: OidcLoginFallbackReason;
};

/** Every reason. The record makes the compiler report a reason that is missing here. */
const FALLBACK_REASONS: Record<OidcLoginFallbackReason, true> = {
	'source-unreadable': true,
	'no-holder': true,
	'discovery-failed': true,
	'idp-error': true,
	'code-exchange-failed': true,
	'token-invalid': true,
	'userinfo-failed': true,
	'unexpected-error': true,
};

const isFallbackReason = (value: unknown): value is OidcLoginFallbackReason =>
	typeof value === 'string' && Object.hasOwn(FALLBACK_REASONS, value);

/**
 * The path that a signed state carries, or `undefined`. A state without a path comes from a
 * start with the flag off, or from an older version.
 */
export function parseOidcLoginPath(
	path: unknown,
	fallbackReason: unknown,
): OidcLoginPath | undefined {
	if (path !== 'trusted-source' && path !== 'settings-row') return undefined;
	return isFallbackReason(fallbackReason) ? { path, fallbackReason } : { path };
}
