import { UserError } from '@n8n/errors';

import type {
	Oauth2Authentication,
	OidcSsoLogin,
	SsoLoginSettings,
	TrustedSourceConfigLatest,
	TrustedSourceSurfaces,
} from './trusted-source-config';

/** A part of the `sso-login` block. One issuer can serve the login of several protocols. */
export type SsoLoginProtocol = keyof SsoLoginSettings;

/** The message that a trigger shows when the SSO login it uses is turned off. */
export const SSO_NOT_AVAILABLE_MESSAGE = 'SSO is not available';

/** A trigger cannot sign a user in: the SSO login that gave the trigger its source is turned off. */
export class SsoNotAvailableError extends UserError {
	constructor() {
		super(SSO_NOT_AVAILABLE_MESSAGE);
	}
}

type TriggerClient = NonNullable<Oauth2Authentication['client']>;
type SurfaceSettings = NonNullable<TrustedSourceSurfaces['trigger']>;

/**
 * The trigger surface settings and the client that a source holds. The OIDC settings save writes
 * both, so that triggers can use the SSO source. `undefined` means the source has none.
 */
export type OidcTrigger = { surface?: SurfaceSettings; client?: TriggerClient };

/** The scopes that a trigger asks for when it signs a user in with the client of the OIDC login. */
export const OIDC_TRIGGER_SCOPES = ['openid', 'email', 'profile'];

/**
 * What the OIDC login gives the triggers of its source: the SSO client, and the trigger surface
 * that accepts the tokens issued to that client.
 */
export const oidcTriggerFor = ({
	clientId,
	clientSecret,
}: Pick<OidcSsoLogin, 'clientId' | 'clientSecret'>): Required<OidcTrigger> => ({
	surface: { audiences: [clientId] },
	client: { kind: 'registered', clientId, clientSecret, scopes: [...OIDC_TRIGGER_SCOPES] },
});

/** The trigger surface settings and the client that `config` holds. */
export const oidcTriggerOf = (config: TrustedSourceConfigLatest): OidcTrigger => ({
	surface: config.surfaces.trigger,
	client: config.authentication.type === 'oauth2' ? config.authentication.client : undefined,
});

const isOidcTriggerSurface = (surface: SurfaceSettings | undefined, oidc: OidcSsoLogin) =>
	surface?.audiences?.length === 1 && surface.audiences[0] === oidc.clientId;

const isOidcTriggerClient = (client: TriggerClient | undefined, oidc: OidcSsoLogin) =>
	client?.kind === 'registered' && client.clientId === oidc.clientId;

/**
 * `config` with the trigger surface settings and the client of `trigger`. Only a value that
 * `config` does not have, or that the OIDC login of `config` gave, changes. When `trigger` has no
 * value for it, it goes. A value that an admin set stays, so an OIDC save keeps the trigger
 * settings of a source that the admin created for the same issuer.
 */
export function withOidcTrigger(
	config: TrustedSourceConfigLatest,
	trigger: OidcTrigger,
): TrustedSourceConfigLatest {
	const oidc = config['sso-login']?.oidc;
	let result = config;

	const { trigger: surface, ...otherSurfaces } = config.surfaces;
	if (surface === undefined || (oidc && isOidcTriggerSurface(surface, oidc))) {
		result = {
			...result,
			surfaces: trigger.surface ? { ...otherSurfaces, trigger: trigger.surface } : otherSurfaces,
		};
	}

	const { authentication } = config;
	if (authentication.type === 'oauth2') {
		const { client, ...withoutClient } = authentication;
		if (client === undefined || (oidc && isOidcTriggerClient(client, oidc))) {
			result = {
				...result,
				authentication: trigger.client
					? { ...withoutClient, client: trigger.client }
					: withoutClient,
			};
		}
	}
	return result;
}

/**
 * How a trigger signs the caller in: `bearer` checks a token that the caller sends, `redirect`
 * sends the caller to the IdP with the client of the source.
 */
export type TriggerSignIn = 'bearer' | 'redirect';

/**
 * Whether a trigger must refuse the source because SSO is not available: the OIDC login of the
 * source is turned off, and the sign-in uses a value that came from that login. Both sign-ins use
 * the trigger surface settings. Only the redirect sign-in uses the client, so a bearer token for
 * an audience that an admin set stays valid when the OIDC login gave only the client.
 */
export function isSsoTriggerUnavailable(
	config: TrustedSourceConfigLatest,
	signIn: TriggerSignIn,
): boolean {
	const oidc = config['sso-login']?.oidc;
	if (!oidc || oidc.enabled) return false;
	const { surface, client } = oidcTriggerOf(config);
	if (isOidcTriggerSurface(surface, oidc)) return true;
	return signIn === 'redirect' && isOidcTriggerClient(client, oidc);
}

/** Whether a source config holds the SSO login of any protocol, which only the SSO saves write. */
export const holdsSsoLogin = (config: TrustedSourceConfigLatest): boolean =>
	config['sso-login'] !== undefined || config.surfaces['sso-login'] !== undefined;

/** Whether a source config holds the SSO login of `protocol`. */
export const holdsSsoLoginOf = (
	config: TrustedSourceConfigLatest,
	protocol: SsoLoginProtocol,
): boolean => config['sso-login']?.[protocol] !== undefined;

/** Whether a user can sign in through an SSO login that a source config holds. */
export const isSsoLoginEnabled = (config: TrustedSourceConfigLatest): boolean =>
	Object.values(config['sso-login'] ?? {}).some((part) => part.enabled);

/** `config` with the `sso-login` block and surface of `owner`. Everything else comes from `config`. */
export const withSsoLoginOf = (
	config: TrustedSourceConfigLatest,
	owner: TrustedSourceConfigLatest,
): TrustedSourceConfigLatest => ({
	...config,
	surfaces: { ...config.surfaces, 'sso-login': owner.surfaces['sso-login'] ?? {} },
	'sso-login': owner['sso-login'],
});

/**
 * `config` with the `protocol` part of `owner`, and the settings that `owner` has for the
 * `sso-login` surface. The parts of other protocols stay, so one protocol's save does not
 * overwrite another's. Surface settings that `owner` does not have stay too: the SAML login has
 * no audience, so its save keeps the audience of the OIDC login.
 */
export function withSsoLoginPartOf<P extends SsoLoginProtocol>(
	config: TrustedSourceConfigLatest,
	owner: TrustedSourceConfigLatest,
	protocol: P,
): TrustedSourceConfigLatest {
	const parts: SsoLoginSettings = { ...config['sso-login'] };
	parts[protocol] = owner['sso-login']?.[protocol];
	return {
		...config,
		surfaces: {
			...config.surfaces,
			'sso-login': { ...config.surfaces['sso-login'], ...owner.surfaces['sso-login'] },
		},
		'sso-login': parts,
	};
}

/**
 * `config` without the `protocol` part, as a source holds it when that login moves to another
 * provider. The block and the surface go only when no protocol is left. Without the OIDC part, the
 * trigger surface settings and the client that the OIDC login gave go too.
 */
export function withoutSsoLoginPart(
	source: TrustedSourceConfigLatest,
	protocol: SsoLoginProtocol,
): TrustedSourceConfigLatest {
	const config = protocol === 'oidc' ? withOidcTrigger(source, {}) : source;
	const { [protocol]: _, ...parts } = config['sso-login'] ?? {};
	if (Object.keys(parts).length > 0) return { ...config, 'sso-login': parts };
	const { 'sso-login': __, ...rest } = config;
	const { 'sso-login': ___, ...surfaces } = config.surfaces;
	return { ...rest, surfaces };
}
