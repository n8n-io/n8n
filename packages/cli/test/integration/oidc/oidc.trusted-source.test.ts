const discoveryMock = vi.fn();
const authorizationCodeGrantMock = vi.fn();

vi.mock('openid-client', async () => ({
	...(await vi.importActual<typeof import('openid-client')>('openid-client')),
	discovery: discoveryMock,
	authorizationCodeGrant: authorizationCodeGrantMock,
}));

import type { OidcConfigDto } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { CacheService, EventService } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import { DbLockService, PersonRepository, SettingsRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { OperationalError, UserError } from '@n8n/errors';
import {
	isSsoTriggerUnavailable,
	type TrustedSource,
	type TrustedSourceSurfaceSettings,
} from '@n8n/inbound-auth';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import type * as openidClient from 'openid-client';
import type { MockInstance } from 'vitest';

import { AUTH_COOKIE_NAME } from '@/constants';
import { SSO_LOGIN_FAILED_REDIRECT_PATH } from '@/modules/provisioning.ee/constants';

import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceDbDirectory } from '@/modules/inbound-auth-core/trusted-source-directory.service';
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
				// The login put no setting on triggers, which are off here.
				givenTriggerSettings: [],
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

	describe('with the SSO source on triggers', () => {
		const ssoClient = {
			kind: 'registered',
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			scopes: ['openid', 'email', 'profile'],
		};
		const clientOf = ({ config: { authentication } }: TrustedSource) =>
			authentication.type === 'oauth2' ? authentication.client : undefined;

		/** What the trusted-source picker of a trigger lists. */
		const picker = async (capability?: 'verify-jwt' | 'redirect-login') =>
			await Container.get(TrustedSourceDbDirectory).listTrustedSources({
				surface: 'trigger',
				capability,
			});

		/** Records the discovery documents of the provider, as a discovery run does. */
		const discover = async (source: TrustedSource) => {
			const token = await store.claimDiscovery(source);
			if (!token) throw new Error('The discovery of the source is claimed');
			const endpoint = (name: string) => `${ISSUER}/protocol/openid-connect/${name}`;
			const fetchedAt = new Date().toISOString();
			await store.recordDiscovery(source, token, {
				status: 'healthy',
				lastError: null,
				metadata: {
					version: 1,
					documents: [
						{
							kind: 'openid-configuration',
							fetchedAt,
							document: {
								issuer: ISSUER,
								authorization_endpoint: endpoint('auth'),
								token_endpoint: endpoint('token'),
								jwks_uri: endpoint('certs'),
							},
						},
					],
				},
			});
		};

		beforeEach(() => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE_TRIGGERS', 'true');
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it('shows no SSO source in the picker while SSO is not configured', async () => {
			expect(await picker()).toEqual([]);
		});

		it('accepts the source on the trigger surface with the SSO client, so the picker of each trigger lists it', async () => {
			await oidcService.updateConfig(settings());

			const source = await ssoSource();
			expect(source.config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
			expect(clientOf(source)).toEqual(ssoClient);

			await discover(source);
			const listed = [{ id: source.id, name: 'SSO (OIDC)' }];
			expect(await picker('verify-jwt')).toEqual(listed);
			expect(await picker('redirect-login')).toEqual(listed);
		});

		it('adds what an admin source for the issuer lacks and keeps its own trigger settings', async () => {
			const admin = await store.create({
				name: 'Okta triggers',
				issuer: ISSUER,
				config: {
					version: 3,
					authentication: { type: 'oauth2' },
					surfaces: { trigger: { audiences: ['api://n8n'] }, 'public-api': {} },
				},
			});

			await oidcService.updateConfig(settings());

			const source = await ssoSource();
			expect(source.id).toBe(admin.id);
			expect(source.config.surfaces.trigger).toEqual({ audiences: ['api://n8n'] });
			expect(source.config.surfaces['public-api']).toEqual({});
			expect(clientOf(source)).toEqual(ssoClient);
		});

		it('follows a new client of the OIDC login', async () => {
			await oidcService.updateConfig(settings());

			await oidcService.updateConfig(
				settings({ clientId: 'new-client', clientSecret: 'new-secret' }),
			);

			const source = await ssoSource();
			expect(source.config.surfaces.trigger).toEqual({ audiences: ['new-client'] });
			expect(clientOf(source)).toEqual({
				...ssoClient,
				clientId: 'new-client',
				clientSecret: 'new-secret',
			});
		});

		describe('with the audience and the user claim of the settings', () => {
			const oktaSettings = () =>
				settings({ accessTokenAudience: 'api://default', userClaim: 'uid' });
			const oktaTrigger: TrustedSourceSurfaceSettings = {
				audiences: ['api://default'],
				subjectClaim: 'uid',
				missingTokenType: 'accept-unless-id-token',
			};
			const sourceRulesOf = ({ config }: TrustedSource) => ({
				missingTokenType:
					config.authentication.type === 'oauth2'
						? config.authentication.missingTokenType
						: undefined,
				subject: config.identity.claimMapping.subject,
			});
			const createAdminSource = async (trigger: TrustedSourceSurfaceSettings) =>
				await store.create({
					name: 'Okta triggers',
					issuer: ISSUER,
					config: {
						version: 3,
						authentication: { type: 'oauth2' },
						surfaces: { trigger },
					},
				});

			it('puts them on the trigger surface only', async () => {
				await oidcService.updateConfig(oktaSettings());

				const source = await ssoSource();
				expect(source.config.surfaces.trigger).toEqual(oktaTrigger);
				expect(source.config.surfaces['sso-login']).toEqual({ audiences: ['sso-client'] });
				expect(sourceRulesOf(source)).toEqual({ missingTokenType: 'reject', subject: 'sub' });
				expect(oidcService.getRedactedConfig()).toMatchObject({
					accessTokenAudience: 'api://default',
					userClaim: 'uid',
				});
			});

			it('goes back to the client ID when the admin clears them', async () => {
				await oidcService.updateConfig(oktaSettings());

				await oidcService.updateConfig(settings({ accessTokenAudience: '', userClaim: '' }));

				expect((await ssoSource()).config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
			});

			it('keeps the user claim and the token type rule that an admin set on the source', async () => {
				await store.create({
					name: 'Entra triggers',
					issuer: ISSUER,
					config: {
						version: 3,
						authentication: { type: 'oauth2', missingTokenType: 'accept-unless-id-token' },
						identity: { claimMapping: { subject: 'oid' } },
						surfaces: { trigger: { audiences: ['api://n8n'] } },
					},
				});

				await oidcService.updateConfig(settings());

				const source = await ssoSource();
				expect(source.config.surfaces.trigger).toEqual({ audiences: ['api://n8n'] });
				expect(sourceRulesOf(source)).toEqual({
					missingTokenType: 'accept-unless-id-token',
					subject: 'oid',
				});
			});

			it('keeps a trigger surface that an admin set with the same values when the admin clears them', async () => {
				await createAdminSource(oktaTrigger);
				await oidcService.updateConfig(oktaSettings());

				await oidcService.updateConfig(settings({ accessTokenAudience: '', userClaim: '' }));

				expect((await ssoSource()).config.surfaces.trigger).toEqual(oktaTrigger);
			});

			it('keeps the admin source with that surface when the login moves to another provider', async () => {
				const admin = await createAdminSource(oktaTrigger);
				await oidcService.updateConfig(oktaSettings());
				discoverIssuer(OTHER_ISSUER);

				await oidcService.updateConfig(
					settings({ discoveryEndpoint: `${OTHER_ISSUER}/.well-known/openid-configuration` }),
				);

				const kept = await store.getById(admin.id);
				expect(kept?.config.surfaces).toEqual({ trigger: oktaTrigger });
				expect(kept?.config['sso-login']).toBeUndefined();
				expect(await ssoSource()).toMatchObject({ issuer: OTHER_ISSUER });
			});
		});

		it('keeps the source on triggers when the login is turned off, and the triggers refuse it', async () => {
			await oidcService.updateConfig(settings());

			await oidcService.updateConfig(settings({ loginEnabled: false }));

			const source = await ssoSource();
			expect(source.config.surfaces.trigger).toEqual({ audiences: ['sso-client'] });
			expect(isSsoTriggerUnavailable(source.config, 'bearer')).toBe(true);
		});

		it('takes the source off the triggers on the next save with the flag off', async () => {
			await oidcService.updateConfig(settings());
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE_TRIGGERS', 'false');

			await oidcService.updateConfig(settings({ prompt: 'login' }));

			const source = await ssoSource();
			expect(source.config.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
			expect(clientOf(source)).toBeUndefined();
			expect(await picker()).toEqual([]);
		});

		it('deletes the source with the OIDC login when it has no surface of its own', async () => {
			await oidcService.updateConfig(settings());

			await store.removeSsoLogin('oidc');

			expect(await rows.count()).toBe(0);
		});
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
		const email = 'trusted-source-login@example.com';
		const providerDocument = {
			issuer: ISSUER,
			authorization_endpoint: 'https://idp.example.com/authorize',
			token_endpoint: 'https://idp.example.com/token',
		};

		/** The provider gives an ID token for the nonce of the login. */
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
						id_token: 'id-token',
						claims: () => claims,
					};
				},
			);

		const setCookies = (response: { headers: Record<string, unknown> }): string[] => {
			const cookies = response.headers['set-cookie'];
			return Array.isArray(cookies)
				? cookies.filter((cookie): cookie is string => typeof cookie === 'string')
				: [];
		};

		const hasAuthCookie = (response: { headers: Record<string, unknown> }) =>
			setCookies(response).some((cookie) => cookie.startsWith(`${AUTH_COOKIE_NAME}=`));

		/** The cookies that a browser keeps from a response: the last value of each name. */
		const keptCookies = (response: { headers: Record<string, unknown> }) => {
			const kept = new Map<string, string>();
			for (const cookie of setCookies(response)) {
				const [pair] = cookie.split(';');
				kept.set(pair.slice(0, pair.indexOf('=')), pair);
			}
			return [...kept.values()].join('; ');
		};

		/** What the callback needs from a start: its state and nonce cookies, and its state. */
		type LoginStart = { cookies: string; state: string };

		/** The start that a redirect to the provider sends: the kept cookies and the state of the URL. */
		const startOf = (response: { headers: Record<string, unknown> }, url: string): LoginStart => ({
			cookies: keptCookies(response),
			state: new URL(url).searchParams.get('state') ?? '',
		});

		/** Starts a login and returns what the callback needs. */
		const startLogin = async () => {
			const response = await testServer.authlessAgent.get('/sso/oidc/login').expect(302);
			expect(response.headers.location).toMatch(/^https:\/\/idp\.example\.com\/authorize\?/);
			return startOf(response, response.headers.location);
		};

		/** The provider sends the user back with a code and the state of `start`. */
		const callback = async ({ cookies, state }: LoginStart, status = 302) =>
			await testServer.authlessAgent
				.get(`/sso/oidc/callback?code=auth-code&state=${encodeURIComponent(state)}`)
				.set('Cookie', cookies)
				.expect(status);

		let emit: MockInstance<EventService['emit']>;
		/** The payloads of the fallback events, in the order that the steps sent them. */
		const fallbacks = () =>
			emit.mock.calls
				.filter(([name]) => name === 'oidc-login-fallback-used')
				.map(([, payload]) => payload);

		beforeEach(async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');
			testServer.license.enable('feat:oidc');
			await oidcService.updateConfig(settings());
			providerIssuesIdToken();
			// Live discovery, as with the flag off: the provider gives its discovery document.
			discoveryMock
				.mockClear()
				.mockImplementation(
					async (_server: URL, clientId: string, clientSecret: string) =>
						new realClient.Configuration(providerDocument, clientId, clientSecret),
				);
			emit = vi.spyOn(Container.get(EventService), 'emit');
		});

		afterEach(() => {
			vi.unstubAllEnvs();
			emit.mockRestore();
		});

		it('logs the user in with the settings of the source and live discovery', async () => {
			const response = await callback(await startLogin());

			expect(response.headers.location).toBe('/');
			expect(hasAuthCookie(response)).toBe(true);
			expect(await Container.get(PersonRepository).findByEmail(email)).toMatchObject({ email });
			expect(discoveryMock).toHaveBeenCalledTimes(1);
			expect(discoveryMock).toHaveBeenCalledWith(
				new URL(settings().discoveryEndpoint),
				'sso-client',
				'sso-secret',
				undefined,
				expect.anything(),
			);
			const [configuration] = authorizationCodeGrantMock.mock.calls[0];
			expect(configuration.serverMetadata().token_endpoint).toBe('https://idp.example.com/token');
			expect(fallbacks()).toEqual([]);
		});

		it('logs the user in when discovery of the source failed and stored no documents', async () => {
			const source = await ssoSource();
			expect(source.metadata).toBeNull();
			await store.markError(source, 'The provider cannot be reached');

			const response = await callback(await startLogin());

			expect(response.headers.location).toBe('/');
			expect(hasAuthCookie(response)).toBe(true);
			expect(fallbacks()).toEqual([]);
		});

		it('logs the user in with the settings row when no source holds the login', async () => {
			await store.removeSsoLogin('oidc');

			const response = await callback(await startLogin());

			expect(response.headers.location).toBe('/');
			expect(hasAuthCookie(response)).toBe(true);
			expect(fallbacks()).toEqual([{ reason: 'no-holder', stage: 'login-start' }]);
		});

		it('starts the login again with the settings row when the code exchange fails, and logs the user in', async () => {
			authorizationCodeGrantMock.mockRejectedValueOnce(new Error('invalid_grant'));

			const restart = await callback(await startLogin());

			expect(restart.headers.location).toMatch(/^https:\/\/idp\.example\.com\/authorize\?/);
			expect(hasAuthCookie(restart)).toBe(false);

			const response = await callback(startOf(restart, restart.headers.location));

			expect(response.headers.location).toBe('/');
			expect(hasAuthCookie(response)).toBe(true);
			expect(authorizationCodeGrantMock).toHaveBeenCalledTimes(2);
			expect(fallbacks()).toEqual([{ reason: 'code-exchange-failed', stage: 'callback' }]);
		});

		it('fails a restarted login that fails again, and does not start it a third time', async () => {
			authorizationCodeGrantMock.mockRejectedValue(new Error('invalid_grant'));

			const restart = await callback(await startLogin());
			const response = await callback(startOf(restart, restart.headers.location));

			expect(response.headers.location.endsWith(SSO_LOGIN_FAILED_REDIRECT_PATH)).toBe(true);
			expect(hasAuthCookie(response)).toBe(false);
			expect(fallbacks()).toEqual([{ reason: 'code-exchange-failed', stage: 'callback' }]);
		});

		it('fails the callback, with no fallback, when its state is not the state of the start', async () => {
			const { cookies } = await startLogin();

			const response = await callback({ cookies, state: 'n8n_state:other' });

			expect(response.headers.location.endsWith(SSO_LOGIN_FAILED_REDIRECT_PATH)).toBe(true);
			expect(hasAuthCookie(response)).toBe(false);
			expect(authorizationCodeGrantMock).not.toHaveBeenCalled();
			expect(fallbacks()).toEqual([]);
		});

		it('refuses the login, with no fallback, when the source turns the login off', async () => {
			const start = await startLogin();
			// Only a direct source write makes the source and the settings row differ.
			await store.saveSsoLogin({
				name: 'SSO (OIDC)',
				issuer: ISSUER,
				protocol: 'oidc',
				config: fromOidcSettings(settings({ loginEnabled: false })),
			});

			const response = await callback(start);

			expect(response.headers.location.endsWith(SSO_LOGIN_FAILED_REDIRECT_PATH)).toBe(true);
			expect(hasAuthCookie(response)).toBe(false);
			expect(authorizationCodeGrantMock).not.toHaveBeenCalled();
			expect(fallbacks()).toEqual([]);
		});

		it('shows the admin which settings the connection test used, and why', async () => {
			await store.removeSsoLogin('oidc');
			const start = await testServer.authAgentFor(owner).post('/sso/oidc/config/test').expect(200);

			const response = await callback(startOf(start, start.body.data.url), 200);

			expect(response.text).toContain('<li><strong>Source:</strong> Saved OIDC settings</li>');
			expect(response.text).toContain(
				"<li><strong>Fallback reason:</strong> There isn't exactly one trusted source for OIDC login.</li>",
			);
			expect(fallbacks()).toEqual([{ reason: 'no-holder', stage: 'test' }]);
		});
	});
});
