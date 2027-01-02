import type { OidcConfigDto } from '@n8n/api-types';
import { migrateToLatest, trustedSourceConfigSchemaFor } from '@n8n/inbound-auth';

import { fromOidcSettings, toOidcSettings } from '../oidc-trusted-source';

const settings: OidcConfigDto = {
	clientId: 'sso-client',
	clientSecret: 'sso-secret',
	discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
	loginEnabled: true,
	prompt: 'login',
	authenticationContextClassReference: ['mfa'],
	additionalScopes: 'groups',
	emailVerifiedRequired: true,
	rpInitiatedLogoutEnabled: true,
};

const parse = (input: OidcConfigDto, options?: { onTriggers?: boolean }) => {
	const config = migrateToLatest(
		trustedSourceConfigSchemaFor('admin').parse(fromOidcSettings(input, options)),
		{ managedBy: 'admin' },
	);
	const { authentication } = config;
	if (authentication.type !== 'oauth2') throw new Error('The OIDC settings give an OAuth2 source');
	return { ...config, authentication };
};

describe('fromOidcSettings', () => {
	it('puts every setting in the sso-login block and keeps the shared blocks at their defaults', () => {
		const config = parse(settings);

		expect(config['sso-login']).toEqual({
			oidc: {
				enabled: true,
				emailVerifiedRequired: true,
				discoveryEndpoint: settings.discoveryEndpoint,
				clientId: 'sso-client',
				clientSecret: 'sso-secret',
				prompt: 'login',
				acrValues: ['mfa'],
				additionalScopes: 'groups',
				rpInitiatedLogoutEnabled: true,
				givenTriggerSettings: [],
			},
		});
		expect(config.authentication.client).toBeUndefined();
		expect(config.authentication.allowedTokenTypes).toEqual(['at+jwt', 'application/at+jwt']);
		expect(config.authentication.discovery).toEqual({
			mode: 'manual',
			metadataUrl: settings.discoveryEndpoint,
		});
		expect(config.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
		expect(config.identity).toEqual(
			trustedSourceConfigSchemaFor('system').parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: {},
			}).identity,
		);
	});

	it('gives an http provider auto mode and keeps its endpoint only in the sso-login block, because a metadata URL must be https', () => {
		const config = parse({
			...settings,
			discoveryEndpoint: 'http://idp.internal/.well-known/openid-configuration',
		});

		expect(config.authentication.discovery).toEqual({ mode: 'auto' });
		expect(config['sso-login']?.oidc?.discoveryEndpoint).toBe(
			'http://idp.internal/.well-known/openid-configuration',
		);
	});

	it('keeps a custom https metadata URL whose scheme is not lower case', () => {
		const config = parse({
			...settings,
			discoveryEndpoint: 'HTTPS://IdP.example.com/custom/metadata',
		});

		expect(config.authentication.discovery).toEqual({
			mode: 'manual',
			metadataUrl: 'https://idp.example.com/custom/metadata',
		});
		expect(config['sso-login']?.oidc?.discoveryEndpoint).toBe(
			'HTTPS://IdP.example.com/custom/metadata',
		);
	});

	it('accepts the source on the trigger surface with the SSO client when the source is on triggers', () => {
		const config = parse(settings, { onTriggers: true });

		expect(config.surfaces).toEqual({
			'sso-login': { audiences: ['sso-client'] },
			trigger: { audiences: ['sso-client'] },
		});
		expect(config.authentication.client).toEqual({
			kind: 'registered',
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			scopes: ['openid', 'email', 'profile'],
		});
		expect(config.authentication.missingTokenType).toBe('reject');
	});

	describe('with the audience and the user claim of the settings', () => {
		const oktaSettings = { ...settings, accessTokenAudience: 'api://default', userClaim: 'uid' };

		it('accepts access tokens for that audience on triggers and reads the user from that claim', () => {
			const config = parse(oktaSettings, { onTriggers: true });

			expect(config.surfaces).toEqual({
				'sso-login': { audiences: ['sso-client'] },
				trigger: {
					audiences: ['api://default'],
					subjectClaim: 'uid',
					missingTokenType: 'accept-unless-id-token',
				},
			});
			expect(config['sso-login']?.oidc?.givenTriggerSettings).toEqual(['surface', 'client']);
		});

		it('keeps the values of the source for other surfaces', () => {
			const config = parse(oktaSettings, { onTriggers: true });

			expect(config.authentication.missingTokenType).toBe('reject');
			expect(config.identity.claimMapping.subject).toBe('sub');
		});

		it('keeps them only in the sso-login block when the source is not on triggers', () => {
			const config = parse(oktaSettings);

			expect(config['sso-login']?.oidc).toMatchObject({
				accessTokenAudience: 'api://default',
				userClaim: 'uid',
			});
			expect(config.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
			expect(config.authentication.missingTokenType).toBe('reject');
			expect(config.identity.claimMapping.subject).toBe('sub');
		});

		it('writes nothing for empty settings', () => {
			const config = parse(
				{ ...settings, accessTokenAudience: '', userClaim: '' },
				{ onTriggers: true },
			);

			expect(config['sso-login']?.oidc?.accessTokenAudience).toBeUndefined();
			expect(config['sso-login']?.oidc?.userClaim).toBeUndefined();
			expect(config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
			expect(config.identity.claimMapping.subject).toBe('sub');
		});
	});
});

describe('toOidcSettings', () => {
	it('reads back the settings it was given', () => {
		expect(toOidcSettings(parse(settings))).toEqual(settings);
	});

	it('reads back the audience and the user claim', () => {
		const oktaSettings = { ...settings, accessTokenAudience: 'api://default', userClaim: 'uid' };

		expect(toOidcSettings(parse(oktaSettings, { onTriggers: true }))).toEqual(oktaSettings);
	});

	it('returns undefined for a source without an OIDC login block', () => {
		const config = migrateToLatest(
			trustedSourceConfigSchemaFor('admin').parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: { trigger: {} },
			}),
			{ managedBy: 'admin' },
		);

		expect(toOidcSettings(config)).toBeUndefined();
	});
});
