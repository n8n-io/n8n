const discoveryMock = vi.fn();

vi.mock('openid-client', async () => ({
	...(await vi.importActual<typeof import('openid-client')>('openid-client')),
	discovery: discoveryMock,
}));

import type { OidcConfigDto } from '@n8n/api-types';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { CacheService, EventService } from '@n8n/backend-services';
import { SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import type * as openidClient from 'openid-client';
import type { MockInstance } from 'vitest';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OIDC_PREFERENCES_DB_KEY } from '@/modules/sso-oidc/constants';
import { OidcTrustedSourceSyncService } from '@/modules/sso-oidc/oidc-trusted-source-sync.service';
import { OidcService } from '@/modules/sso-oidc/oidc.service.ee';

const ISSUER = 'https://idp.example.com/realms/n8n';

let realClient: typeof openidClient;
let oidcService: OidcService;
let sync: OidcTrustedSourceSyncService;
let store: TrustedSourceDbStore;
let rows: Repository<TrustedSourceEntity>;
let settingsRepository: SettingsRepository;

const settings = (overrides: Partial<OidcConfigDto> = {}): OidcConfigDto => ({
	clientId: 'sso-client',
	clientSecret: 'sso-secret',
	// Not under the issuer's path, so the test fails if the issuer is guessed from the URL.
	discoveryEndpoint: 'https://idp.example.com/discovery/openid-configuration',
	loginEnabled: true,
	prompt: 'select_account',
	authenticationContextClassReference: [],
	additionalScopes: '',
	rpInitiatedLogoutEnabled: false,
	emailVerifiedRequired: true,
	...overrides,
});

/** The settings row as a version before the trusted source wrote it. */
const storeSettingsRow = async (value: string) =>
	await settingsRepository.save({ key: OIDC_PREFERENCES_DB_KEY, value, loadOnStartup: true });

const storeSettings = async (s: OidcConfigDto = settings()) =>
	await storeSettingsRow(
		JSON.stringify({ ...s, clientSecret: await Container.get(Cipher).encryptV2(s.clientSecret) }),
	);

/** Starts the service and waits for the sync that the start does not wait for. */
const start = async () => {
	const syncOnStartup = vi.spyOn(sync, 'syncOnStartup');
	await oidcService.init();
	await syncOnStartup.mock.results.at(-1)?.value;
	syncOnStartup.mockRestore();
};

const ssoSource = async () => {
	const [source, ...others] = await store.listBySurface('sso-login');
	expect(others).toEqual([]);
	return source;
};

beforeAll(async () => {
	realClient = await vi.importActual<typeof openidClient>('openid-client');
	await testModules.loadModules(['inbound-auth-core']);
	await testDb.init();
	await Container.get(CacheService).init();

	oidcService = Container.get(OidcService);
	sync = Container.get(OidcTrustedSourceSyncService);
	store = Container.get(TrustedSourceDbStore);
	rows = Container.get(DataSource).getRepository(TrustedSourceEntity);
	settingsRepository = Container.get(SettingsRepository);
});

beforeEach(async () => {
	await testDb.truncate(['TrustedSourceEntity', 'Settings']);
	await Container.get(CacheService).reset();
	discoveryMock.mockReset();
	discoveryMock.mockResolvedValue(new realClient.Configuration({ issuer: ISSUER }, 'sso-client'));
});

afterAll(async () => {
	await testDb.terminate();
});

