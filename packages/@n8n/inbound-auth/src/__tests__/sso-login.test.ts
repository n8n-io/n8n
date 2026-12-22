import {
	holdsSsoLogin,
	holdsSsoLoginOf,
	isSsoLoginEnabled,
	isSsoTriggerUnavailable,
	oidcTriggerFor,
	oidcTriggerOf,
	withOidcTrigger,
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

describe('withOidcTrigger', () => {
	const ssoTrigger = oidcTriggerFor({ clientId: 'sso-client', clientSecret: 'sso-secret' });
	/** `ssoSource` after an OIDC save that gives the source to the triggers. */
	const ssoOnTriggers = (enabled = true) => withOidcTrigger(ssoSource(enabled), ssoTrigger);

	it('gives a source without trigger settings the trigger surface and the SSO client', () => {
		const config = ssoOnTriggers();

		expect(config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
		expect(oidcTriggerOf(config).client).toEqual({
			kind: 'registered',
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			scopes: ['openid', 'email', 'profile'],
		});
	});

	it('keeps the trigger settings and the client that an admin set', () => {
		const adminSource = parse({
			version: 3,
			authentication: {
				type: 'oauth2',
				client: { kind: 'registered', clientId: 'trigger-client' },
			},
			surfaces: { trigger: { audiences: ['api://n8n'] } },
		});

		const config = withOidcTrigger(
			withSsoLoginPartOf(adminSource, ssoSource(), 'oidc'),
			ssoTrigger,
		);

		expect(oidcTriggerOf(config)).toEqual(oidcTriggerOf(adminSource));
	});

	it('replaces the values that the OIDC login gave when the client changes', () => {
		const next = oidcTriggerFor({ clientId: 'new-client', clientSecret: 'new-secret' });

		const config = withOidcTrigger(ssoOnTriggers(), next);

		expect(oidcTriggerOf(config)).toEqual(next);
	});

	it('removes the values that the OIDC login gave when the save gives the triggers none', () => {
		const config = withOidcTrigger(ssoOnTriggers(), {});

		expect(config.surfaces).not.toHaveProperty('trigger');
		expect(config.authentication).not.toHaveProperty('client');
	});

	it('goes with the OIDC login, so a source with no other surface is left with none', () => {
		const stripped = withoutSsoLoginPart(ssoOnTriggers(), 'oidc');

		expect(stripped.surfaces).toEqual({});
		expect(stripped.authentication).not.toHaveProperty('client');
	});

	it('stays when the SAML login goes', () => {
		const stripped = withoutSsoLoginPart(withSaml(ssoOnTriggers()), 'saml');

		expect(oidcTriggerOf(stripped)).toEqual(ssoTrigger);
	});

	describe('with the audience and the user claim of the OIDC settings', () => {
		const settings = {
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			accessTokenAudience: 'api://default',
			userClaim: 'uid',
		};
		const oktaTrigger = oidcTriggerFor(settings);
		/** `ssoSource` with the settings of `extra` in its OIDC login. */
		const ssoSourceWith = (extra: { accessTokenAudience?: string; userClaim?: string }) =>
			parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: { 'sso-login': { audiences: ['sso-client'] } },
				'sso-login': { oidc: { ...oidc(true), ...extra } },
			});
		const oktaSource = () =>
			withOidcTrigger(
				ssoSourceWith({ accessTokenAudience: 'api://default', userClaim: 'uid' }),
				oktaTrigger,
			);

		it('accepts the audience of the settings, and access tokens without a type', () => {
			expect(oktaTrigger).toMatchObject({
				surface: { audiences: ['api://default'] },
				missingTokenType: 'accept-unless-id-token',
				subjectClaim: 'uid',
			});
		});

		it('refuses tokens without a type when the audience is the client ID', () => {
			const trigger = oidcTriggerFor({ ...settings, accessTokenAudience: ' sso-client ' });

			expect(trigger.surface).toEqual({ audiences: ['sso-client'] });
			expect(trigger).not.toHaveProperty('missingTokenType');
		});

		it('uses the client ID and `sub` when the settings are empty', () => {
			const trigger = oidcTriggerFor({ ...settings, accessTokenAudience: ' ', userClaim: 'sub' });

			expect(trigger).toEqual(ssoTrigger);
		});

		it('writes the audience, the token type rule and the user claim to the source', () => {
			const config = oktaSource();

			expect(config.surfaces.trigger).toEqual({ audiences: ['api://default'] });
			expect(config.surfaces['sso-login']).toEqual({ audiences: ['sso-client'] });
			expect(config.authentication).toMatchObject({ missingTokenType: 'accept-unless-id-token' });
			expect(config.identity.claimMapping.subject).toBe('uid');
			expect(oidcTriggerOf(config)).toEqual(oktaTrigger);
		});

		it('goes back to the client ID, `reject` and `sub` when the admin clears the settings', () => {
			const config = withOidcTrigger(oktaSource(), ssoTrigger);

			expect(config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
			expect(config.authentication).toMatchObject({ missingTokenType: 'reject' });
			expect(config.identity.claimMapping.subject).toBe('sub');
		});

		it('puts the defaults back when the save gives the triggers none', () => {
			const config = withOidcTrigger(oktaSource(), {});

			expect(config.authentication).toMatchObject({ missingTokenType: 'reject' });
			expect(config.identity.claimMapping.subject).toBe('sub');
		});

		it('keeps the token type rule and the user claim that an admin set', () => {
			const adminSource = parse({
				version: 3,
				authentication: { type: 'oauth2', missingTokenType: 'accept-unless-id-token' },
				identity: { claimMapping: { subject: 'oid' } },
				surfaces: { trigger: { audiences: ['api://n8n'] } },
			});

			const config = withOidcTrigger(
				withSsoLoginPartOf(adminSource, ssoSource(), 'oidc'),
				oktaTrigger,
			);

			expect(config.surfaces.trigger).toEqual({ audiences: ['api://n8n'] });
			expect(config.authentication).toMatchObject({ missingTokenType: 'accept-unless-id-token' });
			expect(config.identity.claimMapping.subject).toBe('oid');
		});

		it('is unavailable to triggers when the OIDC login is off', () => {
			const config = withOidcTrigger(
				parse({
					version: 3,
					authentication: { type: 'oauth2' },
					surfaces: { 'sso-login': { audiences: ['sso-client'] } },
					'sso-login': {
						oidc: { ...oidc(false), accessTokenAudience: 'api://default', userClaim: 'uid' },
					},
				}),
				oktaTrigger,
			);

			expect(isSsoTriggerUnavailable(config, 'bearer')).toBe(true);
		});
	});

	describe('isSsoTriggerUnavailable', () => {
		const signIns = ['bearer', 'redirect'] as const;

		it.each(signIns)('is false for a %s sign-in while the OIDC login is on', (signIn) => {
			expect(isSsoTriggerUnavailable(ssoOnTriggers(true), signIn)).toBe(false);
		});

		it.each(signIns)(
			'is true for a %s sign-in when the OIDC login is off and gave the trigger settings',
			(signIn) => {
				expect(isSsoTriggerUnavailable(ssoOnTriggers(false), signIn)).toBe(true);
			},
		);

		it('is true only for a redirect sign-in when the OIDC login gave only the client', () => {
			const adminSource = parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: { trigger: { audiences: ['api://n8n'] } },
			});
			// As the OIDC save writes it: the trigger settings first, then the login.
			const config = withSsoLoginPartOf(
				withOidcTrigger(adminSource, ssoTrigger),
				ssoSource(false),
				'oidc',
			);

			expect(oidcTriggerOf(config).client).toEqual(ssoTrigger.client);
			expect(isSsoTriggerUnavailable(config, 'bearer')).toBe(false);
			expect(isSsoTriggerUnavailable(config, 'redirect')).toBe(true);
		});

		it.each(signIns)(
			'is false for a %s sign-in when an admin set the trigger settings and the client',
			(signIn) => {
				const adminSource = parse({
					version: 3,
					authentication: {
						type: 'oauth2',
						client: { kind: 'registered', clientId: 'trigger-client' },
					},
					surfaces: { trigger: { audiences: ['api://n8n'] } },
				});
				const config = withSsoLoginPartOf(adminSource, ssoSource(false), 'oidc');

				expect(isSsoTriggerUnavailable(config, signIn)).toBe(false);
			},
		);

		it.each(signIns)('is false for a %s sign-in without an OIDC login', (signIn) => {
			expect(isSsoTriggerUnavailable(triggerSource, signIn)).toBe(false);
		});
	});
});
