const discoveryMock = vi.fn();

vi.mock('openid-client', async () => ({
	...(await vi.importActual<typeof import('openid-client')>('openid-client')),
	discovery: discoveryMock,
}));

import type { OidcConfigDto } from '@n8n/api-types';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { CacheService } from '@n8n/backend-services';
import { DbLockService, SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import type * as openidClient from 'openid-client';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import {
	OIDC_CLIENT_SECRET_REDACTED_VALUE,
	OIDC_PREFERENCES_DB_KEY,
} from '@/modules/sso-oidc/constants';
import { OidcService } from '@/modules/sso-oidc/oidc.service.ee';
import { getCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';

const ISSUER = 'https://idp.example.com/realms/n8n';

let realClient: typeof openidClient;
let oidcService: OidcService;
let store: TrustedSourceDbStore;
let rows: Repository<TrustedSourceEntity>;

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

const storedSettings = async () =>
	await Container.get(SettingsRepository).findByKey(OIDC_PREFERENCES_DB_KEY);

beforeAll(async () => {
	realClient = await vi.importActual<typeof openidClient>('openid-client');
	await testModules.loadModules(['inbound-auth-core']);
	await testDb.init();
	await Container.get(CacheService).init();

	oidcService = Container.get(OidcService);
	store = Container.get(TrustedSourceDbStore);
	rows = Container.get(DataSource).getRepository(TrustedSourceEntity);
	await oidcService.init();
});

beforeEach(async () => {
	await testDb.truncate(['TrustedSourceEntity', 'Settings']);
	await Container.get(CacheService).reset();
	discoveryMock.mockResolvedValue(new realClient.Configuration({ issuer: ISSUER }, 'sso-client'));
});

afterAll(async () => {
	await testDb.terminate();
});

const ssoSource = async () => {
	const [source, ...others] = await store.listBySurface('sso-login');
	expect(others).toEqual([]);
	return source;
};

describe('OIDC settings as a trusted source', () => {
	it('creates an admin source under the discovered issuer', async () => {
		await oidcService.updateConfig(settings());

		const source = await ssoSource();
		expect(source).toMatchObject({ name: 'SSO (OIDC)', managedBy: 'admin', issuer: ISSUER });
		expect(source.config.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
		const { authentication } = source.config;
		expect(authentication.type === 'oauth2' && authentication.client).toBeUndefined();
		expect(source.config['sso-login']).toEqual({
			oidc: {
				enabled: true,
				emailVerifiedRequired: true,
				discoveryEndpoint: settings().discoveryEndpoint,
				clientId: 'sso-client',
				clientSecret: 'sso-secret',
				prompt: 'select_account',
				acrValues: [],
				additionalScopes: '',
				rpInitiatedLogoutEnabled: false,
			},
		});
	});

	it('updates the same source on the next save and keeps the stored secret', async () => {
		await oidcService.updateConfig(settings());

		await oidcService.updateConfig(
			settings({ clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE, loginEnabled: false }),
		);

		expect(await rows.count()).toBe(1);
		const source = await ssoSource();
		expect(source.config['sso-login']?.oidc?.enabled).toBe(false);
		expect(source.config['sso-login']?.oidc?.clientSecret).toBe('sso-secret');
		expect(getCurrentAuthenticationMethod()).toBe('email');
	});

	it('adds the login to an admin source that already has the issuer', async () => {
		const admin = await store.create({
			name: 'Okta triggers',
			issuer: ISSUER,
			config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
		});

		await oidcService.updateConfig(settings());

		expect(await rows.count()).toBe(1);
		const source = await ssoSource();
		expect(source).toMatchObject({ id: admin.id, name: 'Okta triggers' });
		expect(Object.keys(source.config.surfaces).sort()).toEqual(['sso-login', 'trigger']);
	});

	it('moves the login when the provider changes', async () => {
		await oidcService.updateConfig(settings());
		const before = await ssoSource();
		discoveryMock.mockResolvedValue(
			new realClient.Configuration({ issuer: 'https://other-idp.example.com' }, 'sso-client'),
		);

		await oidcService.updateConfig(
			settings({
				discoveryEndpoint: 'https://other-idp.example.com/.well-known/openid-configuration',
			}),
		);

		expect(await rows.findOneBy({ id: before.id })).toBeNull();
		expect(await ssoSource()).toMatchObject({ issuer: 'https://other-idp.example.com' });
	});

	it('saves the settings without a source when the issuer belongs to a system source', async () => {
		await rows.save(
			rows.create({
				name: 'Built-in',
				type: 'oauth2',
				issuer: ISSUER,
				managedBy: 'system',
				status: 'unchecked',
				lastError: null,
				lastCheckedAt: null,
				configVersion: 3,
				config: await Container.get(Cipher).encryptV2({
					version: 3,
					authentication: { type: 'oauth2' },
					surfaces: {},
				}),
				metadata: null,
				discoveryClaimToken: null,
				discoveryClaimedAt: null,
			}),
		);

		await oidcService.updateConfig(settings({ clientId: 'other-client' }));

		expect(await storedSettings()).toMatchObject({
			value: expect.stringContaining('"clientId":"other-client"'),
		});
		expect(oidcService.getRedactedConfig().clientId).toBe('other-client');
		expect(await store.listBySurface('sso-login')).toEqual([]);
	});

	it('saves the settings and the method, and rolls back the move, when the new source cannot be read', async () => {
		await oidcService.updateConfig(settings());
		const holder = await ssoSource();
		const otherIssuer = 'https://other-idp.example.com';
		await rows.save(
			rows.create({
				name: 'Unreadable',
				type: 'oauth2',
				issuer: otherIssuer,
				managedBy: 'admin',
				status: 'unchecked',
				lastError: null,
				lastCheckedAt: null,
				configVersion: 3,
				// No schema accepts this version, so the save cannot read the source.
				config: await Container.get(Cipher).encryptV2({ version: 99 }),
				metadata: null,
				discoveryClaimToken: null,
				discoveryClaimedAt: null,
			}),
		);
		discoveryMock.mockResolvedValue(
			new realClient.Configuration({ issuer: otherIssuer }, 'sso-client'),
		);

		await oidcService.updateConfig(
			settings({
				loginEnabled: false,
				discoveryEndpoint: `${otherIssuer}/.well-known/openid-configuration`,
			}),
		);

		// The source write runs in its own transaction, so the old holder keeps the login.
		const kept = await rows.findOneByOrFail({ id: holder.id });
		expect(await Container.get(Cipher).decryptV2(kept.config)).toContain('"sso-login"');
		expect(await storedSettings()).toMatchObject({
			value: expect.stringContaining('"loginEnabled":false'),
		});
		const method = await Container.get(SettingsRepository).findByKey(
			'userManagement.authenticationMethod',
		);
		expect(method?.value).toBe('email');
		expect(getCurrentAuthenticationMethod()).toBe('email');
	});

	it('saves the settings without a source when the write lock times out', async () => {
		vi.spyOn(Container.get(DbLockService), 'withLockContext').mockRejectedValueOnce(
			new OperationalError('Timed out waiting for DbLock 1014 after 10000ms'),
		);

		await oidcService.updateConfig(settings({ clientId: 'other-client' }));

		expect(await storedSettings()).toMatchObject({
			value: expect.stringContaining('"clientId":"other-client"'),
		});
		expect(oidcService.getRedactedConfig().clientId).toBe('other-client');
		expect(getCurrentAuthenticationMethod()).toBe('oidc');
		expect(await store.listBySurface('sso-login')).toEqual([]);
	});

	it('encrypts the client secret in the source row', async () => {
		await oidcService.updateConfig(settings());

		const row = await rows.findOneByOrFail({ issuer: ISSUER });
		expect(row.config).not.toContain('sso-secret');
		expect(await Container.get(Cipher).decryptV2(row.config)).toContain('sso-secret');
	});
});
