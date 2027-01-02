import type { OidcConfigDto } from '@n8n/api-types';
import {
	oidcTriggerFor,
	type TrustedSourceConfigInput,
	type TrustedSourceConfigLatest,
} from '@n8n/inbound-auth';

/**
 * The trusted-source config that mirrors the OIDC settings. Everything only the SSO login uses
 * goes in the `sso-login` block. `identity` keeps its defaults, so the provider can be shared with
 * other surfaces without carrying SSO-specific rules.
 *
 * With `onTriggers`, the source is also accepted on the trigger surface for access tokens with the
 * audience of the settings, the client ID when the settings have none. `authentication.client`
 * holds the SSO client, so a trigger can sign users in. The trigger surface also holds the user
 * claim of the settings, so the claim identifies only the trigger caller.
 */
export function fromOidcSettings(
	settings: OidcConfigDto,
	{ onTriggers = false }: { onTriggers?: boolean } = {},
): TrustedSourceConfigInput {
	const metadataUrl = httpsUrl(settings.discoveryEndpoint);
	const trigger = onTriggers ? oidcTriggerFor(settings) : undefined;
	return {
		version: 3,
		authentication: {
			type: 'oauth2',
			// The trusted-source schema requires https for a metadata URL, so an http provider gets
			// auto mode. In both modes, discovery fetches the endpoint of the `sso-login` block with
			// the network rules of the SSO login, which also allow an internal http provider.
			discovery: metadataUrl ? { mode: 'manual', metadataUrl } : { mode: 'auto' },
			keys: { kind: 'jwks-uri' },
			...(trigger && { client: trigger.client }),
		},
		surfaces: {
			'sso-login': { audiences: [settings.clientId] },
			...(trigger && { trigger: trigger.surface }),
		},
		'sso-login': {
			oidc: {
				enabled: settings.loginEnabled,
				emailVerifiedRequired: settings.emailVerifiedRequired,
				discoveryEndpoint: settings.discoveryEndpoint,
				clientId: settings.clientId,
				clientSecret: settings.clientSecret,
				prompt: settings.prompt,
				acrValues: settings.authenticationContextClassReference,
				additionalScopes: settings.additionalScopes,
				rpInitiatedLogoutEnabled: settings.rpInitiatedLogoutEnabled,
				accessTokenAudience: settings.accessTokenAudience || undefined,
				userClaim: settings.userClaim || undefined,
				// A new source gets all of them. A save over an existing source records its own list.
				givenTriggerSettings: trigger ? ['surface', 'client'] : [],
			},
		},
	};
}

/**
 * The URL with its scheme and host in lower case when it is https, because the metadata URL check
 * is case-sensitive. `undefined` for any other URL.
 */
function httpsUrl(value: string): string | undefined {
	const url = URL.parse(value);
	return url?.protocol === 'https:' ? url.href : undefined;
}

/** The OIDC settings a source holds, or `undefined` when it has no OIDC login. */
export function toOidcSettings(config: TrustedSourceConfigLatest): OidcConfigDto | undefined {
	const oidc = config['sso-login']?.oidc;
	if (!oidc) return undefined;
	return {
		clientId: oidc.clientId,
		clientSecret: oidc.clientSecret,
		discoveryEndpoint: oidc.discoveryEndpoint,
		loginEnabled: oidc.enabled,
		prompt: oidc.prompt,
		authenticationContextClassReference: oidc.acrValues,
		additionalScopes: oidc.additionalScopes,
		emailVerifiedRequired: oidc.emailVerifiedRequired,
		rpInitiatedLogoutEnabled: oidc.rpInitiatedLogoutEnabled,
		...(oidc.accessTokenAudience && { accessTokenAudience: oidc.accessTokenAudience }),
		...(oidc.userClaim && { userClaim: oidc.userClaim }),
	};
}
