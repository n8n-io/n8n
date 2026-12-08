import type { OidcConfigDto } from '@n8n/api-types';
import {
	ssoClientOf,
	type TrustedSourceConfigInput,
	type TrustedSourceConfigLatest,
} from '@n8n/inbound-auth';

/**
 * The trusted-source config that mirrors the OIDC settings. Everything only the SSO login uses
 * goes in `login`. An empty client ID there means the login uses the source's own client. `authentication` and `identity` keep their defaults, so
 * the provider can later be shared with other surfaces without carrying SSO-specific rules.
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
			// The login verifies ID tokens, which carry `typ: JWT` (Keycloak), and the IdP's access
			// tokens once an admin adds a trigger surface.
			allowedTokenTypes: ['JWT', 'at+jwt', 'application/at+jwt'],
		},
		surfaces: { 'sso-login': settings.clientId ? { audiences: [settings.clientId] } : {} },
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

/**
 * The OIDC settings the login runs on, or `undefined` when the source has no OIDC login block.
 * The client is the effective one (`ssoClientOf`): empty when neither the login nor the source has
 * one.
 */
export function toOidcSettings(config: TrustedSourceConfigLatest): OidcConfigDto | undefined {
	const oidc = config.login?.oidc;
	if (!config.login || !oidc) return undefined;
	const client = ssoClientOf(config);
	return {
		clientId: client?.clientId ?? '',
		clientSecret: client?.clientSecret ?? '',
		discoveryEndpoint: oidc.discoveryEndpoint,
		loginEnabled: config.login.enabled,
		prompt: oidc.prompt,
		authenticationContextClassReference: oidc.acrValues,
		additionalScopes: oidc.additionalScopes,
		emailVerifiedRequired: config.login.emailVerifiedRequired,
		rpInitiatedLogoutEnabled: oidc.rpInitiatedLogoutEnabled,
	};
}
