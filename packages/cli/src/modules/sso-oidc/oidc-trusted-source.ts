import type { OidcConfigDto } from '@n8n/api-types';
import type { TrustedSourceConfigInput, TrustedSourceConfigLatest } from '@n8n/inbound-auth';

/** The scopes of the SSO login, which the trigger sign-in also asks for. */
const scopesOf = (settings: OidcConfigDto): string[] =>
	['openid', 'email', 'profile', ...(settings.additionalScopes ?? '').split(/\s+/)].filter(
		(scope, index, all) => scope && all.indexOf(scope) === index,
	);

/**
 * The trusted-source config that mirrors the OIDC settings. Everything only the SSO login uses
 * goes in `login`. The source starts on every surface, with the SSO client as its own client, so
 * a trigger can select it and send visitors straight to the provider.
 */
export function fromOidcSettings(settings: OidcConfigDto): TrustedSourceConfigInput {
	return {
		version: 3,
		authentication: {
			type: 'oauth2',
			// The trusted-source schema requires https for a metadata URL. The SSO page also accepts an
			// internal http provider, so such a source falls back to discovery from its issuer.
			discovery: settings.discoveryEndpoint.startsWith('https://')
				? { mode: 'manual', metadataUrl: settings.discoveryEndpoint }
				: { mode: 'auto' },
			keys: { kind: 'jwks-uri' },
			// ID tokens carry `typ: JWT` (Keycloak) or no `typ` (Okta); access tokens carry `at+jwt`.
			allowedTokenTypes: ['JWT', 'at+jwt', 'application/at+jwt'],
			client: {
				kind: 'registered',
				clientId: settings.clientId,
				clientSecret: settings.clientSecret || undefined,
				scopes: scopesOf(settings),
			},
		},
		surfaces: {
			trigger: {},
			'public-api': {},
			'instance-mcp': {},
			apps: {},
			'mcp-servers': {},
			'sso-login': { audiences: [settings.clientId] },
		},
		login: {
			enabled: settings.loginEnabled,
			emailVerifiedRequired: settings.emailVerifiedRequired,
			oidc: {
				discoveryEndpoint: settings.discoveryEndpoint,
				clientId: settings.clientId,
				clientSecret: settings.clientSecret,
				prompt: settings.prompt,
				acrValues: settings.authenticationContextClassReference,
				additionalScopes: settings.additionalScopes,
				rpInitiatedLogoutEnabled: settings.rpInitiatedLogoutEnabled,
			},
		},
	};
}

/** The OIDC settings the login runs on, or `undefined` when the source has no OIDC login block. */
export function toOidcSettings(config: TrustedSourceConfigLatest): OidcConfigDto | undefined {
	const oidc = config.login?.oidc;
	if (!config.login || !oidc) return undefined;
	return {
		clientId: oidc.clientId,
		clientSecret: oidc.clientSecret,
		discoveryEndpoint: oidc.discoveryEndpoint,
		loginEnabled: config.login.enabled,
		prompt: oidc.prompt,
		authenticationContextClassReference: oidc.acrValues,
		additionalScopes: oidc.additionalScopes,
		emailVerifiedRequired: config.login.emailVerifiedRequired,
		rpInitiatedLogoutEnabled: oidc.rpInitiatedLogoutEnabled,
	};
}
