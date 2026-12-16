const discoveryMock = vi.fn();
const authorizationCodeGrantMock = vi.fn();

vi.mock('openid-client', async () => ({
	...(await vi.importActual<typeof import('openid-client')>('openid-client')),
	discovery: discoveryMock,
	authorizationCodeGrant: authorizationCodeGrantMock,
}));

import type { OidcConfigDto } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { type HttpTransport, OutboundHttp } from '@n8n/backend-network';
import { CacheService, OAuthDiscoveryClient } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import { DbLockService, PersonRepository, SettingsRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { OperationalError, UserError } from '@n8n/errors';
import { DataSource, type Repository } from '@n8n/typeorm';
import { sign } from 'jsonwebtoken';
import { Cipher } from 'n8n-core';
import { generateKeyPairSync } from 'node:crypto';
import type * as openidClient from 'openid-client';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { AUTH_COOKIE_NAME } from '@/constants';
import { SSO_LOGIN_FAILED_REDIRECT_PATH } from '@/modules/provisioning.ee/constants';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import {
	SsoTrustedSourceConflictError,
	TrustedSourceDbStore,
} from '@/modules/inbound-auth-core/trusted-source.store';
import {
	OIDC_CLIENT_SECRET_REDACTED_VALUE,
	OIDC_PREFERENCES_DB_KEY,
} from '@/modules/sso-oidc/constants';
import { fromOidcSettings, toOidcSettings } from '@/modules/sso-oidc/oidc-trusted-source';
import { OidcService } from '@/modules/sso-oidc/oidc.service.ee';
import { getCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';
import { createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

const ISSUER = 'https://idp.example.com/realms/n8n';
const OTHER_ISSUER = 'https://other-idp.example.com';
const ENTRA_ISSUER = 'https://login.microsoftonline.com/{tenantid}/v2.0';
const TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';
const AUTHENTICATION_METHOD_KEY = 'userManagement.authenticationMethod';

const testServer = setupTestServer({ endpointGroups: ['oidc'], modules: ['inbound-auth-core'] });

let realClient: typeof openidClient;
let oidcService: OidcService;
let store: TrustedSourceDbStore;
let rows: Repository<TrustedSourceEntity>;
let owner: User;

const settings = (overrides: Partial<OidcConfigDto> = {}): OidcConfigDto => ({
	clientId: 'sso-client',
	clientSecret: 'sso-secret',
	// Not under the issuer's path, so the test fails if the issuer is guessed from the URL. With
	// the well-known path, openid-client does not compare the issuer with the URL.
	discoveryEndpoint: 'https://idp.example.com/discovery/.well-known/openid-configuration',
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

/** Everything a save can change: the two settings rows, the sources and the running state. */
const savedState = async () => ({
	settings: (await storedSettings())?.value,
	method: (await Container.get(SettingsRepository).findByKey(AUTHENTICATION_METHOD_KEY))?.value,
	sources: await rows.find({ order: { issuer: 'ASC' } }),
	inMemory: oidcService.getRedactedConfig(),
	runningMethod: getCurrentAuthenticationMethod(),
});

const insertSource = async (
	overrides: Pick<TrustedSourceEntity, 'name' | 'issuer' | 'managedBy' | 'config'>,
) =>
	await rows.save(
		rows.create({
			type: 'oauth2',
			status: 'unchecked',
			lastError: null,
			lastCheckedAt: null,
			configVersion: 3,
			metadata: null,
			discoveryClaimToken: null,
			discoveryClaimedAt: null,
			...overrides,
		}),
	);

const discoverIssuer = (issuer: string) =>
	discoveryMock.mockResolvedValue(new realClient.Configuration({ issuer }, 'sso-client'));

beforeAll(async () => {
	realClient = await vi.importActual<typeof openidClient>('openid-client');
	await Container.get(CacheService).init();

	oidcService = Container.get(OidcService);
	store = Container.get(TrustedSourceDbStore);
	rows = Container.get(DataSource).getRepository(TrustedSourceEntity);
	await oidcService.init();
	owner = await createOwner();
});

beforeEach(async () => {
	await testDb.truncate(['TrustedSourceEntity', 'Settings']);
	await Container.get(CacheService).reset();
	discoveryMock.mockReset();
	authorizationCodeGrantMock.mockReset();
	discoverIssuer(ISSUER);
	// A save also refreshes the discovery of the source. No provider is reachable here.
	const discoveryClient = Container.get(OAuthDiscoveryClient);
	const offline = new OperationalError('No provider in this test');
	vi.spyOn(discoveryClient, 'fetchOpenIdConfiguration').mockRejectedValue(offline);
	vi.spyOn(discoveryClient, 'fetchOAuth2ServerMetadata').mockRejectedValue(offline);
	vi.spyOn(discoveryClient, 'fetchJwks').mockRejectedValue(offline);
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

	it('writes the settings row and the source with equal settings', async () => {
		await oidcService.updateConfig(
			settings({ prompt: 'consent', additionalScopes: 'groups', rpInitiatedLogoutEnabled: true }),
		);

		const row = JSON.parse((await storedSettings())?.value ?? '{}') as OidcConfigDto;
		row.clientSecret = await Container.get(Cipher).decryptV2(row.clientSecret);
		expect(toOidcSettings((await ssoSource()).config)).toEqual(row);
		expect(row).toMatchObject({ clientSecret: 'sso-secret', prompt: 'consent' });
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
		discoverIssuer(OTHER_ISSUER);

		await oidcService.updateConfig(
			settings({ discoveryEndpoint: `${OTHER_ISSUER}/.well-known/openid-configuration` }),
		);

		expect(await rows.findOneBy({ id: before.id })).toBeNull();
		expect(await ssoSource()).toMatchObject({ issuer: OTHER_ISSUER });
	});

	it('encrypts the client secret in the source row', async () => {
		await oidcService.updateConfig(settings());

		const row = await rows.findOneByOrFail({ issuer: ISSUER });
		expect(row.config).not.toContain('sso-secret');
		expect(await Container.get(Cipher).decryptV2(row.config)).toContain('sso-secret');
	});

	describe('a failed save changes nothing', () => {
		/** A first save, so the failed save has a row, a method and a source to keep. */
		beforeEach(async () => {
			await oidcService.updateConfig(settings());
		});

		const saveForOtherIssuer = async () => {
			discoverIssuer(OTHER_ISSUER);
			return await oidcService.updateConfig(
				settings({
					clientId: 'other-client',
					loginEnabled: false,
					discoveryEndpoint: `${OTHER_ISSUER}/.well-known/openid-configuration`,
				}),
			);
		};

		it('when the issuer belongs to a system source', async () => {
			await insertSource({
				name: 'Built-in',
				issuer: OTHER_ISSUER,
				managedBy: 'system',
				config: await Container.get(Cipher).encryptV2({
					version: 3,
					authentication: { type: 'oauth2' },
					surfaces: {},
				}),
			});
			const before = await savedState();

			await expect(saveForOtherIssuer()).rejects.toThrow(SsoTrustedSourceConflictError);

			expect(await savedState()).toEqual(before);
			expect(before).toMatchObject({ method: 'oidc', inMemory: { clientId: 'sso-client' } });
		});

		it('when the source for the new issuer cannot be read, and the old source keeps the login', async () => {
			await insertSource({
				name: 'Unreadable',
				issuer: OTHER_ISSUER,
				managedBy: 'admin',
				// No schema accepts this version, so the save cannot read the source.
				config: await Container.get(Cipher).encryptV2({ version: 99 }),
			});
			const before = await savedState();

			// The save deletes the old holder before it reads the new source: the rollback restores it.
			await expect(saveForOtherIssuer()).rejects.toThrow(SsoTrustedSourceConflictError);

			expect(await savedState()).toEqual(before);
			expect((await ssoSource()).issuer).toBe(ISSUER);
		});

		it('when the write lock times out', async () => {
			const before = await savedState();
			vi.spyOn(Container.get(DbLockService), 'lockInTransaction').mockRejectedValueOnce(
				new OperationalError('Timed out waiting for DbLock 1014 after 10000ms'),
			);

			await expect(saveForOtherIssuer()).rejects.toThrow(OperationalError);

			expect(await savedState()).toEqual(before);
		});

		it('when the method write fails after the source and the settings row were written', async () => {
			const before = await savedState();
			const settingsRepository = Container.get(SettingsRepository);
			const upsert = settingsRepository.upsertByKey.bind(settingsRepository);
			vi.spyOn(settingsRepository, 'upsertByKey').mockImplementation(async (key, ...rest) => {
				if (key === AUTHENTICATION_METHOD_KEY) throw new Error('connection lost');
				return await upsert(key, ...rest);
			});

			await expect(saveForOtherIssuer()).rejects.toThrow('connection lost');

			expect(await savedState()).toEqual(before);
		});

		it('when the inbound-auth-core module is not active, and it calls no provider', async () => {
			const before = await savedState();
			discoveryMock.mockClear();
			vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);

			const save = saveForOtherIssuer();
			await expect(save).rejects.toThrow(UserError);
			await expect(save).rejects.toThrow(
				'Cannot save the OIDC settings: the inbound-auth-core module must be active.',
			);

			expect(discoveryMock).not.toHaveBeenCalled();
			expect(await savedState()).toEqual(before);
		});
	});

	describe('GET /sso/oidc/config', () => {
		const sourceSettings = settings({
			clientId: 'source-client',
			clientSecret: 'source-secret',
			prompt: 'consent',
			additionalScopes: 'groups',
		});

		beforeEach(async () => {
			testServer.license.enable('feat:oidc');
			await oidcService.updateConfig(settings());
			// Only a direct source write, as the startup check does, makes the row and the source differ.
			await store.saveSsoLogin({
				name: 'SSO (OIDC)',
				issuer: ISSUER,
				protocol: 'oidc',
				config: fromOidcSettings(sourceSettings),
			});
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		const getConfig = async () =>
			await testServer.authAgentFor(owner).get('/sso/oidc/config').expect(200);

		it('returns the settings of the source with the flag on, with the secret redacted', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');

			const response = await getConfig();

			expect(response.body.data).toEqual({
				...sourceSettings,
				clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
			});
		});

		it('returns the settings row with the flag off', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'false');

			const response = await getConfig();

			expect(response.body.data).toEqual({
				...settings(),
				clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
			});
		});

		it('returns the settings row with the flag on when no source holds the login', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');
			await store.removeSsoLogin('oidc');

			const response = await getConfig();

			expect(response.body.data).toEqual({
				...settings(),
				clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
			});
		});
	});

	describe('login with the SSO trusted source flag on', () => {
		const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
		const jwk = {
			...publicKey.export({ format: 'jwk' }),
			kty: 'RSA' as const,
			kid: 'k1',
			alg: 'RS256',
			use: 'sig',
		};
		const fetchedAt = new Date().toISOString();
		const email = 'trusted-source-login@example.com';

		/** The provider issues an ID token for the nonce of the login, signed with its JWKS key. */
		const providerIssuesIdToken = () =>
			authorizationCodeGrantMock.mockImplementation(
				async (_configuration, _url, checks: { expectedNonce: string }) => {
					const claims = {
						iss: ISSUER,
						aud: 'sso-client',
						sub: 'idp-user-1',
						nonce: checks.expectedNonce,
						email,
						email_verified: true,
					};
					return {
						access_token: 'access-token',
						token_type: 'bearer',
						id_token: sign(claims, privateKey, { algorithm: 'RS256', keyid: 'k1', expiresIn: 300 }),
						claims: () => claims,
					};
				},
			);

		const providerDocument = {
			issuer: ISSUER,
			authorization_endpoint: 'https://idp.example.com/authorize',
			token_endpoint: 'https://idp.example.com/token',
			jwks_uri: 'https://idp.example.com/jwks',
		};

		/** As a discovery run that read the provider: the source is healthy and has its documents. */
		const discoverSource = async (document: typeof providerDocument = providerDocument) => {
			const source = await ssoSource();
			const token = await store.claimDiscovery(source);
			expect(token).not.toBeNull();
			await store.recordDiscovery(source, token ?? '', {
				status: 'healthy',
				lastError: null,
				metadata: {
					version: 1,
					documents: [
						{ kind: 'openid-configuration', fetchedAt, document },
						{ kind: 'jwks', fetchedAt, url: document.jwks_uri, keys: [jwk] },
					],
				},
			});
		};

		/** The fetch of the token and userinfo calls. No call is expected unless a test sets one. */
		let networkFetch: Mock;

		const setCookies = (response: { headers: Record<string, unknown> }): string[] => {
			const cookies = response.headers['set-cookie'];
			return Array.isArray(cookies)
				? cookies.filter((cookie): cookie is string => typeof cookie === 'string')
				: [];
		};

		const hasAuthCookie = (response: { headers: Record<string, unknown> }) =>
			setCookies(response).some((cookie) => cookie.startsWith(`${AUTH_COOKIE_NAME}=`));

		/** Starts a login and returns the state and nonce cookies for the callback. */
		const startLogin = async () => {
			const response = await testServer.authlessAgent.get('/sso/oidc/login').expect(302);
			expect(response.headers.location).toMatch(/^https:\/\/idp\.example\.com\/authorize\?/);
			return setCookies(response)
				.map((cookie) => cookie.split(';')[0])
				.join('; ');
		};

		const callback = async (cookies: string) =>
			await testServer.authlessAgent
				.get('/sso/oidc/callback?code=auth-code&state=any')
				.set('Cookie', cookies)
				.expect(302);

		beforeEach(async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');
			testServer.license.enable('feat:oidc');
			await oidcService.updateConfig(settings());
			await discoverSource();
			providerIssuesIdToken();
			// The login reads the stored document with the discovery of openid-client.
			discoveryMock.mockReset().mockImplementation(realClient.discovery);
			networkFetch = vi.fn().mockRejectedValue(new Error('No network call in this test'));
			vi.spyOn(Container.get(OutboundHttp), 'transport').mockReturnValue(
				mock<HttpTransport>({ asCustomFetch: () => networkFetch }),
			);
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it('logs the user in with the stored documents of the source, with no network call', async () => {
			const cookies = await startLogin();

			const response = await callback(cookies);

			expect(response.headers.location).toBe('/');
			expect(hasAuthCookie(response)).toBe(true);
			expect(await Container.get(PersonRepository).findByEmail(email)).toMatchObject({ email });
			const [configuration] = authorizationCodeGrantMock.mock.calls[0];
			expect(configuration.serverMetadata().token_endpoint).toBe('https://idp.example.com/token');
			expect(networkFetch).not.toHaveBeenCalled();
		});

		it('logs the user in right after a save, with no wait for the background task', async () => {
			// As a source that discovery has not read yet.
			await rows.update({ id: (await ssoSource()).id }, { status: 'unchecked', metadata: null });
			const discoveryClient = Container.get(OAuthDiscoveryClient);
			vi.spyOn(discoveryClient, 'fetchOpenIdConfiguration').mockResolvedValue({
				document: providerDocument,
				ttlSeconds: 3600,
			});
			vi.spyOn(discoveryClient, 'fetchJwks').mockResolvedValue({
				keys: [jwk],
				skipped: [],
				ttlSeconds: 3600,
			});
			// The live discovery of the save.
			discoveryMock.mockResolvedValueOnce(
				new realClient.Configuration({ issuer: ISSUER }, 'sso-client'),
			);

			await oidcService.updateConfig(settings());
			const response = await callback(await startLogin());

			expect(response.headers.location).toBe('/');
			expect(hasAuthCookie(response)).toBe(true);
		});

		it.each([
			{
				version: 'v2.0',
				discoveryEndpoint: 'https://login.microsoftonline.com/common/v2.0',
				issuer: ENTRA_ISSUER,
				iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
				endpoints: 'https://login.microsoftonline.com/common/oauth2/v2.0',
			},
			{
				// The issuer is on another host than the discovery endpoint.
				version: 'v1',
				discoveryEndpoint: 'https://login.microsoftonline.com/common',
				issuer: 'https://sts.windows.net/{tenantid}/',
				iss: `https://sts.windows.net/${TENANT_ID}/`,
				endpoints: 'https://login.microsoftonline.com/common/oauth2',
			},
		])(
			'logs a user of a multi-tenant Microsoft Entra ID $version endpoint in with the tenant of the tid claim',
			async ({ discoveryEndpoint, issuer, iss, endpoints }) => {
				discoveryMock.mockResolvedValueOnce(new realClient.Configuration({ issuer }, 'sso-client'));
				// As live discovery, openid-client knows Entra ID only from an issuer-style endpoint.
				await oidcService.updateConfig(settings({ discoveryEndpoint }));
				const tokenEndpoint = `${endpoints}/token`;
				await discoverSource({
					issuer,
					authorization_endpoint: `${endpoints}/authorize`,
					token_endpoint: tokenEndpoint,
					jwks_uri: 'https://login.microsoftonline.com/common/discovery/keys',
				});
				authorizationCodeGrantMock.mockImplementation(realClient.authorizationCodeGrant);
				const start = await testServer.authlessAgent.get('/sso/oidc/login').expect(302);
				const authorizeUrl = new URL(start.headers.location);
				const claims = {
					iss,
					tid: TENANT_ID,
					aud: 'sso-client',
					sub: 'entra-user-1',
					nonce: authorizeUrl.searchParams.get('nonce'),
					email,
					email_verified: true,
				};
				const idToken = sign(claims, privateKey, {
					algorithm: 'RS256',
					keyid: 'k1',
					expiresIn: 300,
				});
				networkFetch.mockResolvedValue(
					new Response(
						JSON.stringify({ access_token: 'a', token_type: 'bearer', id_token: idToken }),
						{
							headers: { 'content-type': 'application/json' },
						},
					),
				);

				const response = await testServer.authlessAgent
					.get(`/sso/oidc/callback?code=auth-code&state=${authorizeUrl.searchParams.get('state')}`)
					.set(
						'Cookie',
						setCookies(start)
							.map((cookie) => cookie.split(';')[0])
							.join('; '),
					)
					.expect(302);

				expect(response.headers.location).toBe('/');
				expect(hasAuthCookie(response)).toBe(true);
				expect(networkFetch).toHaveBeenCalledTimes(1);
				expect(networkFetch).toHaveBeenCalledWith(tokenEndpoint, expect.anything());
			},
		);

		it('logs the user in with the stored documents after a failed discovery run', async () => {
			const cookies = await startLogin();
			// A failed run keeps the documents of the last good run.
			await store.markError(await ssoSource(), 'The provider cannot be reached');

			const response = await callback(cookies);

			expect(response.headers.location).toBe('/');
			expect(hasAuthCookie(response)).toBe(true);
		});

		it('refuses the callback when the source has no stored documents, with no session', async () => {
			const cookies = await startLogin();
			// As a source that a save created and that discovery has not read yet.
			await rows.update({ id: (await ssoSource()).id }, { status: 'unchecked', metadata: null });

			const response = await callback(cookies);

			expect(response.headers.location.endsWith(SSO_LOGIN_FAILED_REDIRECT_PATH)).toBe(true);
			expect(hasAuthCookie(response)).toBe(false);
			expect(authorizationCodeGrantMock).not.toHaveBeenCalled();
			// A new login cannot start either.
			await testServer.authlessAgent.get('/sso/oidc/login').expect(403);
		});
	});
});
