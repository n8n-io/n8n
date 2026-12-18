import type { SsoLoginSettings, TrustedSourceConfigLatest } from './trusted-source-config';

/** A part of the `sso-login` block. One issuer can serve the login of several protocols. */
export type SsoLoginProtocol = keyof SsoLoginSettings;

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
 * provider. The block and the surface go only when no protocol is left.
 */
export function withoutSsoLoginPart(
	config: TrustedSourceConfigLatest,
	protocol: SsoLoginProtocol,
): TrustedSourceConfigLatest {
	const { [protocol]: _, ...parts } = config['sso-login'] ?? {};
	if (Object.keys(parts).length > 0) return { ...config, 'sso-login': parts };
	const { 'sso-login': __, ...rest } = config;
	const { 'sso-login': ___, ...surfaces } = config.surfaces;
	return { ...rest, surfaces };
}