describe('OIDC settings saved before the upgrade', () => {
	it('are stored as a trusted source at startup, and the login settings stay as they were', async () => {
		await storeSettings();
		const settingsBefore = await settingsRepository.findByKey(OIDC_PREFERENCES_DB_KEY);

		await start();

		const source = await ssoSource();
		expect(source).toMatchObject({ name: 'SSO (OIDC)', managedBy: 'admin', issuer: ISSUER });
		expect(source.config['sso-login']?.oidc).toEqual({
			enabled: true,
			emailVerifiedRequired: true,
			discoveryEndpoint: settings().discoveryEndpoint,
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			prompt: 'select_account',
			acrValues: [],
			additionalScopes: '',
			rpInitiatedLogoutEnabled: false,
			givenTriggerSettings: [],
		});
		expect(await settingsRepository.findByKey(OIDC_PREFERENCES_DB_KEY)).toEqual(settingsBefore);
		expect(oidcService.getRedactedConfig()).toMatchObject({
			clientId: 'sso-client',
			loginEnabled: true,
		});
	});

	it('are left as they are on the next start, with no provider call', async () => {
		await storeSettings();
		await start();
		const [before] = await rows.find();
		discoveryMock.mockClear();

		await start();

		expect(discoveryMock).not.toHaveBeenCalled();
		const after = await rows.find();
		expect(after).toHaveLength(1);
		expect(after[0].updatedAt).toEqual(before.updatedAt);
	});

	it('are stored on a later start when the provider cannot be reached at first', async () => {
		await storeSettings();
		discoveryMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

		await start();

		expect(await rows.count()).toBe(0);

		await start();

		expect(await ssoSource()).toMatchObject({ issuer: ISSUER });
	});

	it('repair a source that a later save left out of date', async () => {
		await storeSettings();
		await start();
		// A save whose source write failed: the settings row changed, the source did not.
		await storeSettings(settings({ clientId: 'new-client', loginEnabled: false }));
		discoveryMock.mockClear();

		await start();

		expect(discoveryMock).not.toHaveBeenCalled();
		expect(await rows.count()).toBe(1);
		expect((await ssoSource()).config['sso-login']?.oidc).toMatchObject({
			clientId: 'new-client',
			enabled: false,
		});
	});

	it('are stored again on the next start after an admin deleted their source with the login off', async () => {
		await storeSettings(settings({ loginEnabled: false }));
		await start();
		const deleted = await ssoSource();
		// The delete removes only the source. The settings row keeps the settings.
		await store.delete(deleted.id);

		await start();

		const source = await ssoSource();
		expect(source).toMatchObject({ issuer: ISSUER });
		expect(source.id).not.toBe(deleted.id);
		expect(source.config['sso-login']?.oidc).toMatchObject({
			clientId: 'sso-client',
			enabled: false,
		});
	});

	it('are added to an admin source that already has the issuer', async () => {
		const admin = await store.create({
			name: 'Okta triggers',
			issuer: ISSUER,
			config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
		});
		await storeSettings();

		await start();

		expect(await rows.count()).toBe(1);
		const source = await ssoSource();
		expect(source).toMatchObject({ id: admin.id, name: 'Okta triggers' });
		expect(Object.keys(source.config.surfaces).sort()).toEqual(['sso-login', 'trigger']);
	});

	it('are stored once when two mains start together', async () => {
		await storeSettings();
		const readSettings = async () => ({ kind: 'settings' as const, settings: settings() });
		const discoverIssuer = async () => ISSUER;

		await Promise.all([
			sync.syncOnStartup({ readSettings, discoverIssuer }),
			sync.syncOnStartup({ readSettings, discoverIssuer }),
		]);

		expect(await rows.count()).toBe(1);
	});

	it('are not stored when OIDC was never configured', async () => {
		await start();

		expect(discoveryMock).not.toHaveBeenCalled();
		expect(await rows.count()).toBe(0);
	});
});

