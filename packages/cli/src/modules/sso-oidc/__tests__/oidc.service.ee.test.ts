import type { Mock, Mocked } from 'vitest';
import type { OidcConfigDto } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { HttpTransport, SsrfProtectionService } from '@n8n/backend-network';
import { OutboundHttp } from '@n8n/backend-network';
import { type LocalServer, startServer } from '@n8n/backend-network/testing';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig, SsrfProtectionConfig } from '@n8n/config';
import { Person, ServiceAccount } from '@n8n/db';
import type {
	AuthIdentity,
	AuthIdentityRepository,
	SettingsRepository,
	UserRepository,
	PersonRepository,
	OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';
import type { Cipher, InstanceSettings } from 'n8n-core';
import * as client from 'openid-client';

vi.mock('openid-client', async (importOriginal) => {
	const actual = await importOriginal<typeof import('openid-client')>();
	return {
		...actual,
		discovery: vi.fn(),
		authorizationCodeGrant: vi.fn(),
		fetchUserInfo: vi.fn(),
	};
});

import { BadRequestError, ForbiddenError, OperationalError, UserError } from '@n8n/errors';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSource,
} from '@n8n/inbound-auth';
import {
	SsoTrustedSourceConflictError,
	TrustedSourceDbStore,
} from '@/modules/inbound-auth-core/trusted-source.store';
import { SsoAccessDeniedError } from '@/modules/provisioning.ee/errors/sso-access-denied.error';
import { type ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { Publisher } from '@n8n/backend-services';
import type { EventService, JwtService, UrlService } from '@n8n/backend-services';
import * as ssoHelpers from '@/sso.ee/sso-helpers';
import type { UserAvatarService } from '@/user-avatar/user-avatar.service';

import { OIDC_PREFERENCES_DB_KEY } from '../constants';
import type { OidcLoginFallbackReason, OidcLoginPath } from '../oidc-login-path';
import { fromOidcSettings } from '../oidc-trusted-source';
import { OidcTrustedSourceSyncService } from '../oidc-trusted-source-sync.service';
import { OidcService } from '../oidc.service.ee';

/** The result of a callback that signed the user in. Fails the test when the login starts again. */
const signedIn = (result: Awaited<ReturnType<OidcService['loginUser']>>) => {
	if ('restart' in result) throw new Error('The callback started the login again');
	return result;
};

describe('OidcService', () => {
	let oidcService: OidcService;
	let settingsRepository: SettingsRepository;
	let globalConfig: GlobalConfig;
	let instanceSettings: InstanceSettings;
	let cipher: Cipher;
	let logger: Logger;
	let jwtService: JwtService;
	let provisioningService: ProvisioningService;
	let userRepository: UserRepository;
	let personRepository: PersonRepository;
	let authIdentityRepository: AuthIdentityRepository;
	let outboundHttp: Mocked<OutboundHttp>;
	let userAvatarService: Mocked<UserAvatarService>;
	let customFetch: Mock;
	let transactionRunner: TransactionRunner;
	let moduleRegistry: ModuleRegistry;
	let trustedSourceSync: OidcTrustedSourceSyncService;
	let store: Mocked<TrustedSourceDbStore>;
	let invalidateSourceCache: Mock<() => Promise<void>>;
	let eventService: EventService;

	const mockOidcConfig = {
		clientId: 'test-client-id',
		clientSecret: 'test-client-secret',
		discoveryEndpoint: 'https://example.com/.well-known/openid_configuration',
		scope: 'openid profile email',
		loginEnabled: true,
		loginLabel: 'Login with OIDC',
		loginButtonColor: '#1f2937',
	};
	const configurationWithUserInfo = new client.Configuration(
		{
			issuer: 'https://example.com',
			userinfo_endpoint: 'https://example.com/userinfo',
		},
		mockOidcConfig.clientId,
	);

	const mockConfigFromDB = {
		key: OIDC_PREFERENCES_DB_KEY,
		value: JSON.stringify(mockOidcConfig),
		loadOnStartup: true,
	};

	const setOidcState = (loginEnabled: boolean, isActive: boolean) => {
		vi.spyOn(ssoHelpers, 'isOidcCurrentAuthenticationMethod').mockReturnValue(isActive);
		const svc = oidcService as unknown as { oidcConfig: Record<string, unknown> };
		svc.oidcConfig = { ...svc.oidcConfig, loginEnabled };
	};

	beforeEach(async () => {
		vi.resetAllMocks();
		Container.reset();

		settingsRepository = mock<SettingsRepository>();
		globalConfig = mock<GlobalConfig>({
			sso: { oidc: { loginEnabled: false } },
		});
		instanceSettings = mock<InstanceSettings>({
			isMultiMain: true,
		});
		cipher = mock<Cipher>();
		logger = mockLogger();
		jwtService = mock<JwtService>();
		provisioningService = mock<ProvisioningService>();
		// loginUser reads the provisioning config to extract the instance role claim
		provisioningService.getConfig = vi.fn().mockResolvedValue({
			scopesInstanceRoleClaimName: 'n8n_instance_role',
			scopesProjectsRolesClaimName: 'n8n_projects',
		});
		userRepository = mock<UserRepository>();
		personRepository = mock<PersonRepository>();
		authIdentityRepository = mock<AuthIdentityRepository>();
		customFetch = vi.fn();
		outboundHttp = mock<OutboundHttp>();
		userAvatarService = mock<UserAvatarService>();
		outboundHttp.transport.mockReturnValue(
			mock<HttpTransport>({ asCustomFetch: () => customFetch }),
		);
		vi.spyOn(ssoHelpers, 'setCurrentAuthenticationMethod').mockImplementation(
			async () => await Promise.resolve(),
		);
		vi.spyOn(ssoHelpers, 'saveAuthenticationMethod').mockResolvedValue();
		vi.spyOn(ssoHelpers, 'applyAuthenticationMethod').mockReturnValue();
		transactionRunner = mock<TransactionRunner>({
			run: async (_ctx: OperationContext, fn: (ctx: OperationContext) => Promise<unknown>) =>
				await fn({}),
		} as Partial<TransactionRunner>) as TransactionRunner;
		moduleRegistry = mock<ModuleRegistry>({ isActive: vi.fn().mockReturnValue(true) });
		eventService = mock<EventService>();
		// Every settings save also writes the trusted source.
		store = mockInstance(TrustedSourceDbStore);
		invalidateSourceCache = vi.fn<() => Promise<void>>().mockResolvedValue();
		store.saveSsoLoginInTransaction.mockResolvedValue({
			id: 'source-1',
			issuer: 'https://example.com',
			changes: [],
			invalidateCache: invalidateSourceCache,
		});
		trustedSourceSync = new OidcTrustedSourceSyncService(
			logger,
			moduleRegistry,
			mock<EventService>(),
		);

		oidcService = new OidcService(
			settingsRepository,
			authIdentityRepository,
			mock<UrlService>(),
			globalConfig,
			userRepository,
			cipher,
			logger,
			jwtService,
			instanceSettings,
			provisioningService,
			outboundHttp,
			personRepository,
			transactionRunner,
			trustedSourceSync,
			moduleRegistry,
			eventService,
			userAvatarService,
		);

		await oidcService.init();
		setOidcState(true, true);
	});

	describe('init', () => {
		it('does not wait for the trusted-source sync', async () => {
			const syncOnStartup = vi
				.spyOn(trustedSourceSync, 'syncOnStartup')
				.mockReturnValue(new Promise<void>(() => {}));

			await expect(oidcService.init()).resolves.toBeUndefined();

			expect(syncOnStartup).toHaveBeenCalledTimes(1);
		});

		it.each([
			[
				'a value that is not JSON',
				'not json',
				'not_json_object',
				'The stored OIDC settings are not a JSON object',
			],
			[
				'a secret that does not decrypt',
				JSON.stringify(mockOidcConfig),
				'secret_not_decryptable',
				'The stored OIDC client secret cannot be decrypted',
			],
		])('gives the sync the reason for %s', async (_case, value, code, reason) => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue({ ...mockConfigFromDB, value });
			cipher.decryptV2 = vi.fn().mockRejectedValue(new Error('bad decrypt'));
			const syncOnStartup = vi.spyOn(trustedSourceSync, 'syncOnStartup').mockResolvedValue();

			await oidcService.init();

			await expect(syncOnStartup.mock.lastCall?.[0].readSettings()).resolves.toEqual({
				kind: 'invalid',
				code,
				reason,
			});
		});

		it('gives the sync the settings with the secret decrypted', async () => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue(mockConfigFromDB);
			cipher.decryptV2 = vi.fn().mockResolvedValue('decrypted-secret');
			const syncOnStartup = vi.spyOn(trustedSourceSync, 'syncOnStartup').mockResolvedValue();

			await oidcService.init();

			await expect(syncOnStartup.mock.lastCall?.[0].readSettings()).resolves.toEqual({
				kind: 'settings',
				settings: expect.objectContaining({
					clientId: 'test-client-id',
					clientSecret: 'decrypted-secret',
					discoveryEndpoint: mockOidcConfig.discoveryEndpoint,
				}),
			});
		});

		it.each([
			['no settings row', null],
			[
				'OIDC turned off by the env loader',
				{ ...mockConfigFromDB, value: '{"loginEnabled":false}' },
			],
		])('tells the sync that OIDC is not configured for %s', async (_case, row) => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue(row);
			const syncOnStartup = vi.spyOn(trustedSourceSync, 'syncOnStartup').mockResolvedValue();

			await oidcService.init();

			await expect(syncOnStartup.mock.lastCall?.[0].readSettings()).resolves.toEqual({
				kind: 'none',
			});
		});
	});

	describe('reload', () => {
		it('should reload OIDC configuration from database', async () => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue(mockConfigFromDB);

			// Mock the discovery endpoint response
			vi.stubGlobal(
				'fetch',
				vi.fn().mockResolvedValue({
					ok: true,
					json: async () => {
						return await Promise.resolve({
							issuer: 'https://example.com',
							authorization_endpoint: 'https://example.com/auth',
							token_endpoint: 'https://example.com/token',
							userinfo_endpoint: 'https://example.com/userinfo',
							jwks_uri: 'https://example.com/jwks',
						});
					},
				}),
			);

			await oidcService.reload();

			expect(settingsRepository.findByKey).toHaveBeenCalledWith(OIDC_PREFERENCES_DB_KEY);
			expect(logger.debug).toHaveBeenCalledWith(
				'OIDC configuration changed, starting to load it from the database',
			);
		});

		it('should handle reload when no config exists in database', async () => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue(null);

			await oidcService.reload();

			expect(logger.warn).toHaveBeenCalledWith(
				'OIDC configuration not found in database, ignoring reload message',
			);
		});

		it('should handle errors during reload', async () => {
			const error = new Error('Database error');
			settingsRepository.findByKey = vi.fn().mockRejectedValue(error);

			await oidcService.reload();

			expect(logger.error).toHaveBeenCalledWith(
				'OIDC configuration changed, failed to reload OIDC configuration',
				{ error },
			);
		});
	});

	describe('loadConfigurationFromDatabase', () => {
		it('should return undefined for empty discovery endpoint', async () => {
			const configWithEmptyEndpoint = {
				...mockOidcConfig,
				discoveryEndpoint: '',
			};

			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: JSON.stringify(configWithEmptyEndpoint),
				loadOnStartup: true,
			});

			const result = await oidcService.loadConfigurationFromDatabase();

			expect(result).toBeUndefined();
		});

		it('should handle invalid JSON in database', async () => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: 'invalid json',
				loadOnStartup: true,
			});

			const result = await oidcService.loadConfigurationFromDatabase();

			expect(result).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to load OIDC configuration from database, falling back to default configuration.',
				expect.any(Object),
			);
		});

		it('should fill out optional prompt parameter with default value', async () => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: JSON.stringify(mockOidcConfig),
				loadOnStartup: true,
			});

			const result = await oidcService.loadConfigurationFromDatabase();

			expect(result).toEqual({
				clientId: mockOidcConfig.clientId,
				clientSecret: mockOidcConfig.clientSecret,
				loginEnabled: mockOidcConfig.loginEnabled,
				prompt: 'select_account',
				discoveryEndpoint: expect.any(URL),
				authenticationContextClassReference: expect.any(Array),
				additionalScopes: '',
				rpInitiatedLogoutEnabled: false,
			});
		});

		it('should fill out optional authenticationContextClassReference parameter with default value', async () => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: JSON.stringify(mockOidcConfig),
				loadOnStartup: true,
			});

			const result = await oidcService.loadConfigurationFromDatabase();

			expect(result).toEqual({
				clientId: mockOidcConfig.clientId,
				clientSecret: mockOidcConfig.clientSecret,
				loginEnabled: mockOidcConfig.loginEnabled,
				prompt: 'select_account',
				discoveryEndpoint: expect.any(URL),
				authenticationContextClassReference: [],
				additionalScopes: '',
				rpInitiatedLogoutEnabled: false,
			});
		});

		it('should decrypt client secret when requested', async () => {
			const encryptedSecret = 'encrypted-secret';
			const decryptedSecret = 'decrypted-secret';

			cipher.decryptV2 = vi.fn().mockResolvedValue(decryptedSecret);

			const configWithEncryptedSecret = {
				...mockOidcConfig,
				clientSecret: encryptedSecret,
			};

			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: JSON.stringify(configWithEncryptedSecret),
				loadOnStartup: true,
			});

			vi.stubGlobal(
				'fetch',
				vi.fn().mockResolvedValue({
					ok: true,
					json: async () => {
						return await Promise.resolve({
							issuer: 'https://example.com',
							authorization_endpoint: 'https://example.com/auth',
							token_endpoint: 'https://example.com/token',
							userinfo_endpoint: 'https://example.com/userinfo',
							jwks_uri: 'https://example.com/jwks',
						});
					},
				}),
			);

			const result = await oidcService.loadConfigurationFromDatabase(true);

			expect(cipher.decryptV2).toHaveBeenCalledWith(encryptedSecret);
			expect(result?.clientSecret).toBe(decryptedSecret);
		});

		it('should not issue warnings for default config with empty discoveryEndpoint', async () => {
			const defaultConfig = {
				...mockOidcConfig,
				discoveryEndpoint: '',
			};

			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: JSON.stringify(defaultConfig),
				loadOnStartup: true,
			});

			const result = await oidcService.loadConfigurationFromDatabase();

			expect(result).toBeUndefined();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('should issue warnings when Zod validation fails', async () => {
			const invalidConfig = {
				...mockOidcConfig,
				discoveryEndpoint: 'not-a-valid-url',
			};

			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: JSON.stringify(invalidConfig),
				loadOnStartup: true,
			});

			const result = await oidcService.loadConfigurationFromDatabase();

			expect(result).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to load OIDC configuration from database, falling back to default configuration.',
				expect.any(Object),
			);
		});

		it('should not issue warnings for valid complete configuration', async () => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				key: OIDC_PREFERENCES_DB_KEY,
				value: JSON.stringify(mockOidcConfig),
				loadOnStartup: true,
			});

			const result = await oidcService.loadConfigurationFromDatabase();

			expect(result).toEqual({
				clientId: mockOidcConfig.clientId,
				clientSecret: mockOidcConfig.clientSecret,
				loginEnabled: mockOidcConfig.loginEnabled,
				prompt: 'select_account',
				discoveryEndpoint: expect.any(URL),
				authenticationContextClassReference: expect.any(Array),
				additionalScopes: '',
				rpInitiatedLogoutEnabled: false,
			});
			expect(logger.warn).not.toHaveBeenCalled();
		});
	});

	describe('broadcastReloadOIDCConfigurationCommand', () => {
		const mockPublisher = { publishCommand: vi.fn() };
		beforeEach(() => {
			mockInstance(Publisher, mockPublisher);
		});

		it('should publish reload command in multi-main setup', async () => {
			(instanceSettings as any).isMultiMain = true;
			// Trigger broadcast by updating config
			settingsRepository.save = vi.fn().mockResolvedValue(mockConfigFromDB);
			settingsRepository.findByKey = vi.fn().mockResolvedValue(mockConfigFromDB);
			vi.mocked(client.discovery).mockResolvedValue(configurationWithUserInfo);

			await oidcService.updateConfig(mockOidcConfig as any as OidcConfigDto);

			// In multi-main setup, should attempt to publish
			expect(mockPublisher.publishCommand).toHaveBeenCalledWith({
				command: 'reload-oidc-config',
			});
		});

		it('should persist emailVerifiedRequired through updateConfig', async () => {
			settingsRepository.save = vi.fn().mockResolvedValue(mockConfigFromDB);
			settingsRepository.findByKey = vi.fn().mockResolvedValue(mockConfigFromDB);
			vi.mocked(client.discovery).mockResolvedValue(configurationWithUserInfo);

			await oidcService.updateConfig({
				...mockOidcConfig,
				emailVerifiedRequired: true,
			} as any as OidcConfigDto);

			expect(settingsRepository.upsertByKey).toHaveBeenCalledWith(
				OIDC_PREFERENCES_DB_KEY,
				expect.stringContaining('"emailVerifiedRequired":true'),
				true,
				expect.anything(),
			);
		});

		it('should not publish in single main setup', async () => {
			(instanceSettings as any).isMultiMain = false;

			settingsRepository.update = vi.fn().mockResolvedValue(mockConfigFromDB);
			settingsRepository.findByKey = vi.fn().mockResolvedValue(mockConfigFromDB);
			vi.mocked(client.discovery).mockResolvedValue(configurationWithUserInfo);

			await oidcService.updateConfig(mockOidcConfig as any as OidcConfigDto);

			// Should not attempt to import Publisher in single main setup
			expect(mockPublisher.publishCommand).not.toHaveBeenCalled();
		});
	});

	describe('sso-login-disabled', () => {
		beforeEach(() => {
			mockInstance(Publisher, { publishCommand: vi.fn() });
			settingsRepository.save = vi.fn().mockResolvedValue(mockConfigFromDB);
			vi.mocked(client.discovery).mockResolvedValue(configurationWithUserInfo);
			vi.spyOn(ssoHelpers, 'emitSsoLoginDisabled').mockResolvedValue();
		});

		const updateLoginEnabled = async (loginEnabled: boolean) =>
			await oidcService.updateConfig({ ...mockOidcConfig, loginEnabled } as any as OidcConfigDto);

		it('is emitted when OIDC login turns off', async () => {
			vi.spyOn(ssoHelpers, 'getCurrentAuthenticationMethod').mockReturnValue('oidc');

			await updateLoginEnabled(false);

			expect(ssoHelpers.saveAuthenticationMethod).toHaveBeenCalledWith('email', expect.anything());
			expect(ssoHelpers.applyAuthenticationMethod).toHaveBeenCalledWith('email');
			expect(ssoHelpers.emitSsoLoginDisabled).toHaveBeenCalledExactlyOnceWith('oidc');
		});

		it.each(['email', 'saml', 'ldap'] as const)(
			'is not emitted when OIDC is off and the method is %s',
			async (method) => {
				vi.spyOn(ssoHelpers, 'getCurrentAuthenticationMethod').mockReturnValue(method);

				await updateLoginEnabled(false);

				expect(ssoHelpers.emitSsoLoginDisabled).not.toHaveBeenCalled();
			},
		);

		it('is not emitted when OIDC login turns on', async () => {
			vi.spyOn(ssoHelpers, 'getCurrentAuthenticationMethod').mockReturnValue('email');

			await updateLoginEnabled(true);

			expect(ssoHelpers.saveAuthenticationMethod).toHaveBeenCalledWith('oidc', expect.anything());
			expect(ssoHelpers.applyAuthenticationMethod).toHaveBeenCalledWith('oidc');
			expect(ssoHelpers.emitSsoLoginDisabled).not.toHaveBeenCalled();
		});
	});

	describe('trusted source write', () => {
		let publishCommand: Mock;
		const oidcSettings = (overrides: Partial<OidcConfigDto> = {}): OidcConfigDto => ({
			clientId: mockOidcConfig.clientId,
			clientSecret: mockOidcConfig.clientSecret,
			discoveryEndpoint: mockOidcConfig.discoveryEndpoint,
			loginEnabled: true,
			prompt: 'select_account',
			authenticationContextClassReference: [],
			additionalScopes: '',
			rpInitiatedLogoutEnabled: false,
			...overrides,
		});

		beforeEach(() => {
			publishCommand = vi.fn();
			mockInstance(Publisher, { publishCommand });
			vi.mocked(client.discovery).mockResolvedValue(configurationWithUserInfo);
			vi.spyOn(ssoHelpers, 'emitSsoLoginDisabled').mockResolvedValue();
		});

		it('writes the source with the discovered issuer', async () => {
			await oidcService.updateConfig(oidcSettings());

			expect(store.saveSsoLoginInTransaction).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'SSO (OIDC)',
					issuer: 'https://example.com',
					protocol: 'oidc',
					config: expect.objectContaining({
						surfaces: { 'sso-login': { audiences: [mockOidcConfig.clientId] } },
						'sso-login': expect.objectContaining({
							oidc: expect.objectContaining({
								enabled: true,
								clientId: mockOidcConfig.clientId,
								clientSecret: mockOidcConfig.clientSecret,
							}),
						}),
					}),
				}),
				expect.anything(),
			);
		});

		it('writes the source first in the transaction of the settings and the method, and clears the cache before the switch', async () => {
			// Only a transaction callback receives this context, so a write that has it ran inside it.
			const saveCtx = { trx: {} } as OperationContext;
			const steps: string[] = [];
			const inMemoryClientId = () => oidcService.getRedactedConfig().clientId;
			vi.spyOn(transactionRunner, 'run').mockImplementationOnce(
				async (_ctx: OperationContext, fn: (ctx: OperationContext) => Promise<unknown>) => {
					const result = await fn(saveCtx);
					steps.push('committed');
					return result;
				},
			);
			store.saveSsoLoginInTransaction.mockImplementation(async (_input, ctx) => {
				steps.push(ctx === saveCtx ? 'source written in it' : 'source written outside');
				return {
					id: 'source-1',
					issuer: 'https://example.com',
					changes: [],
					invalidateCache: invalidateSourceCache,
				};
			});
			vi.mocked(settingsRepository.upsertByKey).mockImplementation(async (_k, _v, _l, ctx) => {
				steps.push(ctx === saveCtx ? 'settings written in it' : 'settings written outside');
			});
			vi.mocked(ssoHelpers.saveAuthenticationMethod).mockImplementation(async (_method, ctx) => {
				steps.push(ctx === saveCtx ? 'method written in it' : 'method written outside');
			});
			invalidateSourceCache.mockImplementation(async () => {
				steps.push(`cache cleared, in memory: ${inMemoryClientId()}`);
			});
			vi.spyOn(trustedSourceSync, 'reportSaved').mockImplementation(() => {
				steps.push('changes reported');
			});
			publishCommand.mockImplementation(async () => {
				steps.push(`broadcast, in memory: ${inMemoryClientId()}`);
			});

			await oidcService.updateConfig(oidcSettings({ clientId: 'new-client' }));

			expect(steps).toEqual([
				'source written in it',
				'settings written in it',
				'method written in it',
				'committed',
				'cache cleared, in memory: ',
				'changes reported',
				'broadcast, in memory: new-client',
			]);
		});

		it('fails before the discovery and writes nothing when the inbound-auth-core module is not active', async () => {
			vi.mocked(moduleRegistry.isActive).mockReturnValue(false);

			const save = oidcService.updateConfig(oidcSettings({ clientId: 'new-client' }));

			await expect(save).rejects.toThrow(UserError);
			await expect(save).rejects.toThrow(
				'Cannot save the OIDC settings: the inbound-auth-core module must be active.',
			);
			expect(client.discovery).not.toHaveBeenCalled();
			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
			expect(ssoHelpers.saveAuthenticationMethod).not.toHaveBeenCalled();
			expect(store.saveSsoLoginInTransaction).not.toHaveBeenCalled();
			expect(oidcService.getRedactedConfig().clientId).toBe('');
		});

		it('fails and writes nothing when the discovery fails', async () => {
			vi.mocked(client.discovery).mockRejectedValue(new Error('connect ECONNREFUSED'));

			await expect(oidcService.updateConfig(oidcSettings())).rejects.toThrow(
				'Failed to discover OIDC metadata, based on the provided configuration',
			);
			expect(store.saveSsoLoginInTransaction).not.toHaveBeenCalled();
			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
		});

		it.each([
			[
				'a conflict',
				new SsoTrustedSourceConflictError('the issuer belongs to a built-in n8n trusted source'),
			],
			['a write lock timeout', new OperationalError('Timed out waiting for DbLock 1014')],
		])('fails the save and keeps the running state on %s in the source write', async (_, error) => {
			vi.spyOn(ssoHelpers, 'getCurrentAuthenticationMethod').mockReturnValue('oidc');
			const reportSaved = vi.spyOn(trustedSourceSync, 'reportSaved');
			store.saveSsoLoginInTransaction.mockRejectedValue(error);

			await expect(
				oidcService.updateConfig(oidcSettings({ clientId: 'new-client', loginEnabled: false })),
			).rejects.toBe(error);

			expect(oidcService.getRedactedConfig()).toMatchObject({ clientId: '', loginEnabled: true });
			expect(ssoHelpers.applyAuthenticationMethod).not.toHaveBeenCalled();
			expect(ssoHelpers.emitSsoLoginDisabled).not.toHaveBeenCalled();
			expect(invalidateSourceCache).not.toHaveBeenCalled();
			expect(reportSaved).not.toHaveBeenCalled();
			expect(publishCommand).not.toHaveBeenCalled();
		});
	});

	describe('loadSavedConfig', () => {
		const ROW_SETTINGS = {
			clientId: 'row-client',
			clientSecret: 'encrypted-row-secret',
			discoveryEndpoint: 'https://row.example.com/.well-known/openid-configuration',
			loginEnabled: false,
		};
		const sourceSettings: OidcConfigDto = {
			clientId: 'source-client',
			clientSecret: 'source-secret',
			discoveryEndpoint: 'https://source.example.com/.well-known/openid-configuration',
			loginEnabled: true,
			prompt: 'consent',
			authenticationContextClassReference: ['mfa'],
			additionalScopes: 'groups',
			emailVerifiedRequired: true,
			rpInitiatedLogoutEnabled: true,
		};
		const holder: TrustedSource = {
			id: 'source-1',
			name: 'SSO (OIDC)',
			type: 'oauth2',
			issuer: 'https://source.example.com',
			managedBy: 'admin',
			status: 'healthy',
			lastError: null,
			lastCheckedAt: null,
			firstAuthenticatedAt: null,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
			config: migrateToLatest(
				trustedSourceConfigSchemaFor('admin').parse(fromOidcSettings(sourceSettings)),
				{ managedBy: 'admin' },
			),
			metadata: null,
		};

		beforeEach(() => {
			settingsRepository.findByKey = vi.fn().mockResolvedValue({
				...mockConfigFromDB,
				value: JSON.stringify(ROW_SETTINGS),
			});
			store.findSsoLoginHolder.mockResolvedValue(holder);
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		const rowConfig = {
			clientId: 'row-client',
			clientSecret: 'encrypted-row-secret',
			discoveryEndpoint: new URL('https://row.example.com/.well-known/openid-configuration'),
			loginEnabled: false,
			prompt: 'select_account',
			authenticationContextClassReference: [],
			additionalScopes: '',
			rpInitiatedLogoutEnabled: false,
		};

		it('reads the source that holds the OIDC login when the flag is on', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');

			await expect(oidcService.loadSavedConfig()).resolves.toEqual({
				clientId: 'source-client',
				clientSecret: 'source-secret',
				discoveryEndpoint: new URL('https://source.example.com/.well-known/openid-configuration'),
				loginEnabled: true,
				prompt: 'consent',
				authenticationContextClassReference: ['mfa'],
				additionalScopes: 'groups',
				emailVerifiedRequired: true,
				rpInitiatedLogoutEnabled: true,
			});
		});

		it('reads the settings row when the flag is off', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'false');

			await expect(oidcService.loadSavedConfig()).resolves.toEqual(rowConfig);
		});

		it('reads the settings row when the flag is on and no source holds the OIDC login', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');
			store.findSsoLoginHolder.mockResolvedValue(undefined);

			await expect(oidcService.loadSavedConfig()).resolves.toEqual(rowConfig);
		});

		it('reads the settings row when the flag is on and the inbound-auth-core module is not active', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');
			vi.mocked(moduleRegistry.isActive).mockReturnValue(false);

			await expect(oidcService.loadSavedConfig()).resolves.toEqual(rowConfig);
		});
	});

	describe('state redirect target', () => {
		beforeEach(() => {
			vi.mocked(jwtService.sign).mockImplementation((_purpose, payload) => JSON.stringify(payload));
			vi.mocked(jwtService.verify).mockImplementation((_purpose, token) => JSON.parse(token));
		});

		it('round-trips the in-app destination through the signed state', () => {
			const { signed } = oidcService.generateState(false, '/workflow/abc?tab=1');

			expect(oidcService.verifyState(signed)).toEqual({
				state: expect.stringMatching(/^n8n_state:/),
				redirectUrl: '/workflow/abc?tab=1',
			});
		});

		it('omits the destination for the home page', () => {
			const { signed } = oidcService.generateState(false, '/');

			expect(oidcService.verifyState(signed)).not.toHaveProperty('redirectUrl');
		});

		it('ignores a destination that is not a string', () => {
			const signed = JSON.stringify({
				state: 'n8n_state:5d3a3f6e-1d2b-4c8a-9e1f-0a1b2c3d4e5f',
				redirectUrl: 42,
			});

			expect(oidcService.verifyState(signed)).not.toHaveProperty('redirectUrl');
		});
	});

	describe('loginUser', () => {
		it('throws an error if authorizationCodeGrant throws an error', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			vi.spyOn(client, 'authorizationCodeGrant').mockRejectedValue(
				new Error('Authorization code grant failed'),
			);

			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const promise = oidcService.loginUser(callbackUrl, storedState, storedNonce);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid authorization code');
		});

		it('logs token-exchange errors with structured oauth fields', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);

			const tokenError = Object.assign(
				new Error('expected expires_in to be a non-negative number'),
				{
					error: 'invalid_token_response',
					error_description: 'expires_in was zero',
					code: 'OAUTH_INVALID_RESPONSE_BODY',
				},
			);
			vi.mocked(client.authorizationCodeGrant).mockRejectedValue(tokenError);

			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			await expect(oidcService.loginUser(callbackUrl, storedState, storedNonce)).rejects.toThrow(
				'Invalid authorization code',
			);

			expect(logger.error).toHaveBeenCalledWith(
				'Failed to exchange authorization code for tokens',
				expect.objectContaining({
					oauthError: 'invalid_token_response',
					oauthErrorDescription: 'expires_in was zero',
					code: 'OAUTH_INVALID_RESPONSE_BODY',
					message: 'expected expires_in to be a non-negative number',
				}),
			);
		});

		it('throws an error if claims() throws an error', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					throw new Error('Claims extraction failed');
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const promise = oidcService.loginUser(callbackUrl, storedState, storedNonce);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid token');
		});

		it('should throw an error if there are no claims', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return undefined;
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const promise = oidcService.loginUser(callbackUrl, storedState, storedNonce);
			await expect(promise).rejects.toThrow(ForbiddenError);
			await expect(promise).rejects.toThrow('No claims found in the OIDC token');
		});

		it('throws an error if fetchUserInfo throws an error', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.mocked(client.fetchUserInfo).mockRejectedValue(new Error('Fetch user info failed'));
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const promise = oidcService.loginUser(callbackUrl, storedState, storedNonce);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid token');
		});

		it('throws an error if there is no email', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.mocked(client.fetchUserInfo).mockResolvedValue({ email_verified: true } as any);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const promise = oidcService.loginUser(callbackUrl, storedState, storedNonce);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('An email is required');
		});

		it('throws an error if the email is invalid', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.spyOn(client, 'fetchUserInfo').mockResolvedValue({
				email_verified: true,
				email: 'invalid-email',
			} as any);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const promise = oidcService.loginUser(callbackUrl, storedState, storedNonce);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Invalid email format');
		});

		it('should return the user if the auth identity already exists', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			// @ts-expect-error - applySsoProvisioning is private and only accessible within class 'OidcService'
			oidcService.applySsoProvisioning = vi.fn().mockResolvedValue(undefined);
			authIdentityRepository.findOne = vi.fn().mockResolvedValue({
				user: Object.assign(new Person(), { email: 'john.doe@test.com' }),
			} as any);

			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.spyOn(client, 'fetchUserInfo').mockResolvedValue({
				email_verified: true,
				email: 'john.doe@test.com',
			} as any);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const { user } = signedIn(await oidcService.loginUser(callbackUrl, storedState, storedNonce));
			expect(user).toBeDefined();
			expect(user.email).toEqual('john.doe@test.com');
			// @ts-expect-error - applySsoProvisioning is private and only accessible within class 'OidcService'
			expect(oidcService.applySsoProvisioning).toHaveBeenCalledWith(
				user,
				{ sub: 'valid-subject' },
				{
					email_verified: true,
					email: 'john.doe@test.com',
				},
			);
		});

		it('should return a user if the user exists but the auth identity does not', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			// @ts-expect-error - applySsoProvisioning is private and only accessible within class 'OidcService'
			oidcService.applySsoProvisioning = vi.fn().mockResolvedValue(undefined);
			personRepository.findByEmailWithAuthIdentities = vi
				.fn()
				.mockResolvedValue({ email: 'john.doe@test.com' } as any);

			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.spyOn(client, 'fetchUserInfo').mockResolvedValue({
				email_verified: true,
				email: 'john.doe@test.com',
			} as any);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const { user } = signedIn(await oidcService.loginUser(callbackUrl, storedState, storedNonce));
			expect(user).toBeDefined();
			expect(user.email).toEqual('john.doe@test.com');
			// @ts-expect-error - applySsoProvisioning is private and only accessible within class 'OidcService'
			expect(oidcService.applySsoProvisioning).toHaveBeenCalledWith(
				user,
				{ sub: 'valid-subject' },
				{
					email_verified: true,
					email: 'john.doe@test.com',
				},
			);
		});

		it('should create a new user if the user does not exist', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			// @ts-expect-error - applySsoProvisioning is private and only accessible within class 'OidcService'
			oidcService.applySsoProvisioning = vi.fn().mockResolvedValue(undefined);
			userRepository.manager.transaction = vi
				.fn()
				.mockResolvedValue({ email: 'john.doe@test.com' } as any);

			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.spyOn(client, 'fetchUserInfo').mockResolvedValue({
				email_verified: true,
				email: 'john.doe@test.com',
			} as any);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			const { user } = signedIn(await oidcService.loginUser(callbackUrl, storedState, storedNonce));
			expect(user).toBeDefined();
			expect(user.email).toEqual('john.doe@test.com');
		});

		it('should deny the login without creating an account when role mapping blocks access', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			provisioningService.assertSsoLoginAllowed = vi
				.fn()
				.mockRejectedValue(new ForbiddenError('Access denied by SSO role mapping configuration'));
			authIdentityRepository.findOne = vi.fn().mockResolvedValue(null);
			personRepository.findByEmailWithAuthIdentities = vi.fn().mockResolvedValue(null);
			userRepository.manager.transaction = vi.fn();

			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject', n8n_instance_role: 'global:unknown' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.spyOn(client, 'fetchUserInfo').mockResolvedValue({
				email_verified: true,
				email: 'john.doe@test.com',
			} as any);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			await expect(oidcService.loginUser(callbackUrl, storedState, storedNonce)).rejects.toThrow(
				ForbiddenError,
			);

			expect(provisioningService.assertSsoLoginAllowed).toHaveBeenCalledWith(
				expect.objectContaining({ $provider: 'oidc' }),
				'global:unknown',
			);
			// No account creation, no provisioning
			expect(userRepository.manager.transaction).not.toHaveBeenCalled();
			expect(provisioningService.provisionInstanceRoleForUser).not.toHaveBeenCalled();
		});

		it('should deny an existing user without touching their account when role mapping blocks access', async () => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			provisioningService.assertSsoLoginAllowed = vi
				.fn()
				.mockRejectedValue(new ForbiddenError('Access denied by SSO role mapping configuration'));
			authIdentityRepository.findOne = vi.fn().mockResolvedValue({
				user: Object.assign(new Person(), { email: 'john.doe@test.com' }),
			} as any);

			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => {
					return { sub: 'valid-subject' };
				},
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.spyOn(client, 'fetchUserInfo').mockResolvedValue({
				email_verified: true,
				email: 'john.doe@test.com',
			} as any);
			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;

			await expect(oidcService.loginUser(callbackUrl, storedState, storedNonce)).rejects.toThrow(
				ForbiddenError,
			);

			// The account is left untouched — no role changes, no deactivation
			expect(provisioningService.provisionInstanceRoleForUser).not.toHaveBeenCalled();
			expect(provisioningService.provisionExpressionMappedRolesForUser).not.toHaveBeenCalled();
			expect(userRepository.save).not.toHaveBeenCalled();
		});
	});

	describe('callbacks without a UserInfo endpoint', () => {
		const claims = {
			sub: 'user-123',
			email: 'user@example.com',
			email_verified: true,
			given_name: 'Alex',
			family_name: 'Smith',
		};
		const metadata = {
			issuer: 'https://example.com',
			authorization_endpoint: 'https://example.com/auth',
			token_endpoint: 'https://example.com/token',
			jwks_uri: 'https://example.com/jwks',
		};
		const callbackUrl = new URL('https://example.com/callback');

		beforeEach(async () => {
			const actualClient = await vi.importActual<typeof import('openid-client')>('openid-client');
			vi.mocked(client.discovery).mockResolvedValue(
				new client.Configuration(metadata, mockOidcConfig.clientId),
			);
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				id_token: 'valid-id-token',
				claims: () => claims,
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.mocked(client.fetchUserInfo).mockImplementation(actualClient.fetchUserInfo);
			oidcService.verifyState = vi.fn().mockReturnValue({ state: 'valid-state' });
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
		});

		it('uses UserInfo in the test callback when the endpoint is available', async () => {
			const userInfo = { sub: claims.sub, email: 'profile@example.com' };
			vi.mocked(client.discovery).mockResolvedValue(
				new client.Configuration(
					{ ...metadata, userinfo_endpoint: 'https://example.com/userinfo' },
					mockOidcConfig.clientId,
				),
			);
			vi.mocked(client.fetchUserInfo).mockResolvedValue(userInfo);

			const result = await oidcService.processTestCallback(callbackUrl, 'state', 'nonce');

			expect(result).toEqual({ claims, userInfo });
			expect(client.fetchUserInfo).toHaveBeenCalledWith(
				expect.any(client.Configuration),
				'valid-access-token',
				claims.sub,
			);
		});

		// UserInfo is optional when the ID token contains the profile claims.
		it('logs in with ID token profile claims when the endpoint is absent', async () => {
			const user = Object.assign(new Person(), { id: 'user-id', email: claims.email });
			vi.mocked(authIdentityRepository.findOne).mockResolvedValue(mock<AuthIdentity>({ user }));

			const result = await oidcService.loginUser(callbackUrl, 'state', 'nonce');

			expect(result).toEqual({
				user,
				idToken: 'valid-id-token',
				loginPath: { path: 'settings-row' },
			});
			expect(client.fetchUserInfo).not.toHaveBeenCalled();
		});

		it('rejects a service account linked to the OIDC identity', async () => {
			const serviceAccount = Object.assign(new ServiceAccount(), { id: 'sa-1' });
			vi.mocked(authIdentityRepository.findOne).mockResolvedValue(
				mock<AuthIdentity>({ user: serviceAccount }),
			);

			await expect(oidcService.loginUser(callbackUrl, 'state', 'nonce')).rejects.toThrow(
				ForbiddenError,
			);
		});

		it('returns ID token profile claims in the test callback when the endpoint is absent', async () => {
			const result = await oidcService.processTestCallback(callbackUrl, 'state', 'nonce');

			expect(result).toEqual({ claims, userInfo: claims });
			expect(client.fetchUserInfo).not.toHaveBeenCalled();
		});
	});

	describe('login flow requires OIDC to be the active, enabled method', () => {
		const login = async () =>
			await oidcService.loginUser(
				new URL('https://example.com/callback'),
				oidcService.generateState().signed,
				oidcService.generateNonce().signed,
			);

		it('generateLoginUrl is rejected when login is disabled', async () => {
			setOidcState(false, true);
			await expect(oidcService.generateLoginUrl()).rejects.toThrow(ForbiddenError);
		});

		it('generateLoginUrl is rejected when another method is active', async () => {
			setOidcState(true, false);
			await expect(oidcService.generateLoginUrl()).rejects.toThrow(ForbiddenError);
		});

		it('loginUser is rejected and issues no session when login is disabled', async () => {
			setOidcState(false, true);
			await expect(login()).rejects.toThrow(ForbiddenError);
			expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
			expect(authIdentityRepository.findOne).not.toHaveBeenCalled();
		});

		it('loginUser is rejected when another method is active', async () => {
			setOidcState(true, false);
			await expect(login()).rejects.toThrow(ForbiddenError);
			expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
		});
	});

	describe('applySsoProvisioning', () => {
		const claims = { sub: 'user-123', n8n_instance_role: 'global:member' };
		const userInfo = { email: 'test@example.com', email_verified: true };
		const user = Object.assign(new Person(), { id: 'user-id' });

		beforeEach(() => {
			oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
			oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
			// @ts-expect-error - getOidcConfiguration is private
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => claims,
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			vi.mocked(client.fetchUserInfo).mockResolvedValue(userInfo as any);
		});

		it('calls provisionExpressionMappedRolesForUser when expression mapping is enabled', async () => {
			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(true);
			provisioningService.provisionExpressionMappedRolesForUser = vi
				.fn()
				.mockResolvedValue(undefined);
			authIdentityRepository.findOne = vi.fn().mockResolvedValue({ user });

			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;
			await oidcService.loginUser(callbackUrl, storedState, storedNonce);

			expect(provisioningService.provisionExpressionMappedRolesForUser).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ $provider: 'oidc' }),
			);
			expect(provisioningService.provisionInstanceRoleForUser).not.toHaveBeenCalled();
			expect(provisioningService.provisionProjectRolesForUser).not.toHaveBeenCalled();
		});

		it('falls through to direct-claim provisioning when expression mapping is disabled', async () => {
			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(false);
			provisioningService.getConfig = vi.fn().mockResolvedValue({
				scopesInstanceRoleClaimName: 'n8n_instance_role',
				scopesProjectsRolesClaimName: 'n8n_projects',
			});
			provisioningService.provisionInstanceRoleForUser = vi.fn().mockResolvedValue(undefined);
			authIdentityRepository.findOne = vi.fn().mockResolvedValue({ user });

			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;
			await oidcService.loginUser(callbackUrl, storedState, storedNonce);

			expect(provisioningService.provisionInstanceRoleForUser).toHaveBeenCalledWith(
				user,
				'global:member',
			);
			expect(provisioningService.provisionExpressionMappedRolesForUser).not.toHaveBeenCalled();
		});

		it('passes a single-string project role claim to provisionProjectRolesForUser', async () => {
			const claimsWithSingleProjectRole = {
				...claims,
				n8n_projects: 'project-1:editor',
			};
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
				access_token: 'valid-access-token',
				token_type: 'bearer',
				claims: () => claimsWithSingleProjectRole,
			} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(false);
			provisioningService.getConfig = vi.fn().mockResolvedValue({
				scopesInstanceRoleClaimName: 'n8n_instance_role',
				scopesProjectsRolesClaimName: 'n8n_projects',
			});
			provisioningService.provisionInstanceRoleForUser = vi.fn().mockResolvedValue(undefined);
			provisioningService.provisionProjectRolesForUser = vi.fn().mockResolvedValue(undefined);
			authIdentityRepository.findOne = vi.fn().mockResolvedValue({ user });

			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;
			await oidcService.loginUser(callbackUrl, storedState, storedNonce);

			expect(provisioningService.provisionProjectRolesForUser).toHaveBeenCalledWith(
				user.id,
				'project-1:editor',
			);
		});

		it('provisions project roles when the project role claim is missing', async () => {
			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(false);
			provisioningService.getConfig = vi.fn().mockResolvedValue({
				scopesInstanceRoleClaimName: 'n8n_instance_role',
				scopesProjectsRolesClaimName: 'n8n_projects',
			});
			provisioningService.provisionInstanceRoleForUser = vi.fn().mockResolvedValue(undefined);
			provisioningService.provisionProjectRolesForUser = vi.fn().mockResolvedValue(undefined);
			authIdentityRepository.findOne = vi.fn().mockResolvedValue({ user });

			const callbackUrl = new URL('https://example.com/callback');
			const storedState = oidcService.generateState().signed;
			const storedNonce = oidcService.generateNonce().signed;
			await oidcService.loginUser(callbackUrl, storedState, storedNonce);

			// The provisioning service treats the missing claim as "no project roles".
			expect(provisioningService.provisionProjectRolesForUser).toHaveBeenCalledWith(
				user.id,
				undefined,
			);
		});
	});

	describe('createProxyAwareConfiguration', () => {
		const discoveryUrl = new URL('https://example.com/.well-known/openid-configuration');
		const clientId = 'test-client';
		const clientSecret = 'test-secret';

		const createConfiguration = async () =>
			// eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
			(await (oidcService as any).createProxyAwareConfiguration(
				discoveryUrl,
				clientId,
				clientSecret,
			)) as client.Configuration;

		it("obtains the custom fetch from the factory transport with SSRF 'disabled'", async () => {
			vi.mocked(client.discovery).mockResolvedValue({} as client.Configuration);

			await createConfiguration();

			// The discovery / token / userinfo endpoints are admin-configured and may
			// legitimately point at an internal IdP, so SSRF protection is disabled.
			expect(outboundHttp.transport).toHaveBeenCalledWith({ useDefaultSsrfPolicy: 'unsafe' });
		});

		it('always calls discovery with the factory customFetch (no proxy/no-proxy branch)', async () => {
			const discoverySpy = vi
				.spyOn(client, 'discovery')
				.mockResolvedValue({} as client.Configuration);

			await createConfiguration();

			expect(discoverySpy).toHaveBeenCalledWith(
				discoveryUrl,
				clientId,
				clientSecret,
				undefined,
				expect.objectContaining({
					[client.customFetch]: customFetch,
				}),
			);
		});

		it('sets the factory customFetch on the returned configuration', async () => {
			vi.mocked(client.discovery).mockResolvedValue({} as client.Configuration);

			const result = await createConfiguration();

			expect(result[client.customFetch]).toBe(customFetch);
		});
	});

	describe('getOidcConfiguration', () => {
		const getConfiguration = async () =>
			// eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
			(await (oidcService as any).getOidcConfiguration()) as client.Configuration;

		it('caches configuration across multiple calls on successful discovery', async () => {
			const mockConfig = {} as client.Configuration;
			vi.mocked(client.discovery).mockResolvedValue(mockConfig);

			const first = await getConfiguration();
			const second = await getConfiguration();

			expect(first).toBe(mockConfig);
			expect(second).toBe(mockConfig);
			expect(client.discovery).toHaveBeenCalledTimes(1);
		});

		it('clears cached configuration when discovery fails so subsequent calls retry', async () => {
			const discoveryError = new Error('fetch failed');
			const mockConfig = {} as client.Configuration;

			vi.mocked(client.discovery)
				.mockRejectedValueOnce(discoveryError)
				.mockResolvedValueOnce(mockConfig);

			// First attempt fails
			await expect(getConfiguration()).rejects.toThrow('fetch failed');

			// Second attempt retries discovery and succeeds
			const result = await getConfiguration();
			expect(result).toBe(mockConfig);
			expect(client.discovery).toHaveBeenCalledTimes(2);
		});

		it('shares the in-flight discovery promise between concurrent callers', async () => {
			let resolveDiscovery: (value: client.Configuration) => void = () => {};
			const discoveryPromise = new Promise<client.Configuration>((resolve) => {
				resolveDiscovery = resolve;
			});
			vi.mocked(client.discovery).mockReturnValue(discoveryPromise);

			const firstCall = getConfiguration();
			const secondCall = getConfiguration();

			// Yield the microtask queue so loadOpenIdClient completes and discovery is invoked
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(client.discovery).toHaveBeenCalledTimes(1);

			const mockConfig = {} as client.Configuration;
			resolveDiscovery(mockConfig);

			const [firstResult, secondResult] = await Promise.all([firstCall, secondCall]);
			expect(firstResult).toBe(mockConfig);
			expect(secondResult).toBe(mockConfig);
			expect(client.discovery).toHaveBeenCalledTimes(1);
		});

		it('does not overwrite newer configuration if an earlier failed discovery settles later', async () => {
			let rejectFirstDiscovery: (err: Error) => void = () => {};
			const firstDiscoveryPromise = new Promise<client.Configuration>((_, reject) => {
				rejectFirstDiscovery = reject;
			});

			vi.mocked(client.discovery).mockReturnValueOnce(firstDiscoveryPromise);

			// Start first discovery
			const firstCall = getConfiguration();

			// Simulate config update or reset before first discovery settles
			const newerMockConfig = {} as client.Configuration;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const serviceAny = oidcService as any;
			const newerCacheEntry = {
				...serviceAny.oidcConfig,
				configuration: Promise.resolve(newerMockConfig),
				validTill: new Date(Date.now() + 60 * 60 * 1000),
			};
			serviceAny.cachedOidcConfiguration = newerCacheEntry;

			// Now reject first discovery
			rejectFirstDiscovery(new Error('late failure'));
			await expect(firstCall).rejects.toThrow('late failure');

			// Verify the newer cache entry was preserved and not cleared to undefined
			expect(serviceAny.cachedOidcConfiguration).toBe(newerCacheEntry);
		});
	});

	// Exercises the customFetch produced by a real OutboundHttp against a real
	// loopback server. openid-client drives discovery / token / userinfo through
	// this fetch, so proving it performs a genuine HTTP round-trip (the same job
	// the old hand-rolled proxyFetch did) validates the migrated behavior.
	describe('factory customFetch (real HTTP round-trip)', () => {
		let idpServer: LocalServer;
		let realOidcService: OidcService;

		beforeAll(async () => {
			idpServer = await startServer((req, res) => {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ ok: true, path: req.url }));
			});
		});

		afterAll(async () => await idpServer.close());

		beforeEach(() => {
			idpServer.clear();
			const realOutboundHttp = new OutboundHttp(
				mock<SsrfProtectionService>(),
				mock<SsrfProtectionConfig>({ enabled: true }),
				logger,
			);
			realOidcService = new OidcService(
				settingsRepository,
				authIdentityRepository,
				mock<UrlService>(),
				globalConfig,
				userRepository,
				cipher,
				logger,
				jwtService,
				instanceSettings,
				provisioningService,
				realOutboundHttp,
				personRepository,
				transactionRunner,
				trustedSourceSync,
				moduleRegistry,
				eventService,
				userAvatarService,
			);
		});

		it('routes openid-client fetches through a real HTTP socket', async () => {
			let factoryFetch: client.CustomFetch | undefined;
			vi.spyOn(client, 'discovery').mockImplementation(
				async (_server, _clientId, _metadata, _auth, options) => {
					factoryFetch = options?.[client.customFetch];
					return {} as client.Configuration;
				},
			);

			// eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
			await (realOidcService as any).createProxyAwareConfiguration(
				new URL('https://issuer.example.com/.well-known/openid-configuration'),
				'real-client',
				'real-secret',
			);

			expect(factoryFetch).toBeDefined();

			const response = await factoryFetch!(`${idpServer.url}/userinfo`, {
				method: 'GET',
				headers: {},
				body: null,
				redirect: 'manual',
			});
			const body = (await response.json()) as { ok: boolean; path: string };

			expect(idpServer.captured).toEqual(['/userinfo']);
			expect(body).toEqual({ ok: true, path: '/userinfo' });
		});
	});

	describe('generateEndSessionUrl', () => {
		const idToken = 'stored-id-token';

		const setRpInitiatedLogoutEnabled = (enabled: boolean) => {
			// Replace (not mutate) the runtime config so the shared default object
			// isn't polluted across tests. updateConfig would require live discovery.
			const service = oidcService as unknown as { oidcConfig: Record<string, unknown> };
			service.oidcConfig = { ...service.oidcConfig, rpInitiatedLogoutEnabled: enabled };
		};

		it('returns undefined and does not contact the provider when RP-initiated logout is disabled', async () => {
			setRpInitiatedLogoutEnabled(false);
			// @ts-expect-error - getOidcConfiguration is private
			oidcService.getOidcConfiguration = vi.fn();

			const url = await oidcService.generateEndSessionUrl(idToken);

			expect(url).toBeUndefined();
			// @ts-expect-error - getOidcConfiguration is private
			expect(oidcService.getOidcConfiguration).not.toHaveBeenCalled();
		});

		it('returns undefined when the provider does not advertise an end_session_endpoint', async () => {
			setRpInitiatedLogoutEnabled(true);
			// @ts-expect-error - getOidcConfiguration is private
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue({
				serverMetadata: () => ({}),
			} as unknown as client.Configuration);

			const url = await oidcService.generateEndSessionUrl(idToken);

			expect(url).toBeUndefined();
		});

		it('builds the RP-initiated logout URL with the id_token_hint when enabled', async () => {
			setRpInitiatedLogoutEnabled(true);
			// @ts-expect-error - getOidcConfiguration is private
			oidcService.getOidcConfiguration = vi.fn().mockResolvedValue({
				serverMetadata: () => ({ end_session_endpoint: 'https://example.com/logout' }),
			} as unknown as client.Configuration);
			const expectedUrl = new URL('https://example.com/logout?id_token_hint=stored-id-token');
			const buildEndSessionUrl = vi
				.spyOn(client, 'buildEndSessionUrl')
				.mockReturnValue(expectedUrl);

			const url = await oidcService.generateEndSessionUrl(idToken);

			expect(url).toEqual(expectedUrl);
			expect(buildEndSessionUrl).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					id_token_hint: idToken,
					post_logout_redirect_uri: expect.stringMatching(/\/signin$/),
				}),
			);
		});
	});

	describe('with the SSO trusted source flag on', () => {
		const ISSUER = 'https://source.example.com';
		const ROW_ISSUER = 'https://row.example.com';
		const sourceSettings: OidcConfigDto = {
			clientId: 'source-client',
			clientSecret: 'source-secret',
			discoveryEndpoint: `${ISSUER}/.well-known/openid-configuration`,
			loginEnabled: true,
			prompt: 'consent',
			authenticationContextClassReference: ['mfa'],
			additionalScopes: 'groups',
			emailVerifiedRequired: true,
			rpInitiatedLogoutEnabled: true,
		};
		const discoveryDocument = {
			issuer: ISSUER,
			authorization_endpoint: `${ISSUER}/authorize`,
			token_endpoint: `${ISSUER}/token`,
			end_session_endpoint: `${ISSUER}/logout`,
			jwks_uri: `${ISSUER}/jwks`,
		};
		const fetchedAt = '2026-01-01T00:00:00.000Z';
		const sourceWith = (
			overrides: Partial<TrustedSource> = {},
			settings: OidcConfigDto = sourceSettings,
		): TrustedSource => ({
			id: 'source-1',
			name: 'SSO (OIDC)',
			type: 'oauth2',
			issuer: ISSUER,
			managedBy: 'admin',
			status: 'healthy',
			lastError: null,
			lastCheckedAt: fetchedAt,
			firstAuthenticatedAt: null,
			createdAt: fetchedAt,
			updatedAt: fetchedAt,
			config: migrateToLatest(
				trustedSourceConfigSchemaFor('admin').parse(fromOidcSettings(settings)),
				{ managedBy: 'admin' },
			),
			metadata: {
				version: 1,
				documents: [
					{ kind: 'openid-configuration', fetchedAt, document: discoveryDocument },
					{ kind: 'jwks', fetchedAt, url: `${ISSUER}/jwks`, keys: [] },
				],
			},
			...overrides,
		});
		const claims = { sub: 'user-sub', email: 'user@example.com', email_verified: true };
		const tokensWith = (idToken: string | undefined, tokenClaims: Record<string, unknown>) =>
			({
				access_token: 'access-token',
				token_type: 'bearer',
				id_token: idToken,
				claims: () => tokenClaims,
			}) as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers;
		const callbackUrl = new URL('https://n8n.example.com/rest/sso/oidc/callback?code=abc');
		const user = Object.assign(new Person(), { id: 'user-1', email: 'user@example.com' });
		/** Starts a login, so the callback gets the state and nonce that the start signed. */
		const startLogin = async () => {
			const { url, state, nonce } = await oidcService.generateLoginUrl();
			return { url, state, nonce, plainNonce: url.searchParams.get('nonce') };
		};
		/** The callback URL that the provider sends back for the signed state of a start. */
		const callbackUrlFor = (signedState: string, query = 'code=abc') => {
			const { state } = JSON.parse(signedState) as { state: string };
			return new URL(
				`https://n8n.example.com/rest/sso/oidc/callback?${query}&state=${encodeURIComponent(state)}`,
			);
		};
		/** A callback of a login that the start sent on `loginPath`. */
		const callback = async (loginPath: OidcLoginPath = { path: 'trusted-source' }) => {
			const state = oidcService.generateState(false, undefined, loginPath).signed;
			return await oidcService.loginUser(
				callbackUrlFor(state),
				state,
				oidcService.generateNonce().signed,
			);
		};
		/** The payloads of the fallback events, in the order that the steps sent them. */
		const fallbacks = () =>
			vi
				.mocked(eventService.emit)
				.mock.calls.filter(([name]) => name === 'oidc-login-fallback-used')
				.map(([, payload]) => payload);
		const endpointOf = (url: URL | undefined) => url && `${url.origin}${url.pathname}`;
		const exchangedWith = () => vi.mocked(client.authorizationCodeGrant).mock.calls[0][0];
		/** Live discovery. The provider at the origin of the discovery URL gives its endpoints. */
		const discoverProvider: typeof client.discovery = async (server, clientId, clientSecret) =>
			new client.Configuration(
				{
					issuer: server.origin,
					authorization_endpoint: `${server.origin}/authorize`,
					token_endpoint: `${server.origin}/token`,
					end_session_endpoint: `${server.origin}/logout`,
				},
				clientId,
				clientSecret,
			);
		/** Discovery fails for the provider of the source, and works for the provider of the row. */
		const sourceDiscoveryFails = () =>
			vi.mocked(client.discovery).mockImplementation(async (server, ...rest) => {
				if (server.origin === ISSUER) throw new Error('getaddrinfo ENOTFOUND source.example.com');
				return await discoverProvider(server, ...rest);
			});
		/** The URL and the decoded state of a callback that started the login again. */
		const restartOf = (result: Awaited<ReturnType<OidcService['loginUser']>>) => {
			if (!('restart' in result)) throw new Error('The callback did not start the login again');
			return { url: result.restart.url, state: JSON.parse(result.restart.state) };
		};
		/** A callback that carries an error from the provider, and no code. */
		const providerErrorCallback = async (error: string) => {
			const state = oidcService.generateState(false, undefined, { path: 'trusted-source' }).signed;
			return await oidcService.loginUser(
				callbackUrlFor(state, `error=${error}`),
				state,
				oidcService.generateNonce().signed,
			);
		};

		/** The settings row has other settings than the source, so a test can see which one a step used. */
		const useSettingsRow = () => {
			const service = oidcService as unknown as { oidcConfig: Record<string, unknown> };
			service.oidcConfig = {
				...service.oidcConfig,
				clientId: 'row-client',
				clientSecret: 'row-secret',
				discoveryEndpoint: new URL(`${ROW_ISSUER}/.well-known/openid-configuration`),
				loginEnabled: true,
				rpInitiatedLogoutEnabled: true,
			};
		};

		beforeEach(() => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'true');
			vi.mocked(jwtService.sign).mockImplementation((_purpose, payload) => JSON.stringify(payload));
			vi.mocked(jwtService.verify).mockImplementation((_purpose, token) => JSON.parse(token));
			// Live discovery, as with the flag off, so a test can see which settings a step used.
			vi.mocked(client.discovery).mockImplementation(discoverProvider);
			store.findSsoLoginSource.mockResolvedValue(sourceWith());
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue(tokensWith('id-token', claims));
			vi.mocked(authIdentityRepository.findOne).mockResolvedValue(mock<AuthIdentity>({ user }));
			// The settings row turns the login off, so a login that reads the row fails.
			setOidcState(false, true);
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it('uses only the settings row, reads no source and reports no fallback, with the flag off', async () => {
			vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'false');
			useSettingsRow();

			const { url, state, nonce } = await startLogin();
			const result = await oidcService.loginUser(callbackUrl, state, nonce);

			expect(endpointOf(url)).toBe(`${ROW_ISSUER}/authorize`);
			expect(result).toEqual({ user, idToken: 'id-token', loginPath: { path: 'settings-row' } });
			expect(exchangedWith().clientMetadata()).toMatchObject({ client_id: 'row-client' });
			expect(store.findSsoLoginSource).not.toHaveBeenCalled();
			expect(fallbacks()).toEqual([]);
		});

		it('starts the login with the settings of the source and live discovery', async () => {
			const { url, state } = await startLogin();

			expect(client.discovery).toHaveBeenCalledWith(
				new URL(sourceSettings.discoveryEndpoint),
				'source-client',
				'source-secret',
				undefined,
				{ [client.customFetch]: customFetch },
			);
			expect(endpointOf(url)).toBe(`${ISSUER}/authorize`);
			expect(url.searchParams.get('client_id')).toBe('source-client');
			expect(url.searchParams.get('prompt')).toBe('consent');
			expect(url.searchParams.get('acr_values')).toBe('mfa');
			expect(url.searchParams.get('scope')).toBe('openid email profile groups');
			// The callback must use the same settings, so the state records the path.
			expect(JSON.parse(state)).toEqual({ state: expect.any(String), loginPath: 'trusted-source' });
			expect(fallbacks()).toEqual([]);
		});

		it('returns the login while the provider picture is still downloading', async () => {
			useSettingsRow();
			const picture = `${ISSUER}/picture`;
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
				tokensWith('id-token', { ...claims, picture }),
			);
			const download = createDeferredPromise();
			userAvatarService.syncSsoPicture.mockReturnValueOnce(download.promise);

			await expect(callback()).resolves.toMatchObject({ user, idToken: 'id-token' });
			download.resolve();

			expect(userAvatarService.syncSsoPicture).toHaveBeenCalledWith(user, picture, {
				allowHostname: 'source.example.com',
				provider: 'source.example.com',
			});
		});

		it('logs the user in with the settings of the source and one code exchange', async () => {
			const { url, state, nonce, plainNonce } = await startLogin();
			const returnUrl = callbackUrlFor(state);

			const result = await oidcService.loginUser(returnUrl, state, nonce);

			expect(result).toEqual({ user, idToken: 'id-token', loginPath: { path: 'trusted-source' } });
			expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
			const configuration = exchangedWith();
			expect(configuration.serverMetadata().token_endpoint).toBe(`${ISSUER}/token`);
			expect(configuration.clientMetadata()).toMatchObject({
				client_id: 'source-client',
				client_secret: 'source-secret',
			});
			expect(configuration[client.customFetch]).toBe(customFetch);
			// openid-client checks the ID token claims against the state and nonce of the start.
			expect(client.authorizationCodeGrant).toHaveBeenCalledWith(configuration, returnUrl, {
				expectedState: url.searchParams.get('state'),
				expectedNonce: plainNonce,
			});
			expect(fallbacks()).toEqual([]);
		});

		it('keeps the discovery of the source settings, and runs it again when they change', async () => {
			vi.mocked(client.discovery).mockClear();
			await startLogin();
			await startLogin();
			expect(client.discovery).toHaveBeenCalledTimes(1);

			store.findSsoLoginSource.mockResolvedValue(
				sourceWith({}, { ...sourceSettings, clientId: 'other-client' }),
			);
			const { url } = await startLogin();

			expect(client.discovery).toHaveBeenCalledTimes(2);
			expect(url.searchParams.get('client_id')).toBe('other-client');
		});

		it('takes emailVerifiedRequired from the source', async () => {
			vi.mocked(authIdentityRepository.findOne).mockResolvedValue(null);
			vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue(user);
			const { email_verified: _, ...unverified } = claims;
			vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
				tokensWith('id-token', unverified),
			);

			await expect(callback()).rejects.toThrow(
				'Email address is not verified by the identity provider',
			);
			expect(authIdentityRepository.save).not.toHaveBeenCalled();
			expect(fallbacks()).toEqual([]);
		});

		it.each<[string, () => void, OidcLoginFallbackReason]>([
			[
				'the inbound-auth-core module is not active',
				() => vi.mocked(moduleRegistry.isActive).mockReturnValue(false),
				'source-unreadable',
			],
			[
				'the source read fails',
				() => store.findSsoLoginSource.mockRejectedValue(new Error('connection lost')),
				'source-unreadable',
			],
			[
				'no single source holds the login',
				() => store.findSsoLoginSource.mockResolvedValue(undefined),
				'no-holder',
			],
		])(
			'logs the user in with the settings row when %s, and reports the fallback once',
			async (_case, arrange, reason) => {
				useSettingsRow();
				arrange();

				const { url, state, nonce } = await startLogin();
				// The source is back before the callback. The code works only once, so the callback
				// still uses the settings row that the start used.
				vi.mocked(moduleRegistry.isActive).mockReturnValue(true);
				store.findSsoLoginSource.mockResolvedValue(sourceWith());
				const result = await oidcService.loginUser(callbackUrl, state, nonce);

				expect(endpointOf(url)).toBe(`${ROW_ISSUER}/authorize`);
				expect(url.searchParams.get('client_id')).toBe('row-client');
				expect(result).toEqual({
					user,
					idToken: 'id-token',
					loginPath: { path: 'settings-row', fallbackReason: reason },
				});
				expect(exchangedWith().serverMetadata().token_endpoint).toBe(`${ROW_ISSUER}/token`);
				expect(exchangedWith().clientMetadata()).toMatchObject({
					client_id: 'row-client',
					client_secret: 'row-secret',
				});
				expect(fallbacks()).toEqual([{ reason, stage: 'login-start' }]);
				expect(logger.error).toHaveBeenCalledWith(
					'The OIDC login could not use the trusted source, so it falls back to the saved OIDC settings',
					expect.objectContaining({ stage: 'login-start', reason }),
				);
			},
		);

		it('reports no fallback when the settings row also turns the login off', async () => {
			store.findSsoLoginSource.mockResolvedValue(undefined);

			await expect(oidcService.generateLoginUrl()).rejects.toThrow(ForbiddenError);

			expect(fallbacks()).toEqual([]);
			expect(client.discovery).not.toHaveBeenCalled();
		});

		it('logs the user in with the settings row when the source cannot be read at the callback', async () => {
			useSettingsRow();
			const { state, nonce } = await startLogin();
			store.findSsoLoginSource.mockResolvedValue(undefined);

			const result = signedIn(await oidcService.loginUser(callbackUrl, state, nonce));

			expect(result.loginPath).toEqual({ path: 'settings-row', fallbackReason: 'no-holder' });
			expect(exchangedWith().clientMetadata()).toMatchObject({ client_id: 'row-client' });
			expect(fallbacks()).toEqual([{ reason: 'no-holder', stage: 'callback' }]);
		});

		it.each(['error', 'unchecked'] as const)(
			'logs the user in from a source with status %s and no stored documents',
			async (status) => {
				store.findSsoLoginSource.mockResolvedValue(sourceWith({ status, metadata: null }));
				const { state, nonce } = await startLogin();

				await expect(oidcService.loginUser(callbackUrlFor(state), state, nonce)).resolves.toEqual({
					user,
					idToken: 'id-token',
					loginPath: { path: 'trusted-source' },
				});
				expect(fallbacks()).toEqual([]);
			},
		);

		it.each([
			[
				'the source turns the login off',
				() =>
					store.findSsoLoginSource.mockResolvedValue(
						sourceWith({}, { ...sourceSettings, loginEnabled: false }),
					),
			],
			['another authentication method is active', () => setOidcState(true, false)],
		])(
			'refuses the login start and the callback, with no fallback, when %s',
			async (_case, arrange) => {
				// The settings row turns the login on, so a fallback to it would let the user in.
				useSettingsRow();
				arrange();

				await expect(oidcService.generateLoginUrl()).rejects.toThrow(ForbiddenError);
				await expect(callback()).rejects.toThrow(ForbiddenError);
				await expect(oidcService.assertOidcLoginEnabled('trusted-source')).rejects.toThrow(
					ForbiddenError,
				);
				expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
				expect(fallbacks()).toEqual([]);
			},
		);

		it('lets the source, not the settings row, decide that a login on the source path is on', async () => {
			await expect(oidcService.assertOidcLoginEnabled('trusted-source')).resolves.toBeUndefined();
		});

		it('lets the settings row, not the source, decide that a login on the settings-row path is on', async () => {
			await expect(oidcService.assertOidcLoginEnabled('settings-row')).rejects.toThrow(
				ForbiddenError,
			);
			expect(store.findSsoLoginSource).not.toHaveBeenCalled();
		});

		it('lets the settings row decide, and logs a warning with no fallback event, when the check again cannot read the source', async () => {
			useSettingsRow();
			store.findSsoLoginSource.mockResolvedValue(undefined);

			await expect(oidcService.assertOidcLoginEnabled('trusted-source')).resolves.toBeUndefined();

			// The login itself used the source, so no login step fell back.
			expect(fallbacks()).toEqual([]);
			expect(logger.warn).toHaveBeenCalledWith(
				'The OIDC login could not read the trusted source again to check that the login is on, so the saved OIDC settings decide',
				expect.objectContaining({ reason: 'no-holder' }),
			);
		});

		describe('when a step fails with the settings of the source', () => {
			beforeEach(() => {
				// The settings row turns the login on, so a step can fall back to it.
				useSettingsRow();
			});

			it('starts the login with the settings row when discovery fails, and the callback does not fall back again', async () => {
				sourceDiscoveryFails();

				const { url, state, nonce } = await startLogin();
				const result = signedIn(await oidcService.loginUser(callbackUrl, state, nonce));

				expect(endpointOf(url)).toBe(`${ROW_ISSUER}/authorize`);
				expect(url.searchParams.get('client_id')).toBe('row-client');
				expect(JSON.parse(state)).toEqual({
					state: expect.any(String),
					loginPath: 'settings-row',
					loginFallbackReason: 'discovery-failed',
				});
				expect(result.loginPath).toEqual({
					path: 'settings-row',
					fallbackReason: 'discovery-failed',
				});
				expect(exchangedWith().clientMetadata()).toMatchObject({ client_id: 'row-client' });
				expect(fallbacks()).toEqual([{ reason: 'discovery-failed', stage: 'login-start' }]);
				expect(logger.error).toHaveBeenCalledWith(
					'The OIDC login could not use the trusted source, so it falls back to the saved OIDC settings',
					expect.objectContaining({
						stage: 'login-start',
						reason: 'discovery-failed',
						detail: 'getaddrinfo ENOTFOUND source.example.com',
					}),
				);
			});

			it('starts the login with the settings row when the authorization URL cannot be built', async () => {
				vi.mocked(provisioningService.getConfig).mockRejectedValueOnce(
					new Error('connection lost'),
				);

				const { url, state } = await startLogin();

				expect(endpointOf(url)).toBe(`${ROW_ISSUER}/authorize`);
				expect(JSON.parse(state)).toMatchObject({
					loginPath: 'settings-row',
					loginFallbackReason: 'unexpected-error',
				});
				expect(fallbacks()).toEqual([{ reason: 'unexpected-error', stage: 'login-start' }]);
			});

			it('uses the code with the settings row when discovery fails at the callback, before the code is sent', async () => {
				sourceDiscoveryFails();

				const result = await callback();

				expect(result).toEqual({
					user,
					idToken: 'id-token',
					loginPath: { path: 'settings-row', fallbackReason: 'discovery-failed' },
				});
				expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
				expect(exchangedWith().clientMetadata()).toMatchObject({ client_id: 'row-client' });
				expect(fallbacks()).toEqual([{ reason: 'discovery-failed', stage: 'callback' }]);
			});

			it.each<[string, () => void, OidcLoginFallbackReason]>([
				[
					'the code exchange fails',
					() =>
						vi.mocked(client.authorizationCodeGrant).mockRejectedValue(new Error('invalid_grant')),
					'code-exchange-failed',
				],
				[
					'the claims of the ID token cannot be read',
					() =>
						vi.mocked(client.authorizationCodeGrant).mockResolvedValue(
							Object.assign(tokensWith('id-token', claims), {
								claims: () => {
									throw new Error('malformed');
								},
							}),
						),
					'token-invalid',
				],
				[
					'the ID token has no claims',
					() =>
						vi
							.mocked(client.authorizationCodeGrant)
							.mockResolvedValue(
								Object.assign(tokensWith('id-token', claims), { claims: () => undefined }),
							),
					'token-invalid',
				],
				[
					'the UserInfo request fails',
					() => {
						vi.mocked(client.discovery).mockImplementation(
							async (server, clientId, clientSecret) =>
								new client.Configuration(
									{
										issuer: server.origin,
										authorization_endpoint: `${server.origin}/authorize`,
										userinfo_endpoint: `${server.origin}/userinfo`,
									},
									clientId,
									clientSecret,
								),
						);
						vi.mocked(client.fetchUserInfo).mockRejectedValue(new Error('503 Service Unavailable'));
					},
					'userinfo-failed',
				],
			])(
				'starts the login again with the settings row when %s after the code is sent',
				async (_case, arrange, reason) => {
					arrange();
					const signedState = oidcService.generateState(false, '/workflow/abc', {
						path: 'trusted-source',
					}).signed;

					const result = await oidcService.loginUser(
						callbackUrlFor(signedState),
						signedState,
						oidcService.generateNonce().signed,
					);

					const { url, state } = restartOf(result);
					expect(endpointOf(url)).toBe(`${ROW_ISSUER}/authorize`);
					expect(url.searchParams.get('client_id')).toBe('row-client');
					// The new start keeps the destination. It records the settings row, so its callback
					// does not fall back again.
					expect(state).toEqual({
						state: url.searchParams.get('state'),
						redirectUrl: '/workflow/abc',
						loginPath: 'settings-row',
						loginFallbackReason: reason,
					});
					expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
					expect(fallbacks()).toEqual([{ reason, stage: 'callback' }]);
				},
			);

			it('starts the login again with the settings row when the provider sends an error', async () => {
				vi.mocked(client.authorizationCodeGrant).mockRejectedValue(new Error('server_error'));

				const { url, state } = restartOf(await providerErrorCallback('server_error'));

				expect(endpointOf(url)).toBe(`${ROW_ISSUER}/authorize`);
				expect(state).toMatchObject({
					loginPath: 'settings-row',
					loginFallbackReason: 'idp-error',
				});
				expect(fallbacks()).toEqual([{ reason: 'idp-error', stage: 'callback' }]);
			});

			it('starts the login again when discovery fails at a callback that has no code', async () => {
				sourceDiscoveryFails();

				const { state } = restartOf(await providerErrorCallback('temporarily_unavailable'));

				expect(state).toMatchObject({
					loginPath: 'settings-row',
					loginFallbackReason: 'discovery-failed',
				});
				expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
			});

			it('fails the callback, with no fallback, when the user cancels at the provider', async () => {
				sourceDiscoveryFails();
				vi.mocked(client.authorizationCodeGrant).mockRejectedValue(new Error('access_denied'));

				await expect(providerErrorCallback('access_denied')).rejects.toThrow(
					'getaddrinfo ENOTFOUND source.example.com',
				);
				expect(fallbacks()).toEqual([]);
			});

			it.each<[string, () => void, typeof BadRequestError | typeof ForbiddenError]>([
				[
					'the provider gives no email',
					() =>
						vi
							.mocked(client.authorizationCodeGrant)
							.mockResolvedValue(tokensWith('id-token', { sub: 'user-sub' })),
					BadRequestError,
				],
				[
					'role mapping blocks access',
					() =>
						vi
							.mocked(provisioningService.assertSsoLoginAllowed)
							.mockRejectedValue(new SsoAccessDeniedError()),
					SsoAccessDeniedError,
				],
				[
					'the identity belongs to a service account',
					() =>
						vi
							.mocked(authIdentityRepository.findOne)
							.mockResolvedValue(mock<AuthIdentity>({ user: new ServiceAccount() })),
					ForbiddenError,
				],
			])(
				'fails the callback, with no fallback, when n8n refuses the user: %s',
				async (_case, arrange, refusal) => {
					arrange();

					await expect(callback()).rejects.toThrow(refusal);
					expect(fallbacks()).toEqual([]);
				},
			);

			it.each([
				['the state of another login', 'code=abc&state=n8n_state%3Aother'],
				['no state', 'code=abc'],
				['a provider error and the state of another login', 'error=server_error&state=other'],
			])(
				'fails the callback at once, with no fallback, when it carries %s',
				async (_case, query) => {
					const signedState = oidcService.generateState(false, undefined, {
						path: 'trusted-source',
					}).signed;

					await expect(
						oidcService.loginUser(
							new URL(`https://n8n.example.com/rest/sso/oidc/callback?${query}`),
							signedState,
							oidcService.generateNonce().signed,
						),
					).rejects.toThrow('Invalid state');
					expect(client.authorizationCodeGrant).not.toHaveBeenCalled();
					expect(fallbacks()).toEqual([]);
				},
			);

			it('fails the callback as before, with no fallback, when finding the user fails', async () => {
				vi.mocked(authIdentityRepository.findOne).mockRejectedValue(new Error('connection lost'));

				await expect(callback()).rejects.toThrow('connection lost');
				expect(client.authorizationCodeGrant).toHaveBeenCalledTimes(1);
				expect(fallbacks()).toEqual([]);
			});

			it('fails a restarted login as before when the settings row fails too', async () => {
				vi.mocked(client.authorizationCodeGrant).mockRejectedValue(new Error('invalid_grant'));

				await expect(
					callback({ path: 'settings-row', fallbackReason: 'code-exchange-failed' }),
				).rejects.toThrow('Invalid authorization code');
				expect(fallbacks()).toEqual([]);
			});

			it('fails as before, and reports nothing, when the settings row turns the login off', async () => {
				setOidcState(false, true);
				sourceDiscoveryFails();

				await expect(oidcService.generateLoginUrl()).rejects.toThrow('getaddrinfo ENOTFOUND');
				await expect(callback()).rejects.toThrow('getaddrinfo ENOTFOUND');
				expect(fallbacks()).toEqual([]);
			});
		});

		describe('logout', () => {
			it('builds the logout URL from the source settings and live discovery', async () => {
				const url = await oidcService.generateEndSessionUrl('stored-id-token');

				expect(endpointOf(url)).toBe(`${ISSUER}/logout`);
				expect(url?.searchParams.get('id_token_hint')).toBe('stored-id-token');
				expect(url?.searchParams.get('client_id')).toBe('source-client');
				expect(fallbacks()).toEqual([]);
			});

			it('keeps the sign-out local when the source turns RP-initiated logout off', async () => {
				// The settings row turns it on, so a logout that reads the row builds a URL.
				useSettingsRow();
				store.findSsoLoginSource.mockResolvedValue(
					sourceWith({}, { ...sourceSettings, rpInitiatedLogoutEnabled: false }),
				);

				await expect(oidcService.generateEndSessionUrl('stored-id-token')).resolves.toBeUndefined();
			});

			it('builds the logout URL from the settings row, and reports the fallback, when discovery of the source fails', async () => {
				useSettingsRow();
				sourceDiscoveryFails();

				const url = await oidcService.generateEndSessionUrl('stored-id-token');

				expect(endpointOf(url)).toBe(`${ROW_ISSUER}/logout`);
				expect(url?.searchParams.get('client_id')).toBe('row-client');
				expect(fallbacks()).toEqual([{ reason: 'discovery-failed', stage: 'logout' }]);
			});

			it('keeps the sign-out local after a failed discovery of the source when the settings row turns RP-initiated logout off', async () => {
				useSettingsRow();
				const service = oidcService as unknown as { oidcConfig: Record<string, unknown> };
				service.oidcConfig = { ...service.oidcConfig, rpInitiatedLogoutEnabled: false };
				sourceDiscoveryFails();

				await expect(oidcService.generateEndSessionUrl('stored-id-token')).resolves.toBeUndefined();
				expect(fallbacks()).toEqual([{ reason: 'discovery-failed', stage: 'logout' }]);
			});

			it('fails the logout as before, with no fallback, when discovery fails with the flag off', async () => {
				vi.stubEnv('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE', 'false');
				useSettingsRow();
				vi.mocked(client.discovery).mockRejectedValue(
					new Error('getaddrinfo ENOTFOUND row.example.com'),
				);

				await expect(oidcService.generateEndSessionUrl('stored-id-token')).rejects.toThrow(
					'getaddrinfo ENOTFOUND row.example.com',
				);
				expect(client.discovery).toHaveBeenCalledTimes(1);
				expect(fallbacks()).toEqual([]);
			});

			it('builds the logout URL from the settings row, and reports the fallback, when no source holds the login', async () => {
				useSettingsRow();
				store.findSsoLoginSource.mockResolvedValue(undefined);

				const url = await oidcService.generateEndSessionUrl('stored-id-token');

				expect(endpointOf(url)).toBe(`${ROW_ISSUER}/logout`);
				expect(url?.searchParams.get('client_id')).toBe('row-client');
				expect(url?.searchParams.get('id_token_hint')).toBe('stored-id-token');
				expect(fallbacks()).toEqual([{ reason: 'no-holder', stage: 'logout' }]);
			});
		});

		describe('test mode', () => {
			beforeEach(() => {
				// Test mode runs also when the login is off.
				store.findSsoLoginSource.mockResolvedValue(
					sourceWith({}, { ...sourceSettings, loginEnabled: false }),
				);
			});

			it('tests the login of the source, also when that login is off', async () => {
				const { url, state, nonce } = await oidcService.generateTestLoginUrl();

				const result = await oidcService.processTestCallback(callbackUrl, state, nonce);

				expect(endpointOf(url)).toBe(`${ISSUER}/authorize`);
				expect(url.searchParams.get('client_id')).toBe('source-client');
				expect(result).toEqual({ claims, userInfo: claims, loginPath: { path: 'trusted-source' } });
				expect(fallbacks()).toEqual([]);
			});

			it('shows the failure of the source, with no fallback, when its discovery fails', async () => {
				sourceDiscoveryFails();

				await expect(oidcService.generateTestLoginUrl()).rejects.toThrow('getaddrinfo ENOTFOUND');
				expect(fallbacks()).toEqual([]);
			});

			it('tests the saved settings row when no source holds the login, and tells the admin why', async () => {
				store.findSsoLoginSource.mockResolvedValue(undefined);
				// Test mode reads the saved row, also when its login is off.
				settingsRepository.findByKey = vi.fn().mockResolvedValue({
					...mockConfigFromDB,
					value: JSON.stringify({
						...sourceSettings,
						clientId: 'row-client',
						clientSecret: 'encrypted-row-secret',
						discoveryEndpoint: `${ROW_ISSUER}/.well-known/openid-configuration`,
						loginEnabled: false,
					}),
				});
				vi.mocked(cipher.decryptV2).mockResolvedValue('row-secret');

				const { url, state, nonce } = await oidcService.generateTestLoginUrl();
				const result = await oidcService.processTestCallback(callbackUrl, state, nonce);

				expect(endpointOf(url)).toBe(`${ROW_ISSUER}/authorize`);
				expect(url.searchParams.get('client_id')).toBe('row-client');
				expect(result.loginPath).toEqual({ path: 'settings-row', fallbackReason: 'no-holder' });
				expect(fallbacks()).toEqual([{ reason: 'no-holder', stage: 'test' }]);
			});
		});
	});

	const mockAuthCallbackWith = (userInfo: Record<string, unknown>) => {
		oidcService.verifyState = vi.fn().mockReturnValue('valid-state');
		oidcService.verifyNonce = vi.fn().mockReturnValue('valid-nonce');
		// @ts-expect-error - getOidcConfiguration is private and only accessible within class 'OidcService'
		oidcService.getOidcConfiguration = vi.fn().mockResolvedValue(configurationWithUserInfo);
		// @ts-expect-error - applySsoProvisioning is private and only accessible within class 'OidcService'
		oidcService.applySsoProvisioning = vi.fn().mockResolvedValue(undefined);
		vi.mocked(client.authorizationCodeGrant).mockResolvedValue({
			access_token: 'valid-access-token',
			token_type: 'bearer',
			claims: () => ({ sub: 'valid-subject' }),
		} as unknown as client.TokenEndpointResponse & client.TokenEndpointResponseHelpers);
		vi.spyOn(client, 'fetchUserInfo').mockResolvedValue(userInfo as any);
	};

	const setEmailVerifiedRequired = () => {
		// Replace (not mutate) the config so the shared default constant is untouched.
		// @ts-expect-error - oidcConfig is private and only accessible within class 'OidcService'
		oidcService.oidcConfig = { ...oidcService.oidcConfig, emailVerifiedRequired: true };
	};

	const login = async () => {
		const callbackUrl = new URL('https://example.com/callback');
		return signedIn(
			await oidcService.loginUser(
				callbackUrl,
				oidcService.generateState().signed,
				oidcService.generateNonce().signed,
			),
		);
	};

	it('should reject linking to an existing user when email is not verified', async () => {
		mockAuthCallbackWith({ email_verified: false, email: 'john.doe@test.com' });
		personRepository.findByEmailWithAuthIdentities = vi
			.fn()
			.mockResolvedValue({ email: 'john.doe@test.com' } as any);

		await expect(login()).rejects.toThrow(BadRequestError);
		await expect(login()).rejects.toThrow('Email address is not verified by the identity provider');
		expect(authIdentityRepository.save).not.toHaveBeenCalled();
	});

	it('should reject when email_verified is the string "false" (no boolean coercion bypass)', async () => {
		mockAuthCallbackWith({ email_verified: 'false', email: 'john.doe@test.com' });
		personRepository.findByEmailWithAuthIdentities = vi
			.fn()
			.mockResolvedValue({ email: 'john.doe@test.com' } as any);

		await expect(login()).rejects.toThrow(BadRequestError);
		expect(authIdentityRepository.save).not.toHaveBeenCalled();
	});

	it('should link to an existing user when email_verified is absent (default, permissive)', async () => {
		mockAuthCallbackWith({ email: 'john.doe@test.com' });
		personRepository.findByEmailWithAuthIdentities = vi
			.fn()
			.mockResolvedValue({ id: 'user-1', email: 'john.doe@test.com' } as any);

		const user = await login();

		expect(user.user.email).toEqual('john.doe@test.com');
		expect(authIdentityRepository.save).toHaveBeenCalled();
	});

	it('should reject when email_verified is absent and enforcement is enabled', async () => {
		setEmailVerifiedRequired();
		mockAuthCallbackWith({ email: 'john.doe@test.com' });
		personRepository.findByEmailWithAuthIdentities = vi
			.fn()
			.mockResolvedValue({ email: 'john.doe@test.com' } as any);

		await expect(login()).rejects.toThrow(BadRequestError);
		expect(authIdentityRepository.save).not.toHaveBeenCalled();
	});

	it('should link when email_verified is true and enforcement is enabled', async () => {
		setEmailVerifiedRequired();
		mockAuthCallbackWith({ email_verified: true, email: 'john.doe@test.com' });
		personRepository.findByEmailWithAuthIdentities = vi
			.fn()
			.mockResolvedValue({ id: 'user-1', email: 'john.doe@test.com' } as any);

		const user = await login();

		expect(user.user.email).toEqual('john.doe@test.com');
		expect(authIdentityRepository.save).toHaveBeenCalled();
	});

	it('should not re-check email_verified for an already-linked identity', async () => {
		// Enforcement on + unverified email, but the identity is already bound by `sub`.
		setEmailVerifiedRequired();
		mockAuthCallbackWith({ email_verified: false, email: 'john.doe@test.com' });
		authIdentityRepository.findOne = vi.fn().mockResolvedValue({
			user: Object.assign(new Person(), { email: 'john.doe@test.com' }),
		} as any);

		const user = await login();

		expect(user.user.email).toEqual('john.doe@test.com');
	});
});
