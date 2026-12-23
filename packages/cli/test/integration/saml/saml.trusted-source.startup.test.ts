import type { SamlPreferences } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { type LocalServer, startServer } from '@n8n/backend-network/testing';
import { CacheService } from '@n8n/backend-services';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { SettingsRepository } from '@n8n/db';
import { type Constructable, Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { SsoInstanceSettingsLoader } from '@/instance-settings-loader/loaders/sso/sso.instance-settings-loader';
import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { RSA_TEST_CERTIFICATE } from '@/modules/sso-saml/__tests__/saml-signing-test-fixtures';
import { SAML_PREFERENCES_DB_KEY } from '@/modules/sso-saml/constants';
import { SamlService } from '@/modules/sso-saml/saml.service.ee';
import { SamlTrustedSourceSyncService } from '@/modules/sso-saml/saml-trusted-source-sync.service';
import { SamlValidator } from '@/modules/inbound-auth-core/saml/saml-validator';
import { setCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';

import { sampleMetadata } from './sample-metadata';
import { LicenseMocker } from '../shared/license';

// The entity ID in the sample metadata.
const ISSUER = 'authentik';
const OTHER_ISSUER = 'https://other-idp.example.com';
/** The metadata of another identity provider. */
const otherMetadata = sampleMetadata.replace(`entityID="${ISSUER}"`, `entityID="${OTHER_ISSUER}"`);

let store: TrustedSourceDbStore;
let rows: Repository<TrustedSourceEntity>;
let settingsRepository: SettingsRepository;
let envConfig: GlobalConfig['instanceSettingsLoader'];
let originalEnvConfig: GlobalConfig['instanceSettingsLoader'];

/** The settings as the SAML service of a version before the trusted source saved them. */
const savedSettings = (overrides: Partial<SamlPreferences> = {}): SamlPreferences => ({
	mapping: { email: 'mail', firstName: 'givenName', lastName: 'sn', userPrincipalName: 'upn' },
	metadata: sampleMetadata,
	ignoreSSL: false,
	loginBinding: 'redirect',
	acsBinding: 'post',
	authnRequestsSigned: false,
	loginEnabled: true,
	loginLabel: 'Company login',
	wantAssertionsSigned: true,
	wantMessageSigned: true,
	relayState: 'http://localhost:5678',
	signatureConfig: {
		prefix: 'ds',
		location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
	},
	...overrides,
});

const storeSettingsRow = async (value: string) =>
	await settingsRepository.save({ key: SAML_PREFERENCES_DB_KEY, value, loadOnStartup: true });

const storeSettings = async (settings: SamlPreferences = savedSettings()) =>
	await storeSettingsRow(JSON.stringify(settings));

const settingsRow = async () => await settingsRepository.findByKey(SAML_PREFERENCES_DB_KEY);

/** Writes the settings row as a start with SAML in environment variables does. */
const applyEnvironment = async (env: Partial<GlobalConfig['instanceSettingsLoader']>) => {
	Object.assign(envConfig, { ssoManagedByEnv: true, ...env });
	await Container.get(SsoInstanceSettingsLoader).run();
};

/**
 * Starts the SAML service as a new process does: with nothing in memory, and with the SAML login
 * off until the settings row turns it on. The services that it uses stay shared.
 */
const start = async (): Promise<SamlService> => {
	Container.get(GlobalConfig).sso.saml.loginEnabled = false;
	const dependencies: Constructable[] = Reflect.getMetadata('design:paramtypes', SamlService);
	const samlService: SamlService = Reflect.construct(
		SamlService,
		dependencies.map((dependency) => Container.get(dependency)),
	);
	await samlService.init();
	return samlService;
};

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
	const license = new LicenseMocker();
	license.mockLicenseState(Container.get(LicenseState));
	license.enable('feat:saml');

	store = Container.get(TrustedSourceDbStore);
	rows = Container.get(DataSource).getRepository(TrustedSourceEntity);
	settingsRepository = Container.get(SettingsRepository);
	envConfig = Container.get(GlobalConfig).instanceSettingsLoader;
	originalEnvConfig = { ...envConfig };
});

beforeEach(async () => {
	await testDb.truncate(['TrustedSourceEntity', 'Settings']);
	await Container.get(CacheService).reset();
	await setCurrentAuthenticationMethod('email');
	Container.get(GlobalConfig).sso.saml.loginLabel = '';
});