describe('OIDC settings with the SSO source on triggers', () => {
	let emitSpy: MockInstance<EventService['emit']>;
	const startupOutcomes = () =>
		emitSpy.mock.calls
			.filter(([name]) => name === 'sso-trusted-source-startup-checked')
			.map(([, payload]) => (payload as { outcome: string }).outcome);

	beforeEach(() => {
		emitSpy = vi.spyOn(Container.get(EventService), 'emit');
	});

	afterEach(() => {
		emitSpy.mockRestore();
		vi.unstubAllEnvs();
	});

	it('give the source the trigger settings at the next start, and are unchanged on the start after', async () => {
		await storeSettings();
		await start();
		vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE_TRIGGERS', 'true');

		await start();
		await start();

		const source = await ssoSource();
		expect(source.config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
		expect(startupOutcomes()).toEqual(['created', 'updated', 'unchanged']);
	});

	it('take the trigger settings off the source at the next start with the flag off', async () => {
		vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE_TRIGGERS', 'true');
		await storeSettings();
		await start();
		vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE_TRIGGERS', 'false');

		await start();

		const source = await ssoSource();
		expect(source.config.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
		expect(startupOutcomes()).toEqual(['created', 'updated']);
	});
});

describe('OIDC turned off by environment variables', () => {
	/** The settings row as the environment variables write it when OIDC is off. */
	const turnOffByEnv = async () => await storeSettingsRow(JSON.stringify({ loginEnabled: false }));

	it('removes the OIDC login, and deletes the source that the SSO settings created', async () => {
		await storeSettings();
		await start();
		const holder = await ssoSource();
		await turnOffByEnv();
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		await start();

		expect(await store.listBySurface('sso-login')).toEqual([]);
		expect(await rows.count()).toBe(0);
		expect(emit).toHaveBeenCalledWith('sso-trusted-source-changed', {
			protocol: 'oidc',
			origin: 'startup',
			sourceId: holder.id,
			issuer: ISSUER,
			change: 'deleted',
		});
		expect(emit).toHaveBeenCalledWith('sso-trusted-source-startup-checked', {
			protocol: 'oidc',
			outcome: 'removed',
			loginEnabled: false,
		});
		expect(oidcService.getRedactedConfig()).toMatchObject({ loginEnabled: false });
		emit.mockRestore();
	});

	it('keeps an admin source and its other surfaces', async () => {
		const admin = await store.create({
			name: 'Okta triggers',
			issuer: ISSUER,
			config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
		});
		await storeSettings();
		await start();
		await turnOffByEnv();

		await start();

		const kept = await store.getById(admin.id);
		expect(kept).toMatchObject({ name: 'Okta triggers', issuer: ISSUER });
		expect(Object.keys(kept!.config.surfaces)).toEqual(['trigger']);
		expect(kept!.config['sso-login']).toBeUndefined();
	});

	it('change nothing on the next start', async () => {
		await storeSettings();
		await start();
		await turnOffByEnv();
		await start();
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		await start();

		expect(emit).not.toHaveBeenCalledWith('sso-trusted-source-startup-checked', expect.anything());
		expect(emit).not.toHaveBeenCalledWith('sso-trusted-source-changed', expect.anything());
		emit.mockRestore();
	});
});

describe('corrupt OIDC settings at startup', () => {
	it.each([
		['a value that is not JSON', async () => await storeSettingsRow('{not json')],
		[
			'a secret that does not decrypt',
			async () =>
				await storeSettingsRow(
					JSON.stringify({ ...settings(), clientSecret: 'missing-key:ciphertext' }),
				),
		],
	])('with %s create no source and keep the login state', async (_case, corrupt) => {
		await corrupt();

		await expect(start()).resolves.toBeUndefined();

		expect(await rows.count()).toBe(0);
		expect(discoveryMock).not.toHaveBeenCalled();
		// The login falls back to the defaults, as it does without this sync.
		expect(oidcService.getRedactedConfig()).toMatchObject({ loginEnabled: false });
	});

	it('report the failure for telemetry', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		await storeSettingsRow(
			JSON.stringify({ ...settings(), clientSecret: 'missing-key:ciphertext' }),
		);

		await start();

		expect(emit).toHaveBeenCalledWith('oidc-trusted-source-sync-failed', {
			reason: 'secret_not_decryptable',
			hadSource: false,
			loginEnabled: null,
		});
		emit.mockRestore();
	});

	it('set the source that holds the login to error with the reason', async () => {
		await storeSettings();
		await start();
		const holder = await ssoSource();
		await storeSettingsRow(
			JSON.stringify({ ...settings(), clientSecret: 'missing-key:ciphertext' }),
		);

		await expect(start()).resolves.toBeUndefined();

		expect(await store.getById(holder.id)).toMatchObject({
			status: 'error',
			lastError: 'The stored OIDC client secret cannot be decrypted',
			config: holder.config,
		});
		// The discovery task would set the status again; it waits for the error retry interval.
		expect(await store.listDue(10)).toEqual([]);
	});
});
