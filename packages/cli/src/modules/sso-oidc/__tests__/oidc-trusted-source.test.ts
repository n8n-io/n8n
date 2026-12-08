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

const parse = (input: OidcConfigDto) =>
	migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(fromOidcSettings(input)), {
		managedBy: 'admin',
	});

describe('fromOidcSettings', () => {
	it('puts every setting in the login block and keeps the shared blocks at their defaults', () => {
		const config = parse(settings);

		expect(config.login).toEqual({
			enabled: true,
			emailVerifiedRequired: true,
			oidc: {
				discoveryEndpoint: settings.discoveryEndpoint,
				clientId: 'sso-client',
				clientSecret: 'sso-secret',
				prompt: 'login',
				acrValues: ['mfa'],
				additionalScopes: 'groups',
				rpInitiatedLogoutEnabled: true,
			},
		});
		if (config.authentication.type !== 'oauth2') throw new Error('expected an oauth2 source');
		expect(config.authentication.client).toBeUndefined();
		expect(config.authentication.allowedTokenTypes).toEqual([
			'JWT',
			'at+jwt',
			'application/at+jwt',
		]);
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

	it('discovers an http provider from its issuer, because a metadata URL must be https', () => {
		const config = parse({
			...settings,
			discoveryEndpoint: 'http://idp.internal/.well-known/openid-configuration',
		});

		if (config.authentication.type !== 'oauth2') throw new Error('expected an oauth2 source');
		expect(config.authentication.discovery).toEqual({ mode: 'auto' });
		expect(config.login?.oidc?.discoveryEndpoint).toBe(
			'http://idp.internal/.well-known/openid-configuration',
		);
	});
});

describe('toOidcSettings', () => {
	it('reads back the settings it was given', () => {
		expect(toOidcSettings(parse(settings))).toEqual(settings);
	});

	it('reads the source client when the login has no client of its own', () => {
		const config = parse({ ...settings, clientId: '', clientSecret: '' });
		if (config.authentication.type !== 'oauth2') throw new Error('expected an oauth2 source');
		config.authentication.client = {
			kind: 'registered',
			clientId: 'source-client',
			clientSecret: 'source-secret',
		};

		expect(toOidcSettings(config)).toMatchObject({
			clientId: 'source-client',
			clientSecret: 'source-secret',
		});
	});

	it('reads an empty client when neither the login nor the source has one', () => {
		expect(toOidcSettings(parse({ ...settings, clientId: '', clientSecret: '' }))).toMatchObject({
			clientId: '',
			clientSecret: '',
		});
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
