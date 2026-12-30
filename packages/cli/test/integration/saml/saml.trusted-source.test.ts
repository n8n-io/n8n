import type { SamlPreferences } from '@n8n/api-types';
import { type LocalServer, startServer } from '@n8n/backend-network/testing';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { CacheService } from '@n8n/backend-services';
import { SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import {
	RSA_TEST_CERTIFICATE,
	RSA_TEST_PRIVATE_KEY,
} from '@/modules/sso-saml/__tests__/saml-signing-test-fixtures';
import { SAML_PREFERENCES_DB_KEY } from '@/modules/sso-saml/constants';
import { InvalidSamlMetadataError } from '@/modules/inbound-auth-core/saml/invalid-saml-metadata.error';
import { SamlService } from '@/modules/sso-saml/saml.service.ee';
import { toSamlSettings } from '@/modules/sso-saml/saml-trusted-source';
import { SamlValidator } from '@/modules/inbound-auth-core/saml/saml-validator';
import { setCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';

import { sampleConfig, sampleMetadata } from './sample-metadata';

// The entity ID in the sample metadata.
const ISSUER = 'authentik';

let samlService: SamlService;
let store: TrustedSourceDbStore;
let rows: Repository<TrustedSourceEntity>;

const settings = (overrides: Partial<SamlPreferences> = {}): Partial<SamlPreferences> => ({
	...sampleConfig,
	signingPrivateKey: '',
	signingCertificate: '',
	loginEnabled: true,
	...overrides,
});

const samlSource = async () => {
	const [source, ...others] = await store.listBySurface('sso-login');
	expect(others).toEqual([]);
	return source;
};

beforeAll(async () => {
	await testModules.loadModules(['inbound-auth-core']);
	await testDb.init();
	await Container.get(CacheService).init();
	await Container.get(SamlValidator).init();

	samlService = Container.get(SamlService);
	store = Container.get(TrustedSourceDbStore);
	rows = Container.get(DataSource).getRepository(TrustedSourceEntity);
});

beforeEach(async () => {
	await testDb.truncate(['TrustedSourceEntity', 'Settings']);
	await Container.get(CacheService).reset();
	await setCurrentAuthenticationMethod('email');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('SAML settings as a trusted source', () => {
	it('creates one source of the SAML type under the entity ID of the identity provider', async () => {
		await samlService.setSamlPreferences(settings({ loginLabel: 'Company login' }));

		const source = await samlSource();
		expect(source).toMatchObject({
			name: 'SSO (SAML)',
			type: 'saml',
			managedBy: 'admin',
			issuer: ISSUER,
		});
		expect(source.config.authentication).toEqual({ type: 'saml' });
		expect(source.config.surfaces).toEqual({ 'sso-login': {} });
		expect(source.config['sso-login']).toEqual({
			saml: {
				enabled: true,
				loginLabel: 'Company login',
				emailVerifiedRequired: sampleConfig.emailVerifiedRequired,
				// The settings save does not take a relay state, so the service keeps its own.
				relayState: samlService.samlPreferences.relayState,
				mapping: sampleConfig.mapping,
				metadata: sampleMetadata,
				ignoreSSL: sampleConfig.ignoreSSL,
				loginBinding: sampleConfig.loginBinding,
				acsBinding: sampleConfig.acsBinding,
				authnRequestsSigned: sampleConfig.authnRequestsSigned,
				wantAssertionsSigned: sampleConfig.wantAssertionsSigned,
				wantMessageSigned: sampleConfig.wantMessageSigned,
				signatureConfig: sampleConfig.signatureConfig,
			},
		});
		expect(toSamlSettings(source.config)).toEqual(samlService.samlPreferences);
	});

	it('disables the source when SAML login is turned off, and enables it again', async () => {
		await samlService.setSamlPreferences(settings());

		await samlService.setSamlPreferences({ loginEnabled: false });

		expect(await rows.count()).toBe(1);
		expect((await samlSource()).config['sso-login']?.saml?.enabled).toBe(false);

		await samlService.setSamlPreferences({ loginEnabled: true });

		expect(await rows.count()).toBe(1);
		expect((await samlSource()).config['sso-login']?.saml?.enabled).toBe(true);
	});

	it('fails the save with the metadata error and creates no source', async () => {
		await expect(
			samlService.setSamlPreferences(settings({ metadata: '<xml>not metadata</xml>' })),
		).rejects.toThrow(InvalidSamlMetadataError);

		expect(await rows.count()).toBe(0);
	});

	it('removes the source when the settings no longer have metadata', async () => {
		await samlService.setSamlPreferences(settings());

		await samlService.setSamlPreferences({ loginEnabled: false, metadata: '' });

		expect(await rows.count()).toBe(0);
		expect(
			await Container.get(SettingsRepository).findByKey(SAML_PREFERENCES_DB_KEY),
		).toMatchObject({ value: expect.stringContaining('"loginEnabled":false') });
	});

	it('removes the source when the settings are reset', async () => {
		await samlService.setSamlPreferences(settings());

		await samlService.reset();

		expect(await rows.count()).toBe(0);
		expect(await Container.get(SettingsRepository).findByKey(SAML_PREFERENCES_DB_KEY)).toBeNull();
	});

	it('adds the SAML login to an OAuth2 source that has the entity ID', async () => {
		const triggers = await store.create({
			name: 'Triggers',
			issuer: ISSUER,
			config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
		});

		await samlService.setSamlPreferences(settings());

		expect(await rows.count()).toBe(1);
		const source = await samlSource();
		expect(source).toMatchObject({ id: triggers.id, name: 'Triggers', type: 'oauth2' });
		expect(source.config.authentication.type).toBe('oauth2');
		expect(source.config.surfaces).toEqual({ trigger: {}, 'sso-login': {} });
		expect(source.config['sso-login']?.saml).toMatchObject({
			enabled: true,
			metadata: sampleMetadata,
		});
	});

	it('stores the signing key as the settings hold it, and never the plain key', async () => {
		vi.stubEnv('N8N_ENV_FEAT_SIGNED_SAML_REQUESTS', 'true');
		const cipher = Container.get(Cipher);

		await samlService.setSamlPreferences(
			settings({
				authnRequestsSigned: true,
				signingPrivateKey: RSA_TEST_PRIVATE_KEY,
				signingCertificate: RSA_TEST_CERTIFICATE,
			}),
		);

		const row = await rows.findOneByOrFail({ issuer: ISSUER });
		const keyLine = RSA_TEST_PRIVATE_KEY.split('\n')[1];
		expect(row.config).not.toContain(keyLine);
		// The document that the row decrypts to does not have the plain key either.
		expect(await cipher.decryptV2(row.config)).not.toContain(keyLine);
		const saml = (await samlSource()).config['sso-login']?.saml;
		expect(saml).toMatchObject({
			authnRequestsSigned: true,
			signingCertificate: RSA_TEST_CERTIFICATE,
		});
		const savedSettings =
			await Container.get(SettingsRepository).findByKey(SAML_PREFERENCES_DB_KEY);
		expect(saml?.signingPrivateKey).toBe(
			jsonParse<SamlPreferences>(savedSettings?.value ?? '{}').signingPrivateKey,
		);
		expect(await cipher.decryptV2(saml?.signingPrivateKey ?? '')).toBe(RSA_TEST_PRIVATE_KEY);
	});

	describe('with a metadata URL', () => {
		let metadataServer: LocalServer;

		beforeAll(async () => {
			metadataServer = await startServer((_req, res) => {
				res.writeHead(200, { 'content-type': 'application/xml' });
				res.end(sampleMetadata);
			});
		});

		afterAll(async () => await metadataServer.close());

		it('stores the URL and the metadata that n8n fetched from it', async () => {
			const metadataUrl = `${metadataServer.url}/idp/metadata`;

			await samlService.setSamlPreferences(settings({ metadata: '', metadataUrl }));

			expect((await samlSource()).config['sso-login']?.saml).toMatchObject({
				metadata: sampleMetadata,
				metadataUrl,
			});
		});
	});
});
