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
type MissingTokenType = Oauth2Authentication['missingTokenType'];

/** The values a source config has when nothing set them. */
const DEFAULT_MISSING_TOKEN_TYPE: MissingTokenType = 'reject';
const DEFAULT_SUBJECT_CLAIM = 'sub';

/**
 * The trigger settings that a source holds. The OIDC settings save writes them, so that triggers
 * can use the SSO source:
 * - `surface`: the trigger surface settings.
 * - `client`: the client that signs users in.
 * - `missingTokenType`: what the source does with an access token without a `typ` header.
 * - `subjectClaim`: the claim that identifies the user.
 *
 * `undefined` means the source has no value, or the default value.
 */
export type OidcTrigger = {
	surface?: SurfaceSettings;
	client?: TriggerClient;
	missingTokenType?: MissingTokenType;
	subjectClaim?: string;
};

/** The scopes that a trigger asks for when it signs a user in with the client of the OIDC login. */
export const OIDC_TRIGGER_SCOPES = ['openid', 'email', 'profile'];

type OidcTriggerSettings = Pick<OidcSsoLogin, 'clientId' | 'clientSecret'> & {
	accessTokenAudience?: string;
	userClaim?: string;
};

/** The audience that triggers accept for the OIDC login. An empty setting means the client ID. */
const triggerAudienceOf = ({ clientId, accessTokenAudience }: OidcTriggerSettings) =>
	accessTokenAudience?.trim() || clientId;

/**
 * What the OIDC login gives the triggers of its source: the SSO client, the trigger surface that
 * accepts the access tokens for the audience of the settings, and the claim that identifies the
 * user. Without an audience setting, the audience is the client ID.
 *
 * Some providers issue access tokens without a `typ` header. The source accepts them only when the
 * audience is not the client ID: an ID token has the client ID as its audience, so it cannot pass.
 * The source still refuses a token that carries an ID token claim.
 */
export const oidcTriggerFor = (
	settings: OidcTriggerSettings,
): OidcTrigger & Required<Pick<OidcTrigger, 'surface' | 'client'>> => {
	const { clientId, clientSecret } = settings;
	const audience = triggerAudienceOf(settings);
	const subjectClaim = settings.userClaim?.trim();
	return {
		surface: { audiences: [audience] },
		client: { kind: 'registered', clientId, clientSecret, scopes: [...OIDC_TRIGGER_SCOPES] },
		...(audience !== clientId && { missingTokenType: 'accept-unless-id-token' as const }),
		...(subjectClaim && subjectClaim !== DEFAULT_SUBJECT_CLAIM && { subjectClaim }),
	};
};

/** The trigger settings that `config` holds. A default value is `undefined`. */
export const oidcTriggerOf = (config: TrustedSourceConfigLatest): OidcTrigger => {
	const { authentication } = config;
	const oauth2 = authentication.type === 'oauth2' ? authentication : undefined;
	const subject = config.identity.claimMapping.subject;
	return {
		surface: config.surfaces.trigger,
		client: oauth2?.client,
		missingTokenType:
			oauth2 && oauth2.missingTokenType !== DEFAULT_MISSING_TOKEN_TYPE
				? oauth2.missingTokenType
				: undefined,
		subjectClaim: subject !== DEFAULT_SUBJECT_CLAIM ? subject : undefined,
	};
};

const isOidcTriggerSurface = (surface: SurfaceSettings | undefined, oidc: OidcSsoLogin) =>
	surface?.audiences?.length === 1 && surface.audiences[0] === triggerAudienceOf(oidc);

const isOidcTriggerClient = (client: TriggerClient | undefined, oidc: OidcSsoLogin) =>
	client?.kind === 'registered' && client.clientId === oidc.clientId;

/**
 * Whether the OIDC login may replace a value of a source: the source has no value, has the
 * default value, or has the value that its OIDC login gave.
 */
const isAbsentOrGiven = <T>(current: T | undefined, given: T | undefined, hasOidc: boolean) =>
	current === undefined || (hasOidc && current === given);

/**
 * `config` with the trigger settings of `trigger`. Only a value that `config` does not have, or
 * that the OIDC login of `config` gave, changes. When `trigger` has no value for it, it goes. A
 * value that an admin set stays, so an OIDC save keeps the trigger settings of a source that the
 * admin created for the same issuer.
 */
export function withOidcTrigger(
	config: TrustedSourceConfigLatest,
	trigger: OidcTrigger,
): TrustedSourceConfigLatest {
	const oidc = config['sso-login']?.oidc;
	const given = oidc ? oidcTriggerFor(oidc) : undefined;
	const current = oidcTriggerOf(config);
	let result = config;

	const { trigger: surface, ...otherSurfaces } = config.surfaces;
	if (surface === undefined || (oidc && isOidcTriggerSurface(surface, oidc))) {
		result = {
			...result,
			surfaces: trigger.surface ? { ...otherSurfaces, trigger: trigger.surface } : otherSurfaces,
		};
	}

	if (isAbsentOrGiven(current.subjectClaim, given?.subjectClaim, oidc !== undefined)) {
		result = {
			...result,
			identity: {
				...result.identity,
				claimMapping: {
					...result.identity.claimMapping,
					subject: trigger.subjectClaim ?? DEFAULT_SUBJECT_CLAIM,
				},
			},
		};
	}

	const { authentication } = result;
	if (authentication.type === 'oauth2') {
		let next = authentication;
		const { client, ...withoutClient } = authentication;
		if (client === undefined || (oidc && isOidcTriggerClient(client, oidc))) {
			next = trigger.client ? { ...withoutClient, client: trigger.client } : withoutClient;
		}
		if (isAbsentOrGiven(current.missingTokenType, given?.missingTokenType, oidc !== undefined)) {
			next = { ...next, missingTokenType: trigger.missingTokenType ?? DEFAULT_MISSING_TOKEN_TYPE };
		}
		result = { ...result, authentication: next };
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
