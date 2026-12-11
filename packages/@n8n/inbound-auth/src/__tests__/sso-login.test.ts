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

const ssoSource = (enabled = true, clientId = 'sso-client') =>
	parse({
		version: 3,
		authentication: { type: 'oauth2' },
		surfaces: { 'sso-login': { audiences: [clientId] } },
		'sso-login': { oidc: { ...oidc(enabled), clientId } },
	});

// As the SAML settings save writes it: no audience on the surface.
const samlSource = (enabled = false) =>
	parse({
		version: 3,
		authentication: { type: 'saml' },
		surfaces: { 'sso-login': {} },
		'sso-login': { saml: { enabled, metadata: '<md:EntityDescriptor/>' } },
	});

/** `config` after a SAML settings save for the same issuer. */
const withSaml = (config: TrustedSourceConfigLatest, enabled = false) =>
	withSsoLoginPartOf(config, samlSource(enabled), 'saml');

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
		expect(holdsSsoLoginOf(ssoSource(), 'saml')).toBe(false);
		expect(holdsSsoLoginOf(withSaml(triggerSource), 'oidc')).toBe(false);
		expect(holdsSsoLoginOf(withSaml(triggerSource), 'saml')).toBe(true);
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
			saml: samlSource()['sso-login']?.saml,
		});
	});

	it('keeps the audience of the surface when the new part has none', () => {
		const merged = withSsoLoginPartOf(ssoSource(), samlSource(), 'saml');

		expect(merged.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
		expect(merged.authentication).toEqual(ssoSource().authentication);
		expect(merged['sso-login']?.oidc).toEqual(ssoSource()['sso-login']?.oidc);
	});

	it('replaces the audience of the surface with the audience of the new part', () => {
		const merged = withSsoLoginPartOf(withSaml(ssoSource()), ssoSource(true, 'new-client'), 'oidc');

		expect(merged.surfaces).toEqual({ 'sso-login': { audiences: ['new-client'] } });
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

		expect(stripped['sso-login']).toEqual({ saml: samlSource()['sso-login']?.saml });
		expect(stripped.surfaces).toHaveProperty('sso-login');
	});
});
