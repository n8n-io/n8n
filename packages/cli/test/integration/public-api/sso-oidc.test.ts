import { testDb } from '@n8n/backend-test-utils';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { SettingsRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { vi } from 'vitest';

import { FeatureNotLicensedError } from '@/errors/feature-not-licensed.error';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import {
	OIDC_CLIENT_SECRET_REDACTED_VALUE,
	OIDC_PREFERENCES_DB_KEY,
} from '@/modules/sso-oidc/constants';
import { fromOidcSettings } from '@/modules/sso-oidc/oidc-trusted-source';
import { OidcService } from '@/modules/sso-oidc/oidc.service.ee';
import { SamlService } from '@/modules/sso-saml/saml.service.ee';
import { setCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';
import { createOwnerWithApiKey } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { sampleConfig as sampleSamlConfig } from '../saml/sample-metadata';

// OIDC config writes validate the provider by running discovery against the discovery
// endpoint. Stub it so the tests exercise our handler without hitting the network. The save
// reads the issuer from the result, to store the settings as a trusted source.
vi.mock('openid-client', async (importOriginal) => {
	const actual = await importOriginal<typeof import('openid-client')>();
	return {
		...actual,
		discovery: vi
			.fn()
			.mockImplementation(
				async () =>
					new actual.Configuration({ issuer: 'https://accounts.example.com' }, 'n8n-client'),
			),
	};
});

const validConfig = {
	clientId: 'n8n-client',
	clientSecret: 'super-secret',
	discoveryEndpoint: 'https://accounts.example.com/.well-known/openid-configuration',
	loginEnabled: false,
	prompt: 'consent' as const,
	authenticationContextClassReference: ['mfa'],
	additionalScopes: 'groups',
	emailVerifiedRequired: false,
	rpInitiatedLogoutEnabled: false,
};

describe('OIDC SSO configuration in Public API', () => {
	let owner: User;
	const testServer = setupTestServer({
		endpointGroups: ['publicApi', 'oidc'],
		modules: ['inbound-auth-core'],
	});
	const licenseErrorMessage = new FeatureNotLicensedError('feat:oidc').message;

	const setManagedByEnv = (value: boolean) => {
		Container.get(InstanceSettingsLoaderConfig).ssoManagedByEnv = value;
	};

	// Reset both the persisted and in-memory OIDC config to defaults between tests.
	const resetOidcConfig = async () => {
		await Container.get(SettingsRepository).delete({ key: OIDC_PREFERENCES_DB_KEY });
		await Container.get(OidcService).init();
	};

	beforeAll(async () => {
		await testDb.init();
	});

	beforeEach(async () => {
		await testDb.truncate(['User', 'TrustedSourceEntity']);
		setManagedByEnv(false);
		// Each settings save also refreshes the discovery of the source. No test here reaches a provider.
		vi.spyOn(Container.get(TrustedSourceDiscoveryService), 'refresh').mockResolvedValue();
		await resetOidcConfig();
		owner = await createOwnerWithApiKey();
	});

	afterEach(async () => {
		setManagedByEnv(false);
		await Container.get(SamlService).reset();
		await setCurrentAuthenticationMethod('email');
	});

	describe('GET /settings/sso/oidc', () => {
		it('returns the current OIDC configuration when licensed', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

			expect(response.status).toBe(200);
			expect(response.body).toStrictEqual({
				clientId: '',
				clientSecret: '',
				discoveryEndpoint: 'http://n8n.io/not-set',
				loginEnabled: false,
				prompt: 'select_account',
				authenticationContextClassReference: [],
				additionalScopes: '',
				emailVerifiedRequired: false,
				rpInitiatedLogoutEnabled: false,
			});
		});

		it('exposes exactly the fields the UI configures, and nothing more', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

			expect(response.status).toBe(200);
			expect(Object.keys(response.body).sort()).toEqual(
				[
					'additionalScopes',
					'authenticationContextClassReference',
					'clientId',
					'clientSecret',
					'discoveryEndpoint',
					'emailVerifiedRequired',
					'loginEnabled',
					'prompt',
					'rpInitiatedLogoutEnabled',
				].sort(),
			);
		});

		it('redacts the client secret on read', async () => {
			testServer.license.enable('feat:oidc');
			await testServer.publicApiAgentFor(owner).put('/settings/sso/oidc').send(validConfig);

			const response = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

			expect(response.status).toBe(200);
			expect(response.body.clientSecret).toBe(OIDC_CLIENT_SECRET_REDACTED_VALUE);
			expect(response.body.clientSecret).not.toBe(validConfig.clientSecret);
		});

		it('returns every field of a stored configuration with the secret redacted', async () => {
			testServer.license.enable('feat:oidc');
			await testServer.publicApiAgentFor(owner).put('/settings/sso/oidc').send(validConfig);

			const response = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

			expect(response.status).toBe(200);
			expect(response.body).toStrictEqual({
				...validConfig,
				clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
			});
		});

		describe('with the SSO trusted source flag', () => {
			const sourceSettings = {
				...validConfig,
				clientId: 'source-client',
				clientSecret: 'source-secret',
				additionalScopes: 'offline_access',
			};

			beforeEach(async () => {
				testServer.license.enable('feat:oidc');
				await testServer.publicApiAgentFor(owner).put('/settings/sso/oidc').send(validConfig);
				// Only a direct source write, as the startup check does, makes the row and the source differ.
				await Container.get(TrustedSourceDbStore).saveSsoLogin({
					name: 'SSO (OIDC)',
					issuer: 'https://accounts.example.com',
					protocol: 'oidc',
					config: fromOidcSettings(sourceSettings),
				});
			});

			afterEach(() => {
				vi.unstubAllEnvs();
			});

			it('returns the settings of the trusted source when the flag is on', async () => {
				vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');

				const response = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

				expect(response.status).toBe(200);
				expect(response.body).toStrictEqual({
					...sourceSettings,
					clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
				});
			});

			it('returns the settings row when the flag is off', async () => {
				vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'false');

				const response = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

				expect(response.status).toBe(200);
				expect(response.body).toStrictEqual({
					...validConfig,
					clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
				});
			});
		});

		it('rejects with 403 when not licensed', async () => {
			const response = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', licenseErrorMessage);
		});

		it('rejects with 403 when the API key lacks the oidc:manage scope', async () => {
			testServer.license.enable('feat:oidc');
			const scopedOwner = await createOwnerWithApiKey({ scopes: ['workflow:read'] });

			const response = await testServer.publicApiAgentFor(scopedOwner).get('/settings/sso/oidc');

			expect(response.status).toBe(403);
		});

		it('rejects with 401 without a valid API key', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer.publicApiAgentWithoutApiKey().get('/settings/sso/oidc');

			expect(response.status).toBe(401);
		});
	});

	describe('PUT /settings/sso/oidc', () => {
		it('sets the configuration and returns the updated values with the secret redacted', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send(validConfig);

			expect(response.status).toBe(200);
			expect(response.body).toStrictEqual({
				clientId: validConfig.clientId,
				clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
				discoveryEndpoint: validConfig.discoveryEndpoint,
				loginEnabled: validConfig.loginEnabled,
				prompt: validConfig.prompt,
				authenticationContextClassReference: validConfig.authenticationContextClassReference,
				additionalScopes: validConfig.additionalScopes,
				emailVerifiedRequired: validConfig.emailVerifiedRequired,
				rpInitiatedLogoutEnabled: validConfig.rpInitiatedLogoutEnabled,
			});
		});

		it('takes effect the same way as the UI (write via public API, read via internal API)', async () => {
			testServer.license.enable('feat:oidc');

			await testServer.publicApiAgentFor(owner).put('/settings/sso/oidc').send(validConfig);

			// internal REST responses are wrapped in `{ data }`; the UI client unwraps it.
			const internal = await testServer.authAgentFor(owner).get('/sso/oidc/config');

			expect(internal.status).toBe(200);
			expect(internal.body.data.clientId).toBe(validConfig.clientId);
			expect(internal.body.data.discoveryEndpoint).toBe(validConfig.discoveryEndpoint);
			expect(internal.body.data.clientSecret).toBe(OIDC_CLIENT_SECRET_REDACTED_VALUE);
		});

		it('reads back a configuration written through the internal API (public API is a faithful stand-in)', async () => {
			testServer.license.enable('feat:oidc');

			await testServer.authAgentFor(owner).post('/sso/oidc/config').send(validConfig);

			const publicRead = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');

			expect(publicRead.status).toBe(200);
			expect(publicRead.body.clientId).toBe(validConfig.clientId);
			expect(publicRead.body.discoveryEndpoint).toBe(validConfig.discoveryEndpoint);
			expect(publicRead.body.clientSecret).toBe(OIDC_CLIENT_SECRET_REDACTED_VALUE);
		});

		it('toggles loginEnabled both ways', async () => {
			testServer.license.enable('feat:oidc');

			const enabled = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...validConfig, loginEnabled: true });
			expect(enabled.status).toBe(200);
			expect(enabled.body.loginEnabled).toBe(true);

			const disabled = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...validConfig, loginEnabled: false });
			expect(disabled.status).toBe(200);
			expect(disabled.body.loginEnabled).toBe(false);
		});

		it('persists rpInitiatedLogoutEnabled', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...validConfig, rpInitiatedLogoutEnabled: true });
			expect(response.status).toBe(200);
			expect(response.body.rpInitiatedLogoutEnabled).toBe(true);

			const read = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');
			expect(read.body.rpInitiatedLogoutEnabled).toBe(true);
		});

		it('persists emailVerifiedRequired', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...validConfig, emailVerifiedRequired: true });
			expect(response.status).toBe(200);
			expect(response.body.emailVerifiedRequired).toBe(true);

			const read = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');
			expect(read.body.emailVerifiedRequired).toBe(true);
		});

		it('rejects a partial body missing emailVerifiedRequired with 400', async () => {
			testServer.license.enable('feat:oidc');
			const { emailVerifiedRequired: _emailVerifiedRequired, ...partial } = validConfig;

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send(partial);

			expect(response.status).toBe(400);
		});

		it('keeps the stored secret when the redacted sentinel is submitted', async () => {
			testServer.license.enable('feat:oidc');
			await testServer.publicApiAgentFor(owner).put('/settings/sso/oidc').send(validConfig);

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({
					...validConfig,
					clientId: 'updated-client',
					clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
				});

			expect(response.status).toBe(200);
			expect(response.body.clientId).toBe('updated-client');

			const stored = await Container.get(OidcService).loadConfig(true);
			expect(stored.clientSecret).toBe(validConfig.clientSecret);
		});

		it('rejects a malformed body with 400', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ clientId: 'only-id' });

			expect(response.status).toBe(400);
		});

		it('rejects an unknown body key with 400 and names the key', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...validConfig, extra: true });

			expect(response.status).toBe(400);
			expect(response.body.message).toContain('extra');
		});

		it('rejects a partial body missing loginEnabled with 400', async () => {
			testServer.license.enable('feat:oidc');
			const { loginEnabled: _loginEnabled, ...partial } = validConfig;

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send(partial);

			expect(response.status).toBe(400);
		});

		it('rejects a partial body missing additionalScopes with 400', async () => {
			testServer.license.enable('feat:oidc');
			const { additionalScopes: _additionalScopes, ...partial } = validConfig;

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send(partial);

			expect(response.status).toBe(400);
		});

		it('accepts a GET response body as a PUT body', async () => {
			testServer.license.enable('feat:oidc');
			await testServer.publicApiAgentFor(owner).put('/settings/sso/oidc').send(validConfig);

			const getResponse = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');
			expect(getResponse.status).toBe(200);
			expect(getResponse.body.clientSecret).toBe(OIDC_CLIENT_SECRET_REDACTED_VALUE);

			const putResponse = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...getResponse.body, loginEnabled: true });

			expect(putResponse.status).toBe(200);
			expect(putResponse.body.loginEnabled).toBe(true);
			expect(putResponse.body.clientSecret).toBe(OIDC_CLIENT_SECRET_REDACTED_VALUE);

			// The redacted sentinel round-tripped without clobbering the stored secret.
			const stored = await Container.get(OidcService).loadConfig(true);
			expect(stored.clientSecret).toBe(validConfig.clientSecret);
		});

		it('rejects a well-formed body with invalid values with 400', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...validConfig, discoveryEndpoint: 'not-a-url' });

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message');
		});

		it('rejects with 401 without a valid API key', async () => {
			testServer.license.enable('feat:oidc');

			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.put('/settings/sso/oidc')
				.send(validConfig);

			expect(response.status).toBe(401);
		});

		it('rejects with 403 when the API key lacks the oidc:manage scope', async () => {
			testServer.license.enable('feat:oidc');
			const scopedOwner = await createOwnerWithApiKey({ scopes: ['workflow:read'] });

			const response = await testServer
				.publicApiAgentFor(scopedOwner)
				.put('/settings/sso/oidc')
				.send(validConfig);

			expect(response.status).toBe(403);
		});

		it('rejects with 403 when not licensed', async () => {
			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send(validConfig);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', licenseErrorMessage);
		});

		it('refuses the write with 409 when managed declaratively, and still allows reads', async () => {
			testServer.license.enable('feat:oidc');
			setManagedByEnv(true);

			const write = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send(validConfig);

			expect(write.status).toBe(409);
			expect(write.body).toHaveProperty('message');

			const read = await testServer.publicApiAgentFor(owner).get('/settings/sso/oidc');
			expect(read.status).toBe(200);
		});

		it('rejects with 400 instead of 500 when SAML is already the active authentication method', async () => {
			testServer.license.enable('feat:oidc');
			await Container.get(SamlService).setSamlPreferences({
				...sampleSamlConfig,
				loginEnabled: true,
			});

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/settings/sso/oidc')
				.send({ ...validConfig, loginEnabled: true });

			expect(response.status).toBe(400);
			expect(response.body.message).toContain('saml');
		});
	});
});
