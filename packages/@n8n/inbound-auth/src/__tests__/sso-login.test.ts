import {
	holdsSsoLogin,
	holdsSsoLoginOf,
	isSsoLoginEnabled,
	isSsoTriggerUnavailable,
	oidcTriggerFor,
	oidcTriggerOf,
	withOidcLoginOf,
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

		const config = withOidcLoginOf(adminSource, ssoOnTriggers());

		expect(oidcTriggerOf(config)).toEqual(oidcTriggerOf(adminSource));
		expect(config['sso-login']?.oidc?.givenTriggerSettings).toEqual([]);
	});

	it('records the trigger settings that it gave', () => {
		expect(ssoOnTriggers()['sso-login']?.oidc?.givenTriggerSettings).toEqual(['surface', 'client']);
	});

	it('keeps a trigger surface that an admin changed after the OIDC save', () => {
		const saved = ssoOnTriggers();
		const changed = {
			...saved,
			surfaces: { ...saved.surfaces, trigger: { audiences: ['api://n8n'] } },
		};

		const config = withOidcTrigger(changed, {});

		expect(config.surfaces.trigger).toEqual({ audiences: ['api://n8n'] });
	});

	it('treats a setting with the value of the login as its own on a source without the record', () => {
		const saved = ssoOnTriggers()['sso-login']?.oidc;
		if (!saved) throw new Error('The OIDC save wrote no login');
		const { givenTriggerSettings: _, ...login } = saved;
		const earlier = { ...ssoOnTriggers(), 'sso-login': { oidc: login } };

		const config = withOidcTrigger(earlier, {});

		expect(config.surfaces).not.toHaveProperty('trigger');
		expect(config.authentication).not.toHaveProperty('client');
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
		/** The source that an OIDC save with the settings of `extra` describes. */
		const savedWith = (extra: { accessTokenAudience?: string; userClaim?: string }) => {
			const source = ssoSourceWith(extra);
			return withOidcTrigger(
				source,
				oidcTriggerFor({ clientId: 'sso-client', clientSecret: 'sso-secret', ...extra }),
			);
		};
		const oktaSource = () => savedWith({ accessTokenAudience: 'api://default', userClaim: 'uid' });

		it('puts the audience, the token type rule and the user claim on the trigger surface', () => {
			expect(oktaTrigger.surface).toEqual({
				audiences: ['api://default'],
				subjectClaim: 'uid',
				missingTokenType: 'accept-unless-id-token',
			});
		});

		it('refuses tokens without a type when the audience is the client ID', () => {
			const trigger = oidcTriggerFor({ ...settings, accessTokenAudience: ' sso-client ' });

			expect(trigger.surface).toEqual({ audiences: ['sso-client'], subjectClaim: 'uid' });
		});

		it('uses the client ID and `sub` when the settings are empty', () => {
			const trigger = oidcTriggerFor({ ...settings, accessTokenAudience: ' ', userClaim: 'sub' });

			expect(trigger).toEqual(ssoTrigger);
		});

		it('changes only the trigger surface, so other surfaces keep the values of the source', () => {
			const config = oktaSource();

			expect(config.surfaces.trigger).toEqual(oktaTrigger.surface);
			expect(config.surfaces['sso-login']).toEqual({ audiences: ['sso-client'] });
			expect(config.authentication).toMatchObject({ missingTokenType: 'reject' });
			expect(config.identity.claimMapping.subject).toBe('sub');
		});

		it('goes back to the client ID and `sub` when the admin clears the settings', () => {
			const config = withOidcLoginOf(oktaSource(), savedWith({}));

			expect(config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
		});

		describe('on a trigger source that an admin set up with the same values', () => {
			const adminSource = parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: { trigger: { audiences: ['api://default'], subjectClaim: 'oid' } },
			});
			const afterSave = () =>
				withOidcLoginOf(
					adminSource,
					savedWith({ accessTokenAudience: 'api://default', userClaim: 'oid' }),
				);

			it('records only the client as given', () => {
				expect(afterSave()['sso-login']?.oidc?.givenTriggerSettings).toEqual(['client']);
			});

			it('keeps the trigger surface when the admin clears the OIDC settings', () => {
				const config = withOidcLoginOf(afterSave(), savedWith({}));

				expect(config.surfaces.trigger).toEqual(adminSource.surfaces.trigger);
			});

			it('keeps the trigger surface, so the source stays, when the OIDC login moves away', () => {
				const stripped = withoutSsoLoginPart(afterSave(), 'oidc');

				expect(stripped.surfaces).toEqual(adminSource.surfaces);
				expect(stripped.authentication).not.toHaveProperty('client');
			});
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
			const config = withOidcLoginOf(adminSource, ssoOnTriggers(false));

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
				const config = withOidcLoginOf(adminSource, ssoOnTriggers(false));

				expect(isSsoTriggerUnavailable(config, signIn)).toBe(false);
			},
		);

		it.each(signIns)('is false for a %s sign-in without an OIDC login', (signIn) => {
			expect(isSsoTriggerUnavailable(triggerSource, signIn)).toBe(false);
		});
	});
});
