import {
	holdsSsoLogin,
	holdsSsoLoginOf,
	isSsoLoginEnabled,
	withoutSsoLoginPart,
	withSsoLoginOf,
	withSsoLoginPartOf,
} from '../sso-login';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSourceConfigInput,
	type TrustedSourceConfigLatest,
} from '../trusted-source-config';

const parse = (input: TrustedSourceConfigInput) =>
	migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(input), { managedBy: 'admin' });

const oidc = (enabled: boolean) => ({
	enabled,
	discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
	clientId: 'sso-client',
	clientSecret: 'sso-secret',
});

const triggerSource = parse({
	version: 3,
	authentication: { type: 'oauth2', discovery: { mode: 'auto' } },
	surfaces: { trigger: {} },
});

const ssoSource = (enabled = true) =>
	parse({
		version: 3,
		authentication: { type: 'oauth2' },
		surfaces: { 'sso-login': { audiences: ['sso-client'] } },
		'sso-login': { oidc: oidc(enabled) },
	});

// The schema has no SAML part until IAM-2030. This stands in for the login of a second protocol.
const withSaml = (config: TrustedSourceConfigLatest, enabled = false) =>
	({
		...config,
		surfaces: { ...config.surfaces, 'sso-login': config.surfaces['sso-login'] ?? {} },
		'sso-login': { ...config['sso-login'], saml: { enabled } },
	}) as TrustedSourceConfigLatest;

describe('holdsSsoLogin', () => {
	it('is true for the block, the surface or both', () => {
		const { 'sso-login': _, ...withoutBlock } = ssoSource();
		const blockOnly = parse({
			version: 3,
			authentication: { type: 'oauth2' },
			surfaces: {},
			'sso-login': { oidc: oidc(true) },
		});

		expect(holdsSsoLogin(ssoSource())).toBe(true);
		expect(holdsSsoLogin(withoutBlock)).toBe(true);
		expect(holdsSsoLogin(blockOnly)).toBe(true);
	});

	it('is false for a source without the SSO login', () => {
		expect(holdsSsoLogin(triggerSource)).toBe(false);
	});
});

describe('holdsSsoLoginOf', () => {
	it('is true only for a source with the part of the protocol', () => {
		expect(holdsSsoLoginOf(ssoSource(), 'oidc')).toBe(true);
		expect(holdsSsoLoginOf(withSaml(triggerSource), 'oidc')).toBe(false);
		expect(holdsSsoLoginOf(triggerSource, 'oidc')).toBe(false);
	});
});

describe('isSsoLoginEnabled', () => {
	it('is true when the login of any protocol is on', () => {
		expect(isSsoLoginEnabled(ssoSource(true))).toBe(true);
		expect(isSsoLoginEnabled(withSaml(triggerSource, true))).toBe(true);
	});

	it('is false when every login is off or there is none', () => {
		expect(isSsoLoginEnabled(withSaml(ssoSource(false), false))).toBe(false);
		expect(isSsoLoginEnabled(triggerSource)).toBe(false);
	});
});

describe('withSsoLoginOf', () => {
	it('takes the SSO login from the owner and everything else from the config', () => {
		const merged = withSsoLoginOf(triggerSource, withSaml(ssoSource()));

		expect(merged.authentication).toEqual(triggerSource.authentication);
		expect(merged.identity).toEqual(triggerSource.identity);
		expect(merged.surfaces).toEqual({
			trigger: {},
			'sso-login': { audiences: ['sso-client'] },
		});
		expect(merged['sso-login']).toEqual(withSaml(ssoSource())['sso-login']);
	});
});

describe('withSsoLoginPartOf', () => {
	it('adds the part and the surface and keeps everything else', () => {
		const merged = withSsoLoginPartOf(triggerSource, ssoSource(), 'oidc');

		expect(merged.authentication).toEqual(triggerSource.authentication);
		expect(merged.surfaces).toEqual({
			trigger: {},
			'sso-login': { audiences: ['sso-client'] },
		});
		expect(merged['sso-login']).toEqual(ssoSource()['sso-login']);
	});

	it('replaces only the part of the protocol and keeps the login of another', () => {
		const merged = withSsoLoginPartOf(withSaml(ssoSource(true)), ssoSource(false), 'oidc');

		expect(merged['sso-login']).toEqual({
			oidc: ssoSource(false)['sso-login']?.oidc,
			saml: { enabled: false },
		});
	});
});

describe('withoutSsoLoginPart', () => {
	it('removes the block and the surface when no protocol is left', () => {
		const stripped = withoutSsoLoginPart(
			withSsoLoginPartOf(triggerSource, ssoSource(), 'oidc'),
			'oidc',
		);

		expect(stripped).not.toHaveProperty('sso-login');
		expect(stripped.surfaces).toEqual({ trigger: {} });
		expect(stripped.authentication).toEqual(triggerSource.authentication);
	});

	it('keeps the login of another protocol and the surface', () => {
		const stripped = withoutSsoLoginPart(withSaml(ssoSource()), 'oidc');

		expect(stripped['sso-login']).toEqual({ saml: { enabled: false } });
		expect(stripped.surfaces).toHaveProperty('sso-login');
	});
});
