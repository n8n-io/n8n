import { OidcConfigDto } from '@n8n/api-types';
import { mockLogger } from '@n8n/backend-test-utils';
import type { Settings, SettingsRepository } from '@n8n/db';
import {
	holdsSsoLoginOf,
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSourceConfigLatest,
} from '@n8n/inbound-auth';
import fc from 'fast-check';
import isUndefined from 'lodash/isUndefined';
import omitBy from 'lodash/omitBy';
import type { Cipher } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { parseStoredOidcSettings } from '../oidc-settings';
import { fromOidcSettings, toOidcSettings } from '../oidc-trusted-source';
import { OidcService } from '../oidc.service.ee';
import { randomStoredValue, randomStoredOidcSettings } from './test-utils/random-oidc-settings';

// Each run is a pure parse, so many runs are cheap. A failure prints the seed to replay it.
const RUNS = { numRuns: 3000 };

const decryptAsIs = async (secret: string) => await Promise.resolve(secret);

/** The config the store would write: parsed, migrated, and read back from its stored JSON. */
const storedConfigOf = (settings: OidcConfigDto): TrustedSourceConfigLatest => {
	const schema = trustedSourceConfigSchemaFor('admin');
	const written = migrateToLatest(schema.parse(fromOidcSettings(settings)), { managedBy: 'admin' });
	// The store writes JSON, so a value that JSON cannot hold must not reach the config.
	const readBack = jsonParse<unknown>(JSON.stringify(written));
	return migrateToLatest(schema.parse(readBack), { managedBy: 'admin' });
};

const withoutUndefined = (value: object) => omitBy(value, isUndefined);

/** The settings as the source keeps them: an empty trigger setting is the same as none. */
const asKeptBySource = (settings: OidcConfigDto) =>
	withoutUndefined({
		...settings,
		accessTokenAudience: settings.accessTokenAudience || undefined,
		userClaim: settings.userClaim || undefined,
	});

describe('every OIDC settings row a version of n8n can store', () => {
	it('is read as the settings the admin saved, with the endpoint as entered', async () => {
		await fc.assert(
			fc.asyncProperty(randomStoredOidcSettings, async (stored) => {
				const result = await parseStoredOidcSettings(JSON.stringify(stored), decryptAsIs);
				expect(result).toEqual({ kind: 'settings', settings: OidcConfigDto.parse(stored) });
				expect(result.kind === 'settings' && result.settings.discoveryEndpoint).toBe(
					stored.discoveryEndpoint,
				);
			}),
			RUNS,
		);
	});

	it('without a discovery endpoint is not configured, or invalid when the login is on', async () => {
		await fc.assert(
			fc.asyncProperty(
				randomStoredOidcSettings,
				fc.constantFrom('', undefined),
				async (stored, discoveryEndpoint) => {
					const value = JSON.stringify({ ...stored, discoveryEndpoint });
					const result = await parseStoredOidcSettings(value, decryptAsIs);
					if (stored.loginEnabled === true) {
						expect(result).toMatchObject({ kind: 'invalid', code: 'invalid_settings' });
					} else {
						expect(result).toEqual({ kind: 'none' });
					}
				},
			),
			RUNS,
		);
	});

	it.each([
		['the env loader with OIDC off', '{"loginEnabled":false}'],
		[
			'the settings page defaults',
			JSON.stringify({
				clientId: '',
				clientSecret: '',
				discoveryEndpoint: '',
				loginEnabled: false,
				prompt: 'select_account',
				authenticationContextClassReference: [],
				additionalScopes: '',
				rpInitiatedLogoutEnabled: false,
			}),
		],
	])('written by %s is read as not configured', async (_case, value) => {
		expect(await parseStoredOidcSettings(value, decryptAsIs)).toEqual({ kind: 'none' });
	});

	it('maps to a config the trusted-source schema accepts, with the OIDC login on it', () => {
		fc.assert(
			fc.property(randomStoredOidcSettings, (stored) => {
				const settings = OidcConfigDto.parse(stored);
				const result = trustedSourceConfigSchemaFor('admin').safeParse(fromOidcSettings(settings));
				if (!result.success) throw result.error;
				const config = migrateToLatest(result.data, { managedBy: 'admin' });
				expect(holdsSsoLoginOf(config, 'oidc')).toBe(true);
			}),
			RUNS,
		);
	});

	it('comes back unchanged from the stored trusted source', () => {
		fc.assert(
			fc.property(randomStoredOidcSettings, (stored) => {
				const settings = OidcConfigDto.parse(stored);
				const roundTrip = toOidcSettings(storedConfigOf(settings));
				expect(roundTrip && withoutUndefined(roundTrip)).toEqual(asKeptBySource(settings));
			}),
			RUNS,
		);
	});
});

describe('any OIDC settings row, valid or not', () => {
	const settingsRepository = mock<SettingsRepository>();
	const cipher = mock<Cipher>();
	const login = new OidcService(
		settingsRepository,
		mock(),
		mock(),
		mock(),
		mock(),
		cipher,
		mockLogger(),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
	);

	beforeEach(() => {
		cipher.decryptV2.mockImplementation(decryptAsIs);
	});

	it('never makes the sync reader throw', async () => {
		await fc.assert(
			fc.asyncProperty(randomStoredValue, async (value) => {
				const result = await parseStoredOidcSettings(value, decryptAsIs);
				expect(['none', 'settings', 'invalid']).toContain(result.kind);
				if (result.kind === 'invalid') expect(result.reason).not.toBe('');
			}),
			RUNS,
		);
	});

	it('is read as settings by the sync exactly when the login reads it', async () => {
		await fc.assert(
			fc.asyncProperty(randomStoredValue, async (value) => {
				settingsRepository.findByKey.mockResolvedValue(mock<Settings>({ value }));

				const forLogin = await login.loadConfigurationFromDatabase(true);
				const forSync = await parseStoredOidcSettings(value, decryptAsIs);

				expect(forSync.kind === 'settings').toBe(forLogin !== undefined);
				if (forSync.kind === 'settings' && forLogin) {
					expect(forSync.settings).toEqual({
						...forLogin,
						discoveryEndpoint: forSync.settings.discoveryEndpoint,
					});
					expect(new URL(forSync.settings.discoveryEndpoint).href).toBe(
						forLogin.discoveryEndpoint.href,
					);
				}
			}),
			RUNS,
		);
	});

	it('gives the sync a config the trusted-source schema accepts whenever it reads settings', async () => {
		await fc.assert(
			fc.asyncProperty(randomStoredValue, async (value) => {
				const result = await parseStoredOidcSettings(value, decryptAsIs);
				if (result.kind !== 'settings') return;
				const parsed = trustedSourceConfigSchemaFor('admin').safeParse(
					fromOidcSettings(result.settings),
				);
				if (!parsed.success) throw parsed.error;
			}),
			RUNS,
		);
	});
});

describe('the settings page fields', () => {
	it('all reach the trusted source', () => {
		// A new settings field must be mapped, or the source drops it when the login moves to it.
		const settings = OidcConfigDto.parse({
			clientId: 'c',
			clientSecret: 's',
			discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
			emailVerifiedRequired: true,
			accessTokenAudience: 'api://default',
			userClaim: 'uid',
		});
		const roundTrip = toOidcSettings(storedConfigOf(settings)) ?? {};

		expect(Object.keys(roundTrip).sort()).toEqual(Object.keys(OidcConfigDto.schema.shape).sort());
	});
});