afterEach(() => {
	Object.assign(envConfig, originalEnvConfig);
	vi.restoreAllMocks();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('SAML settings saved before the upgrade', () => {
	it('get their trusted source at startup, and the login reads the same settings from it', async () => {
		await storeSettings();
		const rowBefore = await settingsRow();

		const samlService = await start();

		const source = await samlSource();
		expect(source).toMatchObject({
			name: 'SSO (SAML)',
			type: 'saml',
			managedBy: 'admin',
			issuer: ISSUER,
		});
		expect(source.config['sso-login']?.saml).toMatchObject({
			enabled: true,
			loginLabel: 'Company login',
			mapping: { email: 'mail', firstName: 'givenName', lastName: 'sn', userPrincipalName: 'upn' },
			metadata: sampleMetadata,
		});
		// The start does not write the settings row.
		expect(await settingsRow()).toEqual(rowBefore);
		// A login that the source decides gets the settings that the login read before.
		expect(await samlService.getTrustedSourceLoginSettings()).toEqual(samlService.samlPreferences);
	});

	it('get their source with the login off when the SAML login is off', async () => {
		await storeSettings(savedSettings({ loginEnabled: false }));

		await start();

		const source = await samlSource();
		expect(source.issuer).toBe(ISSUER);
		expect(source.config['sso-login']?.saml?.enabled).toBe(false);
	});

	it('are left as they are on the next start', async () => {
		await storeSettings();
		await start();
		const before = await rows.find();

		await start();

		// A write encrypts the config again, so an equal row is a row that no start wrote.
		expect(await rows.find()).toEqual(before);
		expect(before).toHaveLength(1);
	});

	it('get one source when two instances start at the same time', async () => {
		await storeSettings();

		await Promise.all([start(), start()]);

		expect(await rows.count()).toBe(1);
		expect((await samlSource()).issuer).toBe(ISSUER);
	});

	it('join an OAuth2 source that has the entity ID, and the next start writes nothing', async () => {
		const triggers = await store.create({
			name: 'Triggers',
			issuer: ISSUER,
			config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
		});
		await storeSettings();

		await start();

		const source = await samlSource();
		expect(source).toMatchObject({ id: triggers.id, name: 'Triggers', type: 'oauth2' });
		expect(source.config.surfaces).toEqual({ trigger: {}, 'sso-login': {} });
		expect(source.config['sso-login']?.saml).toMatchObject({ metadata: sampleMetadata });
		const before = await rows.find();

		await start();

		expect(await rows.find()).toEqual(before);
		expect(before).toHaveLength(1);
	});

	it('bring a source in line that an earlier save left out of date', async () => {
		await storeSettings();
		await start();
		// A save wrote the settings row, and its write to the source failed.
		await storeSettings(savedSettings({ loginLabel: 'Sign in with Acme' }));

		await start();

		expect(await rows.count()).toBe(1);
		expect((await samlSource()).config['sso-login']?.saml?.loginLabel).toBe('Sign in with Acme');
	});

	it('leave the trusted sources as they are when SAML was never configured', async () => {
		await start();

		expect(await rows.count()).toBe(0);
	});

	describe('with a metadata URL', () => {
		let metadataServer: LocalServer;

		beforeAll(async () => {
			metadataServer = await startServer((_req, res) => {
				res.writeHead(200, { 'content-type': 'application/xml' });
				res.end(otherMetadata);
			});
		});

		afterAll(async () => await metadataServer.close());

		it('store the document that the start fetched, under its entity ID', async () => {
			const metadataUrl = `${metadataServer.url}/idp/metadata`;
			// The row holds the document of the last save. The provider serves a newer one.
			await storeSettings(savedSettings({ metadata: sampleMetadata, metadataUrl }));

			await start();

			const source = await samlSource();
			expect(source.issuer).toBe(OTHER_ISSUER);
			expect(source.config['sso-login']?.saml).toMatchObject({
				metadata: otherMetadata,
				metadataUrl,
			});
		});
	});
});

describe('SAML settings in environment variables', () => {
	it('are stored as a trusted source at startup', async () => {
		await applyEnvironment({ samlMetadata: sampleMetadata, samlLoginEnabled: true });

		const samlService = await start();

		const source = await samlSource();
		expect(source).toMatchObject({ name: 'SSO (SAML)', issuer: ISSUER });
		expect(source.config['sso-login']?.saml).toMatchObject({
			enabled: true,
			metadata: sampleMetadata,
		});
		expect(await samlService.getTrustedSourceLoginSettings()).toEqual(samlService.samlPreferences);
	});

	it('move the login to the source of the new provider when the metadata changes', async () => {
		await applyEnvironment({ samlMetadata: sampleMetadata, samlLoginEnabled: true });
		await start();

		await applyEnvironment({ samlMetadata: otherMetadata, samlLoginEnabled: true });
		await start();

		expect(await rows.count()).toBe(1);
		const source = await samlSource();
		expect(source.issuer).toBe(OTHER_ISSUER);
		expect(source.config['sso-login']?.saml?.metadata).toBe(otherMetadata);
	});

	it('remove the SAML login from the trusted sources when the login is turned off', async () => {
		await applyEnvironment({ samlMetadata: sampleMetadata, samlLoginEnabled: true });
		await start();

		// The row that the environment writes for a login that is off names no provider.
		await applyEnvironment({ samlMetadata: sampleMetadata, samlLoginEnabled: false });
		await start();

		expect(await rows.count()).toBe(0);
	});
});

describe('a save on another main instance during the start', () => {
	/** Runs `save` when the start-up step begins. */
	const saveDuringTheStep = (save: () => Promise<void>) => {
		const sync = Container.get(SamlTrustedSourceSyncService);
		const syncOnStartup = sync.syncOnStartup.bind(sync);
		vi.spyOn(sync, 'syncOnStartup').mockImplementationOnce(async (input) => {
			await save();
			return await syncOnStartup(input);
		});
	};

	/** Writes what a save of the SAML settings writes: the settings row, then the source. */
	const saveOnAnotherMain = async (settings: SamlPreferences) => {
		await storeSettings(settings);
		await Container.get(SamlTrustedSourceSyncService).store({ settings, entityIdOf: () => ISSUER });
	};

	it('leaves the settings of that save in the source', async () => {
		const logInfo = vi.spyOn(Container.get(Logger), 'info');
		await storeSettings();
		saveDuringTheStep(
			async () => await saveOnAnotherMain(savedSettings({ loginLabel: 'Sign in with Acme' })),
		);

		await start();

		expect(await rows.count()).toBe(1);
		expect((await samlSource()).config['sso-login']?.saml?.loginLabel).toBe('Sign in with Acme');
		expect(logInfo).toHaveBeenCalledWith(
			'The SAML settings changed during the start, so the startup step leaves the trusted source to that save',
		);
	});

	it('leaves the SAML login that the first save stored', async () => {
		saveDuringTheStep(async () => await saveOnAnotherMain(savedSettings()));

		await start();

		expect(await rows.count()).toBe(1);
		expect((await samlSource()).issuer).toBe(ISSUER);
	});
});

describe('SAML settings that the start cannot copy', () => {
	it('stay in use, and the log names the setting that a trusted source cannot hold', async () => {
		const logError = vi.spyOn(Container.get(Logger), 'error');
		// Not a URL, so the start falls back on the stored metadata, as before.
		await storeSettings(savedSettings({ metadataUrl: 'idp.example.com/metadata' }));
		const rowBefore = await settingsRow();

		const samlService = await start();

		expect(await rows.count()).toBe(0);
		expect(logError).toHaveBeenCalledWith(
			'Could not store the SAML settings as a trusted source at startup, the next start tries again (not_valid_trusted_source): sso-login.saml.metadataUrl: Invalid URL',
			expect.anything(),
		);
		expect(await settingsRow()).toEqual(rowBefore);
		expect(samlService.samlPreferences.loginEnabled).toBe(true);
		expect(samlService.getIdentityProviderInstance().entityMeta.getEntityID()).toBe(ISSUER);
	});

	it('are reset as before when the row is not JSON, and no source keeps the SAML login', async () => {
		await storeSettings();
		await start();
		await storeSettingsRow('{"metadata": ');

		const samlService = await start();

		expect(await rows.count()).toBe(0);
		expect(await settingsRow()).toBeNull();
		expect(samlService.samlPreferences.loginEnabled).toBe(false);
	});
});

describe('a signing key that cannot be decrypted', () => {
	it('goes to the source as the settings hold it, and the start does not read it', async () => {
		await storeSettings(
			savedSettings({
				authnRequestsSigned: true,
				signingPrivateKey: 'not-a-ciphertext',
				signingCertificate: RSA_TEST_CERTIFICATE,
			}),
		);

		const samlService = await start();

		expect((await samlSource()).config['sso-login']?.saml).toMatchObject({
			authnRequestsSigned: true,
			signingPrivateKey: 'not-a-ciphertext',
			signingCertificate: RSA_TEST_CERTIFICATE,
		});
		expect(samlService.samlPreferences.loginEnabled).toBe(true);
	});
});
