import { UserError } from '@n8n/errors';

import type {
	Oauth2Authentication,
	OidcSsoLogin,
	OidcTriggerSetting,
	SsoLoginSettings,
	TrustedSourceConfigLatest,
	TrustedSourceSurfaceSettings,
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

/**
 * The trigger settings that a source holds. The OIDC settings save writes them, so that triggers
 * can use the SSO source:
 * - `surface`: the trigger surface settings. These also hold the claim that identifies the user
 *   and what the source does with a token without a `typ` header, only for trigger requests.
 * - `client`: the client that signs users in.
 *
 * `undefined` means the source has none.
 */
export type OidcTrigger = { surface?: TrustedSourceSurfaceSettings; client?: TriggerClient };

/** The scopes that a trigger asks for when it signs a user in with the client of the OIDC login. */
export const OIDC_TRIGGER_SCOPES = ['openid', 'email', 'profile'];

const DEFAULT_SUBJECT_CLAIM = 'sub';

type OidcTriggerSettings = Pick<OidcSsoLogin, 'clientId' | 'clientSecret'> & {
	accessTokenAudience?: string;
	userClaim?: string;
};

/**
 * What the OIDC login gives the triggers of its source: the SSO client, and the trigger surface that
 * accepts the access tokens for the audience of the settings, with the claim that identifies the
 * user. Without an audience setting, the audience is the client ID.
 *
 * Some providers issue access tokens without a `typ` header. The trigger surface accepts them only
 * when the audience is not the client ID: an ID token has the client ID as its audience. The
 * surface still refuses a token that carries an ID token claim or has a client ID as its audience.
 */
export const oidcTriggerFor = (settings: OidcTriggerSettings): Required<OidcTrigger> => {
	const { clientId, clientSecret } = settings;
	const audience = settings.accessTokenAudience?.trim() || clientId;
	const subjectClaim = settings.userClaim?.trim();
	return {
		surface: {
			audiences: [audience],
			...(subjectClaim && subjectClaim !== DEFAULT_SUBJECT_CLAIM && { subjectClaim }),
			...(audience !== clientId && { missingTokenType: 'accept-unless-id-token' as const }),
		},
		client: { kind: 'registered', clientId, clientSecret, scopes: [...OIDC_TRIGGER_SCOPES] },
	};
};

/** The trigger settings that `config` holds. */
export const oidcTriggerOf = (config: TrustedSourceConfigLatest): OidcTrigger => ({
	surface: config.surfaces.trigger,
	client: config.authentication.type === 'oauth2' ? config.authentication.client : undefined,
});

const isSameSurface = (
	surface: TrustedSourceSurfaceSettings | undefined,
	given: TrustedSourceSurfaceSettings,
) =>
	surface !== undefined &&
	surface.subjectClaim === given.subjectClaim &&
	surface.missingTokenType === given.missingTokenType &&
	surface.audiences?.length === given.audiences?.length &&
	(surface.audiences ?? []).every((audience, index) => audience === given.audiences?.[index]);

const isSameClient = (client: TriggerClient | undefined, oidc: OidcSsoLogin) =>
	client?.kind === 'registered' && client.clientId === oidc.clientId;

/**
 * Whether the OIDC login of `config` wrote the trigger setting `setting`, and nobody changed it
 * since. Only such a setting changes when the OIDC settings change, so a setting that an admin set
 * stays, also when it has the same value.
 */
function isGivenByOidcLogin(config: TrustedSourceConfigLatest, setting: OidcTriggerSetting) {
	const oidc = config['sso-login']?.oidc;
	if (!oidc) return false;
	if (oidc.givenTriggerSettings && !oidc.givenTriggerSettings.includes(setting)) return false;
	const current = oidcTriggerOf(config);
	return setting === 'surface'
		? isSameSurface(current.surface, oidcTriggerFor(oidc).surface)
		: isSameClient(current.client, oidc);
}

/**
 * `config` with the trigger settings of `trigger`, and the settings that the result holds from
 * `trigger`. Only a setting that `config` does not have, or that the OIDC login of `config` gave,
 * changes. When `trigger` has no value for it, it goes.
 */
function mergeOidcTrigger(
	config: TrustedSourceConfigLatest,
	trigger: OidcTrigger,
): { config: TrustedSourceConfigLatest; given: OidcTriggerSetting[] } {
	const given: OidcTriggerSetting[] = [];
	let result = config;

	const { trigger: surface, ...otherSurfaces } = config.surfaces;
	if (surface === undefined || isGivenByOidcLogin(config, 'surface')) {
		result = {
			...result,
			surfaces: trigger.surface ? { ...otherSurfaces, trigger: trigger.surface } : otherSurfaces,
		};
		if (trigger.surface) given.push('surface');
	}

	const { authentication } = config;
	if (authentication.type === 'oauth2') {
		const { client, ...withoutClient } = authentication;
		if (client === undefined || isGivenByOidcLogin(config, 'client')) {
			result = {
				...result,
				authentication: trigger.client
					? { ...withoutClient, client: trigger.client }
					: withoutClient,
			};
			if (trigger.client) given.push('client');
		}
	}
	return { config: result, given };
}

/** `config` with the record of the trigger settings that its OIDC login wrote. */
function withGivenTriggerSettings(
	config: TrustedSourceConfigLatest,
	given: OidcTriggerSetting[],
): TrustedSourceConfigLatest {
	const oidc = config['sso-login']?.oidc;
	if (!oidc) return config;
	return {
		...config,
		'sso-login': { ...config['sso-login'], oidc: { ...oidc, givenTriggerSettings: given } },
	};
}

/**
 * `config` with the trigger settings of `trigger`, as the OIDC login of `config` writes them. A
 * setting that an admin set stays, so an OIDC save keeps the trigger settings of a source that the
 * admin created for the same issuer. The OIDC login records which settings it wrote.
 */
export function withOidcTrigger(
	config: TrustedSourceConfigLatest,
	trigger: OidcTrigger,
): TrustedSourceConfigLatest {
	const merged = mergeOidcTrigger(config, trigger);
	return withGivenTriggerSettings(merged.config, merged.given);
}

/**
 * `config` after an OIDC settings save that `owner` describes: the OIDC login part and the
 * `sso-login` surface settings of `owner`, and the trigger settings of `owner` where the old OIDC
 * login of `config` may write them.
 */
export function withOidcLoginOf(
	config: TrustedSourceConfigLatest,
	owner: TrustedSourceConfigLatest,
): TrustedSourceConfigLatest {
	const merged = mergeOidcTrigger(config, oidcTriggerOf(owner));
	return withGivenTriggerSettings(withSsoLoginPartOf(merged.config, owner, 'oidc'), merged.given);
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
	if (isGivenByOidcLogin(config, 'surface')) return true;
	return signIn === 'redirect' && isGivenByOidcLogin(config, 'client');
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
