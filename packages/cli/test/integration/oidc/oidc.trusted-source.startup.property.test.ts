const discoveryMock = vi.fn();

vi.mock('openid-client', async () => ({
	...(await vi.importActual<typeof import('openid-client')>('openid-client')),
	discovery: discoveryMock,
}));

import { OidcConfigDto } from '@n8n/api-types';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { CacheService } from '@n8n/backend-services';
import { SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import fc from 'fast-check';
import isUndefined from 'lodash/isUndefined';
import omitBy from 'lodash/omitBy';
import { Cipher } from 'n8n-core';
import type * as openidClient from 'openid-client';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { randomStoredOidcSettings } from '@/modules/sso-oidc/__tests__/test-utils/random-oidc-settings';
import { OIDC_PREFERENCES_DB_KEY } from '@/modules/sso-oidc/constants';
import { toOidcSettings } from '@/modules/sso-oidc/oidc-trusted-source';
import { OidcTrustedSourceSyncService } from '@/modules/sso-oidc/oidc-trusted-source-sync.service';
import { OidcService } from '@/modules/sso-oidc/oidc.service.ee';

// Each run truncates and writes real rows, so it runs fewer cases than the pure property tests.
const RUNS = { numRuns: 150 };

let realClient: typeof openidClient;
let oidcService: OidcService;
let sync: OidcTrustedSourceSyncService;
let store: TrustedSourceDbStore;
let rows: Repository<TrustedSourceEntity>;
let settingsRepository: SettingsRepository;

const randomIssuer = fc.webUrl({ authoritySettings: { withPort: true } });

const reset = async () => {
	await testDb.truncate(['TrustedSourceEntity', 'Settings']);
	await Container.get(CacheService).reset();
	discoveryMock.mockReset();
};

const storeSettings = async (stored: Record<string, unknown> & { clientSecret: string }) =>
	await settingsRepository.save({
		key: OIDC_PREFERENCES_DB_KEY,
		value: JSON.stringify({
			...stored,
			clientSecret: await Container.get(Cipher).encryptV2(stored.clientSecret),
		}),
		loadOnStartup: true,
	});

/** Starts the service and waits for the sync that the start does not wait for. */
const start = async () => {
	const syncOnStartup = vi.spyOn(sync, 'syncOnStartup');
	await oidcService.init();
	await syncOnStartup.mock.results.at(-1)?.value;
	syncOnStartup.mockRestore();
};

const discoversIssuer = (issuer: string) =>
	discoveryMock.mockResolvedValue(new realClient.Configuration({ issuer }, 'client'));

const withoutUndefined = (value: object) => omitBy(value, isUndefined);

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

beforeEach(() => {
	// The start refreshes a source with no OIDC discovery document. These tests make no network call.
	vi.spyOn(Container.get(TrustedSourceDiscoveryService), 'refresh').mockResolvedValue();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('any OIDC settings saved before the upgrade', () => {
	it('become one trusted source on the first start, and stay as they are on the next', async () => {
		await fc.assert(
			fc.asyncProperty(randomStoredOidcSettings, randomIssuer, async (stored, issuer) => {
				await reset();
				discoversIssuer(issuer);
				await storeSettings(stored);
				const settingsRow = await settingsRepository.findByKey(OIDC_PREFERENCES_DB_KEY);

				await start();

				const sources = await store.listBySurface('sso-login');
				expect(sources).toHaveLength(1);
				const [source] = sources;
				expect(source).toMatchObject({ issuer, status: 'unchecked', lastError: null });
				expect(withoutUndefined(toOidcSettings(source.config) ?? {})).toEqual(
					withoutUndefined(OidcConfigDto.parse(stored)),
				);
				expect(await settingsRepository.findByKey(OIDC_PREFERENCES_DB_KEY)).toEqual(settingsRow);

				const [before] = await rows.find();
				discoveryMock.mockClear();

				await start();

				expect(discoveryMock).not.toHaveBeenCalled();
				const after = await rows.find();
				expect(after).toHaveLength(1);
				expect(after[0].config).toBe(before.config);
				expect(after[0].updatedAt).toEqual(before.updatedAt);
			}),
			RUNS,
		);
	});

	it('replace the settings of a source that holds an older version of them', async () => {
		await fc.assert(
			fc.asyncProperty(
				randomStoredOidcSettings,
				randomStoredOidcSettings,
				randomIssuer,
				async (older, current, issuer) => {
					await reset();
					discoversIssuer(issuer);
					// The older save wrote a source; the row then changed without a source write.
					await oidcService.updateConfig(OidcConfigDto.parse({ ...older, loginEnabled: false }));
					const holder = (await store.listBySurface('sso-login'))[0];
					await storeSettings({ ...current, discoveryEndpoint: older.discoveryEndpoint });

					await start();

					const sources = await store.listBySurface('sso-login');
					expect(sources).toHaveLength(1);
					expect(sources[0].id).toBe(holder.id);
					expect(withoutUndefined(toOidcSettings(sources[0].config) ?? {})).toEqual(
						withoutUndefined(
							OidcConfigDto.parse({ ...current, discoveryEndpoint: older.discoveryEndpoint }),
						),
					);
				},
			),
			{ numRuns: 75 },
		);
	});
});
