import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSource,
} from '@n8n/inbound-auth';
import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';

import { redact, TrustedSourceController } from '../trusted-source.controller';

describe('TrustedSourceController', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		TrustedSourceController as never,
	);
	const routes = Array.from(metadata.routes.values())
		.map((route) => ({
			route: `${route.method.toUpperCase()} ${route.path}`,
			scope: route.accessScope?.scope,
			globalOnly: route.accessScope?.globalOnly,
			licenseFeature: route.licenseFeature,
		}))
		.sort((a, b) => a.route.localeCompare(b.route));

	it('is mounted at /trusted-sources', () => {
		expect(metadata.basePath).toBe('/trusted-sources');
	});

	// Every route needs a global trustedSource scope; only the two writes that create or change a
	// source are licensed, so an operator can still inspect and remove sources after a lapse.
	it('gates each route with a global scope and licenses only create and update', () => {
		expect(routes).toEqual([
			{
				route: 'DELETE /:id',
				scope: 'trustedSource:delete',
				globalOnly: true,
				licenseFeature: undefined,
			},
			{ route: 'GET /', scope: 'trustedSource:list', globalOnly: true, licenseFeature: undefined },
			{
				route: 'GET /:id',
				scope: 'trustedSource:read',
				globalOnly: true,
				licenseFeature: undefined,
			},
			{
				route: 'PATCH /:id',
				scope: 'trustedSource:update',
				globalOnly: true,
				licenseFeature: 'feat:trustedSourceManage',
			},
			{
				route: 'POST /',
				scope: 'trustedSource:create',
				globalOnly: true,
				licenseFeature: 'feat:trustedSourceManage',
			},
			{
				route: 'POST /:id/check',
				scope: 'trustedSource:update',
				globalOnly: true,
				licenseFeature: undefined,
			},
		]);
	});
});

describe('redact', () => {
	const source = (config: Record<string, unknown>): TrustedSource => ({
		id: 'source-1',
		name: 'Acme',
		type: 'oauth2',
		issuer: 'https://idp.example.com',
		managedBy: 'admin',
		status: 'unchecked',
		lastError: null,
		lastCheckedAt: null,
		firstAuthenticatedAt: null,
		createdAt: '2026-12-04T00:00:00.000Z',
		updatedAt: '2026-12-04T00:00:00.000Z',
		config: migrateToLatest(
			trustedSourceConfigSchemaFor('admin').parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: {},
				...config,
			}),
			{ managedBy: 'admin' },
		),
		metadata: null,
	});

	it('blanks the client secret of the authentication block', () => {
		const redacted = redact(
			source({
				authentication: {
					type: 'oauth2',
					client: { kind: 'registered', clientId: 'trigger-client', clientSecret: 'secret' },
				},
			}),
		);

		const { authentication } = redacted.config;
		expect(authentication.type === 'oauth2' && authentication.client).toEqual({
			kind: 'registered',
			clientId: 'trigger-client',
			clientSecret: CREDENTIAL_BLANKING_VALUE,
		});
	});

	it('blanks the client secret of the sso-login block', () => {
		const redacted = redact(
			source({
				'sso-login': {
					oidc: {
						enabled: true,
						discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
						clientId: 'sso-client',
						clientSecret: 'sso-secret',
					},
				},
			}),
		);

		expect(redacted.config['sso-login']?.oidc).toMatchObject({
			clientId: 'sso-client',
			clientSecret: CREDENTIAL_BLANKING_VALUE,
		});
	});

	it('blanks the client secret and the signing key of a source that holds both logins', () => {
		const redacted = redact(
			source({
				'sso-login': {
					oidc: {
						enabled: true,
						discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
						clientId: 'sso-client',
						clientSecret: 'sso-secret',
					},
					saml: {
						metadata: '<md:EntityDescriptor/>',
						signingCertificate: 'saml-cert',
						signingPrivateKey: 'encrypted-signing-key',
					},
				},
			}),
		);

		expect(redacted.config['sso-login']?.oidc).toMatchObject({
			clientId: 'sso-client',
			clientSecret: CREDENTIAL_BLANKING_VALUE,
		});
		expect(redacted.config['sso-login']?.saml).toMatchObject({
			metadata: '<md:EntityDescriptor/>',
			signingCertificate: 'saml-cert',
			signingPrivateKey: CREDENTIAL_BLANKING_VALUE,
		});
	});

	it('returns a source without secrets unchanged', () => {
		const plain = source({});
		const samlWithoutKey = source({
			'sso-login': { saml: { metadata: '<md:EntityDescriptor/>' } },
		});

		expect(redact(plain)).toBe(plain);
		expect(redact(samlWithoutKey)).toBe(samlWithoutKey);
	});
});
