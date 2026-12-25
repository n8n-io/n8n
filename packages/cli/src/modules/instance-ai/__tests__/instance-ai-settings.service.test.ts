import { ALLOWED_DOMAINS, DEFAULT_INSTANCE_AI_PERMISSIONS } from '@n8n/api-types';
import type { InstanceAiPermissions } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { SsrfProtectionService, type OutboundHttp } from '@n8n/backend-network';
import { type EventService, type CredentialsFinderService } from '@n8n/backend-services';
import { InstanceAiConfig, SsrfProtectionConfig } from '@n8n/config';
import { Person } from '@n8n/db';
import type { CredentialsEntity, DbLockService, SettingsRepository, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { jsonParse } from 'n8n-workflow';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'vitest-mock-extended';

import { UnprocessableRequestError } from '@n8n/errors';
import type { AiService } from '@/services/ai.service';
import {
	INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
	INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
	type SandboxSettingsService,
} from '@/services/sandbox-settings.service';
import { CredentialTypes } from '@/credential-types';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { CredentialsOverwrites } from '@/credentials-overwrites';
import type { InstanceCredentialBroker } from '@/credentials/instance-credential-broker';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { License } from '@/license';

import { AwsBedrockConnection } from '../aws-bedrock-connection';
import type { InstanceAiCloudBrowserService } from '../browser/instance-ai-cloud-browser.service';
import { CustomModelEndpointConnection } from '../custom-model-endpoint-connection';
import { InstanceAiModelService } from '../instance-ai-model.service';
import {
	INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
	INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
	InstanceAiSettingsService,
} from '../instance-ai-settings.service';
import type { InstanceAiThreadRepository } from '../repositories/instance-ai-thread.repository';
import { modelCredentialTypes } from './model-credential-types.fixtures';

type CredentialOperationContext = NonNullable<
	Parameters<InstanceCredentialBroker['clearForUse']>[1]
>;

describe('InstanceAiSettingsService', () => {
	const globalConfig = mock<{
		instanceAi: InstanceAiConfig;
		deployment: { type: string };
		security: { awsSystemCredentialsAccess: boolean };
	}>({
		instanceAi: {
			model: 'openai/gpt-4',
			modelUrl: '',
			modelApiKey: '',
			modelHeaders: '',
			observerMessageTokens: 30_000,
			reflectorObservationTokens: 40_000,
			mcpServers: '',
			sandboxEnabled: false,
			sandboxProvider: 'n8n-sandbox',
			sandboxImage: '',
			sandboxTimeout: 60,
			n8nSandboxServiceUrl: '',
			n8nSandboxServiceApiKey: '',
		} as unknown as InstanceAiConfig,
		deployment: { type: 'default' },
		security: { awsSystemCredentialsAccess: false },
	});
	const operationContext: CredentialOperationContext = {};
	const dbLockService = mock<DbLockService>();
	const settingsRepository = mock<SettingsRepository>();
	const aiService = mock<AiService>();
	const credentialsService = mock<CredentialsService>();
	const credentialsFinderService = mock<CredentialsFinderService>();
	const instanceCredentialBroker = mock<InstanceCredentialBroker>();
	const sandboxSettingsService = mock<SandboxSettingsService>();
	const eventService = mock<EventService>();
	const license = mock<License>();
	const threadRepository = mock<InstanceAiThreadRepository>();
	const cloudBrowserService = mock<InstanceAiCloudBrowserService>();
	const credentialsOverwrites = mock<CredentialsOverwrites>();
	const connectionManager = mock<User>({
		role: { scopes: [{ slug: 'credential:manageInstance' }] },
	});
	const logger = mock<Logger>();

	let service: InstanceAiSettingsService;
	let persistedSettingsValue: string | undefined;
	const createService = () =>
		new InstanceAiSettingsService(
			globalConfig as never,
			dbLockService,
			settingsRepository,
			aiService,
			credentialsService,
			credentialsFinderService,
			instanceCredentialBroker,
			sandboxSettingsService,
			eventService,
			license,
			threadRepository,
			cloudBrowserService,
			credentialsOverwrites,
			new CustomModelEndpointConnection(mock<OutboundHttp>()),
			new AwsBedrockConnection(),
		);

	beforeEach(() => {
		vi.resetAllMocks();
		vi.stubEnv('N8N_INSTANCE_AI_MODEL', '');
		vi.stubEnv('OPENAI_API_KEY', '');
		vi.stubEnv('ANTHROPIC_API_KEY', '');
		vi.stubEnv('GOOGLE_VERTEX_PROJECT', '');
		vi.stubEnv('GOOGLE_VERTEX_LOCATION', '');
		persistedSettingsValue = undefined;
		logger.scoped.mockReturnValue(logger);
		Container.set(Logger, logger);
		Container.set(CredentialTypes, modelCredentialTypes());
		Object.assign(globalConfig.instanceAi, {
			...new InstanceAiConfig(),
			model: 'openai/gpt-4',
			modelApiKey: '',
			modelUrl: '',
			sandboxEnabled: false,
			sandboxEgressEnabled: true,
			sandboxProvider: 'n8n-sandbox',
			n8nSandboxServiceUrl: '',
			n8nSandboxServiceApiKey: '',
			mcpServers: '',
			browserMcp: false,
			searchProvider: undefined,
			braveSearchApiKey: '',
			searxngUrl: '',
			daytonaApiUrl: '',
			daytonaApiKey: '',
			vertexProjectId: '',
			vertexLocation: '',
			vertexServiceAccountJson: '',
			enabled: undefined,
			cloudBrowserEnabled: undefined,
			mcpAccessEnabled: true,
			permissions: '',
			utilityModel: '',
			approvalJudgeModel: '',
			defaultTrustedDomainsEnabled: true,
			trustedDomains: [],
		});
		globalConfig.deployment.type = 'default';
		globalConfig.security.awsSystemCredentialsAccess = false;
		license.isEnterprisePlan.mockReturnValue(false);
		threadRepository.exists.mockResolvedValue(false);
		instanceCredentialBroker.listForUse.mockResolvedValue([]);
		instanceCredentialBroker.resolveForUse.mockResolvedValue(null);
		instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue(null);
		sandboxSettingsService.getProvider.mockImplementation(() =>
			globalConfig.instanceAi.sandboxProvider === 'daytona' ? 'daytona' : 'n8n-sandbox',
		);
		credentialsService.getCredentialTypeProperties.mockReturnValue([]);
		credentialsService.unredact.mockImplementation((data) => data);
		credentialsService.runInstanceCredentialHooks.mockImplementation(async (_event, credential) => {
			return {
				id: credential.id ?? '',
				name: credential.name,
				type: credential.type,
				data: 'encrypted',
			} as never;
		});
		settingsRepository.findByKey.mockImplementation(async () =>
			persistedSettingsValue === undefined
				? null
				: ({
						key: 'instanceAi.settings',
						value: persistedSettingsValue,
						loadOnStartup: true,
					} as never),
		);
		settingsRepository.findByKeyInContext.mockImplementation(
			async (key) => await settingsRepository.findByKey(key),
		);
		settingsRepository.upsertByKey.mockImplementation(async (key, value, loadOnStartup) => {
			await settingsRepository.upsert({ key, value, loadOnStartup }, ['key']);
			persistedSettingsValue = value;
		});
		dbLockService.withLockContext.mockImplementation(async (_lockId, fn) => {
			return await fn(operationContext);
		});
		service = createService();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	describe('native web search', () => {
		beforeEach(() => {
			persistedSettingsValue = JSON.stringify({ modelName: 'gpt-5.4' });
			instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
				policy === INSTANCE_AI_MODEL_CREDENTIAL_POLICY ? 'model' : null,
			);
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'model',
				name: 'Model',
				type: 'openAiApi',
				data: { apiKey: 'key' },
			});
		});

		it('runs native search with only environment settings on direct self-hosted instances', async () => {
			persistedSettingsValue = undefined;
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'openai/gpt-5.4');
			Object.assign(globalConfig.instanceAi, {
				model: 'openai/gpt-5.4',
				modelApiKey: 'key',
				searchProvider: 'native',
			});
			service = createService();
			expect(await service.isNativeSearchEnabled()).toBe(true);
			aiService.isProxyEnabled.mockReturnValue(true);
			expect(await service.isNativeSearchEnabled()).toBe(false);
			expect(service.getPermissions().webSearch).toBe('require_approval');
		});

		it('uses environment-native search without overwriting the saved search choice', async () => {
			globalConfig.instanceAi.searchProvider = 'native';
			globalConfig.instanceAi.braveSearchApiKey = 'unused';
			persistedSettingsValue = JSON.stringify({ modelName: 'gpt-5.4', searchDisabled: true });
			await service.reloadFromDb();
			expect(await service.isNativeSearchEnabled()).toBe(true);
			await service.updateAdminSettings({ permissions: { fetchUrl: 'blocked' } });
			expect(await service.getAdminSettings()).toMatchObject({
				searchEnvConfigured: true,
				searchNative: true,
				searchDisabled: false,
				searchNativeAvailable: true,
			});
			expect(await service.isNativeSearchEnabled()).toBe(true);
			expect(await service.resolveSearchConfig()).toEqual({});
			globalConfig.instanceAi.searchProvider = undefined;
			globalConfig.instanceAi.braveSearchApiKey = '';
			service = createService();
			await service.reloadFromDb();
			expect((await service.getAdminSettings()).searchDisabled).toBe(true);
			expect(service.getPermissions().webSearch).toBe('require_approval');
		});

		it.each(['require_approval', 'blocked'] as const)(
			'keeps saved and environment %s restrictions on environment-native search',
			async (webSearch) => {
				globalConfig.instanceAi.searchProvider = 'native';
				await service.updateAdminSettings({ permissions: { webSearch } });
				expect(service.getPermissions().webSearch).toBe(webSearch);
				expect(await service.isNativeSearchEnabled()).toBe(false);

				await service.updateAdminSettings({ permissions: { webSearch: 'always_allow' } });
				expect(await service.isNativeSearchEnabled()).toBe(true);
				globalConfig.instanceAi.permissions = `webSearch=${webSearch}`;
				service = createService();
				await service.reloadFromDb();
				expect(service.getPermissions().webSearch).toBe(webSearch);
				expect(await service.isNativeSearchEnabled()).toBe(false);
			},
		);

		it('uses the native default after an unrelated permission edit before setup', async () => {
			await service.updateAdminSettings({ permissions: { fetchUrl: 'blocked' } });
			expect(service.getPermissions().webSearch).toBe('require_approval');
			globalConfig.instanceAi.searchProvider = 'native';
			service = createService();
			await service.loadFromDb();
			expect(await service.isNativeSearchEnabled()).toBe(true);
			expect(logger.warn).not.toHaveBeenCalledWith(expect.stringContaining('Native web search'));
		});

		it.each(['require_approval', 'blocked'] as const)(
			'warns at startup when a saved %s permission prevents native search',
			async (webSearch) => {
				await service.updateAdminSettings({ permissions: { webSearch } });
				globalConfig.instanceAi.searchProvider = 'native';
				await service.loadFromDb();
				expect(await service.isNativeSearchEnabled()).toBe(false);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining(`Native web search is off because webSearch=${webSearch}`),
				);
			},
		);

		it('rejects opt-in instead of changing the approval setting', async () => {
			await expect(service.updateAdminSettings({ searchNative: true })).rejects.toThrow(
				'Always allow',
			);
			expect(service.getPermissions().webSearch).toBe('require_approval');
		});

		it('does not offer native search on a custom model credential with an official URL', async () => {
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'model',
				name: 'Custom',
				type: 'customModelEndpointApi',
				data: { apiKey: 'key', url: 'https://api.openai.com/v1' },
			});
			expect((await service.getAdminSettings()).searchNativeAvailable).toBe(false);
		});

		it('rejects a custom endpoint even with a supported model name', async () => {
			globalConfig.instanceAi.modelUrl = 'https://example.org/v1';
			globalConfig.instanceAi.modelApiKey = 'key';
			await expect(
				service.updateAdminSettings({
					searchNative: true,
					permissions: { webSearch: 'always_allow' },
				}),
			).rejects.toThrow('does not support');
		});

		it.each(['require_approval', 'blocked'] as const)(
			'stops after a permission change to %s',
			async (webSearch) => {
				await service.updateAdminSettings({
					searchNative: true,
					permissions: { webSearch: 'always_allow' },
				});
				await service.updateAdminSettings({ permissions: { webSearch } });
				expect(await service.isNativeSearchEnabled()).toBe(false);
			},
		);

		it.each([{ searchDisabled: true }, { searchCredentialId: 'brave' }])(
			'clears the native choice on a switch to %j',
			async (choice) => {
				await service.updateAdminSettings({
					searchNative: true,
					permissions: { webSearch: 'always_allow' },
				});
				instanceCredentialBroker.resolveForUse.mockResolvedValueOnce({
					id: 'brave',
					type: 'braveSearchApi',
					name: 'Search',
					data: { apiKey: 'key' },
				});
				const saved = await service.updateAdminSettings(choice);
				expect(saved.searchNative).toBe(false);
				expect(await service.isNativeSearchEnabled()).toBe(false);
			},
		);

		it.each(['cloud', 'proxy', 'environment'])(
			'does not use a saved choice on %s-managed search',
			async (deployment) => {
				await service.updateAdminSettings({
					searchNative: true,
					permissions: { webSearch: 'always_allow' },
				});
				if (deployment === 'cloud') globalConfig.deployment.type = 'cloud';
				if (deployment === 'proxy') aiService.isProxyEnabled.mockReturnValue(true);
				if (deployment === 'environment')
					globalConfig.instanceAi.searxngUrl = 'https://example.org';
				expect(await service.isNativeSearchEnabled()).toBe(false);
				await expect(service.updateAdminSettings({ searchNative: true })).rejects.toThrow(
					'searchNative',
				);
			},
		);

		it('requires a saved choice and stops when the active model changes', async () => {
			expect(await service.isNativeSearchEnabled()).toBe(false);
			const saved = await service.updateAdminSettings({
				searchNative: true,
				permissions: { webSearch: 'always_allow' },
			});
			expect(saved).toMatchObject({
				searchNative: true,
				searchNativeAvailable: true,
				searchDisabled: false,
			});
			service = createService();
			await service.reloadFromDb();
			expect(await service.isNativeSearchEnabled()).toBe(true);
			const changed = await service.updateAdminSettings({ modelName: 'gpt-4' });
			expect(changed).toMatchObject({ searchNative: true, searchNativeAvailable: false });
			expect(await service.isNativeSearchEnabled()).toBe(false);
		});
	});

	describe('updateAdminSettings', () => {
		it('should reject with 422 when the request contains env-managed admin fields', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);

			await expect(
				service.updateAdminSettings({
					sandboxImage: 'custom-image',
				}),
			).rejects.toThrow(UnprocessableRequestError);
		});

		it('should include offending field names in the error message', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);

			await expect(
				service.updateAdminSettings({
					sandboxImage: 'custom-image',
					mcpServers: '[]',
				}),
			).rejects.toThrow(/sandboxImage.*mcpServers|mcpServers.*sandboxImage/);
		});

		it('should reject environment-managed fields on self-hosted', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);

			await expect(service.updateAdminSettings({ sandboxImage: 'custom-image' })).rejects.toThrow(
				UnprocessableRequestError,
			);
			await expect(service.updateAdminSettings({ mcpServers: '[]' })).rejects.toThrow(
				UnprocessableRequestError,
			);
			await service.updateAdminSettings(
				{ n8nSandboxServiceUrl: 'http://sandbox-api:8080' },
				connectionManager,
			);
			await expect(service.updateAdminSettings({ sandboxEnabled: true })).resolves.toBeDefined();
		});

		it('rejects model connection fields managed by the environment', async () => {
			globalConfig.instanceAi.modelApiKey = 'environment-key';

			await expect(
				service.updateAdminSettings({
					modelConnection: { type: 'openAiApi', data: { apiKey: 'database-key' } },
					modelName: 'gpt-5',
				}),
			).rejects.toThrow('Cannot update environment-managed fields: modelConnection');
			await expect(service.updateAdminSettings({ modelName: 'gpt-5' })).resolves.toBeDefined();

			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'openai/gpt-5');
			await expect(service.updateAdminSettings({ modelName: 'gpt-4' })).rejects.toThrow(
				'Cannot update environment-managed fields: modelName',
			);
		});

		it('rejects sandbox connection fields managed by the environment', async () => {
			Object.assign(globalConfig.instanceAi, {
				sandboxProvider: 'daytona',
				daytonaApiKey: 'environment-key',
			});
			service = createService();

			await expect(
				service.updateAdminSettings({
					sandboxConnection: {
						type: 'daytonaApi',
						data: { apiUrl: 'https://daytona.example.com', apiKey: 'database-key' },
					},
				}),
			).rejects.toThrow('Cannot update environment-managed fields: sandboxConnection');
			await expect(service.updateAdminSettings({ sandboxEnabled: true })).resolves.toBeDefined();
		});

		it('rejects search decisions managed by the environment', async () => {
			globalConfig.instanceAi.braveSearchApiKey = 'environment-key';

			await expect(service.updateAdminSettings({ searchDisabled: true })).rejects.toThrow(
				'Cannot update environment-managed fields: searchDisabled',
			);
			await expect(
				service.updateAdminSettings({
					searchConnection: { type: 'braveSearchApi', data: { apiKey: 'database-key' } },
				}),
			).rejects.toThrow('Cannot update environment-managed fields: searchConnection');
		});

		it('persists an explicit decision to disable web search and clears its assignment', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);

			const result = await service.updateAdminSettings({ searchDisabled: true });

			expect(result.searchDisabled).toBe(true);
			expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
				INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
				operationContext,
			);
			expect(persistedSettingsValue).toContain('"searchDisabled":true');
		});

		it('rejects disabling web search while configuring a search connection', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);

			await expect(
				service.updateAdminSettings({
					searchDisabled: true,
					searchConnection: { type: 'braveSearchApi', data: { apiKey: 'key' } },
				}),
			).rejects.toThrow('Cannot disable web search while configuring a search connection');
		});

		it('should store service credential selections as broker assignments', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			await service.updateAdminSettings(
				{ n8nSandboxServiceUrl: 'http://sandbox-api:8080' },
				connectionManager,
			);

			await service.updateAdminSettings({
				daytonaCredentialId: 'daytona-cred',
				n8nSandboxCredentialId: 'sandbox-cred',
				searchCredentialId: 'search-cred',
			});

			expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'instance-ai:sandbox:daytona' }),
				'daytona-cred',
				operationContext,
			);
			expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'instance-ai:sandbox:n8n' }),
				'sandbox-cred',
				operationContext,
			);
			expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'instance-ai:search' }),
				'search-cred',
				operationContext,
			);
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({ value: expect.not.stringContaining('CredentialId') }),
				['key'],
			);
		});

		it('should persist settings through the transaction context', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);

			await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(settingsRepository.upsertByKey).toHaveBeenCalledWith(
				'instanceAi.settings',
				expect.any(String),
				true,
				operationContext,
			);
		});

		it('should reject an n8n sandbox credential whose header name is not x-api-key', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			await service.updateAdminSettings(
				{ n8nSandboxServiceUrl: 'http://sandbox-api:8080' },
				connectionManager,
			);
			instanceCredentialBroker.readAssigned.mockResolvedValue({
				id: 'sandbox-cred',
				name: 'Sandbox header',
				type: 'httpHeaderAuth',
				data: { name: 'Authorization', value: 'secret' },
			});

			await expect(
				service.updateAdminSettings({ n8nSandboxCredentialId: 'sandbox-cred' }),
			).rejects.toThrow(/x-api-key/);
		});

		it('should accept an n8n sandbox credential with the x-api-key header', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			await service.updateAdminSettings(
				{ n8nSandboxServiceUrl: 'http://sandbox-api:8080' },
				connectionManager,
			);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
			instanceCredentialBroker.readAssigned.mockResolvedValue({
				id: 'sandbox-cred',
				name: 'Sandbox header',
				type: 'httpHeaderAuth',
				data: { name: 'X-Api-Key', value: 'secret' },
			});

			await expect(
				service.updateAdminSettings({ n8nSandboxCredentialId: 'sandbox-cred' }),
			).resolves.toBeDefined();
		});

		describe('connection payloads', () => {
			const adminUser = mock<User>({
				role: { scopes: [{ slug: 'credential:manageInstance' }] },
			});
			const memberUser = mock<User>({ role: { scopes: [] } });

			beforeEach(() => {
				aiService.isProxyEnabled.mockReturnValue(false);
				settingsRepository.upsert.mockResolvedValue(undefined as never);
			});

			it('should create and assign a credential for a new connection', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);
				credentialsService.createInstanceCredential.mockResolvedValue({ id: 'new-cred' } as never);

				await service.updateAdminSettings(
					{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
					adminUser,
				);

				expect(credentialsService.createInstanceCredential).toHaveBeenCalledWith(
					expect.objectContaining({
						type: 'openAiApi',
						usageScope: 'instance',
						name: 'n8n Assistant model',
					}),
					adminUser,
					operationContext,
					{
						skipExternalHooks: true,
						encryptedData: expect.objectContaining({ data: 'encrypted', type: 'openAiApi' }),
					},
				);
				expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:model' }),
					'new-cred',
					operationContext,
				);
			});

			it('should record a new connection in the audit log under the admin after the commit', async () => {
				const order: string[] = [];
				dbLockService.withLockContext.mockImplementation(async (_lockId, fn) => {
					const result = await fn(operationContext);
					order.push('commit');
					return result;
				});
				eventService.emit.mockImplementation((eventName) => {
					order.push(eventName);
					return true;
				});
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);
				credentialsService.createInstanceCredential.mockResolvedValue({
					id: 'new-cred',
					name: 'n8n Assistant model',
					type: 'openAiApi',
				} as never);
				credentialsOverwrites.supportsManagedAuth.mockReturnValue(false);
				credentialsOverwrites.usesManagedAuth.mockReturnValue(false);

				await service.updateAdminSettings(
					{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
					adminUser,
				);

				expect(credentialsOverwrites.usesManagedAuth).toHaveBeenCalledWith('openAiApi', {
					apiKey: 'k',
				});
				expect(eventService.emit).toHaveBeenCalledWith('credentials-created', {
					user: adminUser,
					credentialType: 'openAiApi',
					credentialId: 'new-cred',
					credentialName: 'n8n Assistant model',
					credentialDescriptionLength: 0,
					publicApi: false,
					isDynamic: false,
					usesExternalSecrets: false,
					jweEnabled: false,
					supportsManagedAuth: false,
					usesManagedAuth: false,
				});
				expect(order.indexOf('commit')).toBeLessThan(order.indexOf('credentials-created'));
			});

			it('should still save a new connection when its audit event fails', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);
				credentialsService.createInstanceCredential.mockResolvedValue({
					id: 'new-cred',
					name: 'n8n Assistant model',
					type: 'openAiApi',
				} as never);
				credentialsOverwrites.supportsManagedAuth.mockImplementation(() => {
					throw new Error('overwrites unavailable');
				});

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
						adminUser,
					),
				).resolves.toBeDefined();

				expect(credentialsService.createInstanceCredential).toHaveBeenCalled();
				expect(settingsRepository.upsertByKey).toHaveBeenCalled();
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to emit credentials-created for a provider connection',
					{ credentialId: 'new-cred', error: 'overwrites unavailable' },
				);
				expect(eventService.emit).toHaveBeenCalledWith(
					'assistant-settings-updated',
					expect.anything(),
				);
			});

			it('should not record a new connection when the update rolls back', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);
				credentialsService.createInstanceCredential.mockResolvedValue({
					id: 'new-cred',
					name: 'n8n Assistant model',
					type: 'openAiApi',
				} as never);
				settingsRepository.upsertByKey.mockRejectedValueOnce(new Error('write failed'));

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
						adminUser,
					),
				).rejects.toThrow('write failed');

				expect(eventService.emit).not.toHaveBeenCalledWith(
					'credentials-created',
					expect.anything(),
				);
			});

			it('should not record a created credential when it updates the current one', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'cred-1',
					name: 'n8n Assistant model',
					type: 'openAiApi',
					data: { apiKey: 'k2' },
				});

				await service.updateAdminSettings(
					{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k2' } }, modelName: 'gpt-5' },
					adminUser,
				);

				expect(eventService.emit).not.toHaveBeenCalledWith(
					'credentials-created',
					expect.anything(),
				);
			});

			it('should run external credential hooks before the locked transaction starts', async () => {
				const order: string[] = [];
				credentialsService.runInstanceCredentialHooks.mockImplementation(async () => {
					order.push('hooks');
					return {
						id: '',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: 'encrypted',
					} as never;
				});
				dbLockService.withLockContext.mockImplementation(async (_lockId, fn) => {
					order.push('transaction');
					return await fn(operationContext);
				});
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);
				credentialsService.createInstanceCredential.mockResolvedValue({ id: 'new-cred' } as never);

				await service.updateAdminSettings(
					{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
					adminUser,
				);

				expect(order.slice(0, 2)).toEqual(['hooks', 'transaction']);
				expect(credentialsService.runInstanceCredentialHooks).toHaveBeenCalledWith('create', {
					id: null,
					name: 'n8n Assistant model',
					type: 'openAiApi',
					data: { apiKey: 'k' },
				});
			});

			it('should run the update hook when the connection targets the current credential', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'cred-1',
					name: 'n8n Assistant model',
					type: 'openAiApi',
					data: { apiKey: 'k2' },
				});

				await service.updateAdminSettings(
					{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k2' } }, modelName: 'gpt-5' },
					adminUser,
				);

				expect(credentialsService.runInstanceCredentialHooks).toHaveBeenCalledWith('update', {
					id: 'cred-1',
					name: 'n8n Assistant model',
					type: 'openAiApi',
					data: { apiKey: 'k2' },
				});
			});

			it('should unredact updates before running credential hooks', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'cred-1',
					name: 'n8n Assistant model',
					type: 'openAiApi',
					data: { apiKey: 'saved-key' },
				});
				credentialsService.unredact.mockReturnValue({ apiKey: 'saved-key' });

				await service.updateAdminSettings(
					{
						modelConnection: { type: 'openAiApi', data: { apiKey: '__redacted__' } },
						modelName: 'gpt-5',
					},
					adminUser,
				);

				expect(credentialsService.unredact).toHaveBeenCalledWith(
					{ apiKey: '__redacted__' },
					{ apiKey: 'saved-key' },
					expect.any(Array),
				);
				expect(credentialsService.runInstanceCredentialHooks).toHaveBeenCalledWith(
					'update',
					expect.objectContaining({ data: { apiKey: 'saved-key' } }),
				);
			});

			it('should reject when the assigned connection changes while its hook runs', async () => {
				instanceCredentialBroker.readAssigned
					.mockResolvedValueOnce({
						id: 'cred-1',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'k1' },
					})
					.mockResolvedValueOnce({
						id: 'cred-2',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'k2' },
					});

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k3' } }, modelName: 'gpt-5' },
						adminUser,
					),
				).rejects.toThrow('Provider connection changed; retry');
				expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
			});

			it('should reject when the assigned connection is renamed while its hook runs', async () => {
				instanceCredentialBroker.readAssigned
					.mockResolvedValueOnce({
						id: 'cred-1',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'saved-key' },
					})
					.mockResolvedValueOnce({
						id: 'cred-1',
						name: 'Renamed model',
						type: 'openAiApi',
						data: { apiKey: 'saved-key' },
					});

				await expect(
					service.updateAdminSettings(
						{
							modelConnection: { type: 'openAiApi', data: { apiKey: 'next-key' } },
							modelName: 'gpt-5',
						},
						adminUser,
					),
				).rejects.toThrow('Provider connection changed; retry');
				expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
			});

			it('should reject when the assigned connection data changes while its hook runs', async () => {
				instanceCredentialBroker.readAssigned
					.mockResolvedValueOnce({
						id: 'cred-1',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'old-key' },
					})
					.mockResolvedValueOnce({
						id: 'cred-1',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'new-key' },
					});
				credentialsService.unredact.mockReturnValue({ apiKey: 'old-key' });

				await expect(
					service.updateAdminSettings(
						{
							modelConnection: { type: 'openAiApi', data: { apiKey: '__redacted__' } },
							modelName: 'gpt-5',
						},
						adminUser,
					),
				).rejects.toThrow('Provider connection changed; retry');
				expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
			});

			it('should reject without starting a transaction when its external hook fails', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);
				credentialsService.createInstanceCredential.mockResolvedValue({ id: 'new-cred' } as never);
				credentialsService.runInstanceCredentialHooks.mockRejectedValue(new Error('hook failed'));

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
						adminUser,
					),
				).rejects.toThrow('hook failed');
				expect(dbLockService.withLockContext).not.toHaveBeenCalled();
			});

			it('should update the existing credential in place when the type is unchanged', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'cred-1',
					name: 'n8n Assistant model',
					type: 'openAiApi',
					data: { apiKey: 'k2' },
				});
				await service.updateAdminSettings(
					{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k2' } }, modelName: 'gpt-5' },
					adminUser,
				);

				expect(credentialsService.updateInstanceCredential).toHaveBeenCalledWith(
					adminUser,
					'cred-1',
					{
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'k2' },
					},
					operationContext,
					{
						skipExternalHooks: true,
						encryptedData: expect.objectContaining({ data: 'encrypted', type: 'openAiApi' }),
					},
				);
				expect(credentialsService.createInstanceCredential).not.toHaveBeenCalled();
				expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:model' }),
					'cred-1',
					operationContext,
				);
			});

			it('should replace the assignment without deleting the reusable old credential', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'old-cred',
					name: 'n8n Assistant model',
					type: 'openAiApi',
					data: { apiKey: 'k' },
				});
				credentialsService.createInstanceCredential.mockResolvedValue({ id: 'new-cred' } as never);

				await service.updateAdminSettings(
					{
						modelConnection: { type: 'anthropicApi', data: { apiKey: 'k' } },
						modelName: 'claude-sonnet-5',
					},
					adminUser,
				);

				expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:model' }),
					'new-cred',
					operationContext,
				);
			});

			it('should switch the sandbox provider and clear the other slot', async () => {
				instanceCredentialBroker.readAssigned.mockImplementation(async (policy) =>
					policy.id === 'instance-ai:sandbox:n8n'
						? { id: 'old-n8n', name: 'n8n Assistant sandbox', type: 'httpHeaderAuth', data: {} }
						: null,
				);
				instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
					policy.id === 'instance-ai:sandbox:n8n' ? 'old-n8n' : null,
				);
				credentialsService.createInstanceCredential.mockResolvedValue({
					id: 'new-daytona',
				} as never);

				const result = await service.updateAdminSettings(
					{
						sandboxConnection: {
							type: 'daytonaApi',
							data: { apiUrl: 'https://daytona.example.com', apiKey: 'k' },
						},
					},
					adminUser,
				);

				expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:sandbox:daytona' }),
					'new-daytona',
					operationContext,
				);
				expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:sandbox:n8n' }),
					operationContext,
				);
				expect(result).toMatchObject({ sandboxEnabled: true, sandboxProvider: 'daytona' });
				expect(persistedSettingsValue).toContain('"sandboxEnabled":true');
			});

			it('should restore the environment sandbox provider when the connection is cleared', async () => {
				credentialsService.createInstanceCredential.mockResolvedValue({
					id: 'daytona-cred',
				} as never);
				await service.updateAdminSettings(
					{ n8nSandboxServiceUrl: 'http://sandbox-api:8080' },
					connectionManager,
				);

				await service.updateAdminSettings(
					{
						sandboxConnection: {
							type: 'daytonaApi',
							data: { apiUrl: 'https://daytona.example.com', apiKey: 'k' },
						},
					},
					adminUser,
				);
				const result = await service.updateAdminSettings({ sandboxConnection: null }, adminUser);

				expect(result.sandboxProvider).toBe('n8n-sandbox');
				expect(settingsRepository.upsert).toHaveBeenLastCalledWith(
					expect.objectContaining({ value: expect.not.stringContaining('sandboxProvider') }),
					['key'],
				);
			});

			it('should clear the provider override when the remaining sandbox slot is cleared', async () => {
				instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
					policy.id === 'instance-ai:sandbox:daytona' ? 'daytona-cred' : null,
				);
				await service.updateAdminSettings({ sandboxProvider: 'daytona' });

				await service.updateAdminSettings({ daytonaCredentialId: null });

				expect(settingsRepository.upsert).toHaveBeenLastCalledWith(
					expect.objectContaining({ value: expect.not.stringContaining('sandboxProvider') }),
					['key'],
				);
			});

			it('should reject an n8n sandbox connection with a wrong header name', async () => {
				await expect(
					service.updateAdminSettings(
						{
							sandboxConnection: {
								type: 'httpHeaderAuth',
								data: { name: 'Authorization', value: 'k' },
							},
						},
						adminUser,
					),
				).rejects.toThrow(/x-api-key/);
				expect(credentialsService.createInstanceCredential).not.toHaveBeenCalled();
			});

			it('should clear a connection without resolving or deleting the released credential', async () => {
				instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
					policy.id === 'instance-ai:search' ? 'old-search' : null,
				);

				await service.updateAdminSettings({ searchConnection: null }, adminUser);

				expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:search' }),
					operationContext,
				);
				// The clear path never decrypts the outgoing credential.
				expect(instanceCredentialBroker.readAssigned).not.toHaveBeenCalled();
			});

			it('should clear a connection even when the current assignment cannot be resolved', async () => {
				instanceCredentialBroker.readAssigned.mockRejectedValue(
					new UnprocessableRequestError('not valid for instance credential use'),
				);
				instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
					policy.id === 'instance-ai:model' ? 'legacy-model-cred' : null,
				);

				await expect(
					service.updateAdminSettings({ modelConnection: null }, adminUser),
				).resolves.toBeDefined();
				expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:model' }),
					operationContext,
				);
			});

			it('should replace an unresolvable legacy assignment with a new credential', async () => {
				instanceCredentialBroker.readAssigned
					.mockRejectedValueOnce(new UnprocessableRequestError('not valid'))
					.mockRejectedValueOnce(new UnprocessableRequestError('not valid'))
					.mockResolvedValue({
						id: 'new-cred',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'k' },
					});
				instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
					policy.id === 'instance-ai:model' ? 'legacy-model-cred' : null,
				);
				credentialsService.createInstanceCredential.mockResolvedValue({ id: 'new-cred' } as never);

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
						adminUser,
					),
				).resolves.toBeDefined();
				expect(credentialsService.createInstanceCredential).toHaveBeenCalled();
				expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
			});

			it('should clear both sandbox slots when the sandbox connection is cleared', async () => {
				instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
					policy.id === 'instance-ai:sandbox:daytona'
						? 'old-daytona'
						: policy.id === 'instance-ai:sandbox:n8n'
							? 'old-n8n'
							: null,
				);

				await service.updateAdminSettings({ sandboxConnection: null }, adminUser);

				expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:sandbox:daytona' }),
					operationContext,
				);
				expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:sandbox:n8n' }),
					operationContext,
				);
				expect(instanceCredentialBroker.readAssigned).not.toHaveBeenCalled();
			});

			it('should reject an inline model connection whose saved data fails validation', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValueOnce(null).mockResolvedValue({
					id: 'new-cred',
					name: 'n8n Assistant model',
					type: 'anthropicApi',
					data: {},
				});
				credentialsService.createInstanceCredential.mockResolvedValue({ id: 'new-cred' } as never);

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'anthropicApi', data: {} }, modelName: 'claude-x' },
						adminUser,
					),
				).rejects.toThrow('The field "apiKey" or "url" is required');
				expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
				expect(credentialsService.runInstanceCredentialHooks).not.toHaveBeenCalled();
			});

			it('should reject an inline model connection without a model name before writing', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);
				credentialsService.createInstanceCredential.mockResolvedValue({ id: 'new-cred' } as never);

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } } },
						adminUser,
					),
				).rejects.toThrow('modelName must be set together with modelCredentialId');
				expect(credentialsService.createInstanceCredential).not.toHaveBeenCalled();
				expect(instanceCredentialBroker.assignForUse).not.toHaveBeenCalled();
				expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
				expect(credentialsService.runInstanceCredentialHooks).not.toHaveBeenCalled();
			});

			it('should reject clearing the model name before running connection hooks', async () => {
				await service.updateAdminSettings({ modelCredentialId: 'cred-1', modelName: 'gpt-5' });
				credentialsService.runInstanceCredentialHooks.mockClear();

				await expect(
					service.updateAdminSettings(
						{
							modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } },
							modelName: null,
						},
						adminUser,
					),
				).rejects.toThrow('modelName must be set together with modelCredentialId');
				expect(credentialsService.runInstanceCredentialHooks).not.toHaveBeenCalled();
			});

			it('should validate sandbox settings before running connection hooks', async () => {
				globalConfig.instanceAi.sandboxEnabled = true;
				globalConfig.instanceAi.n8nSandboxServiceUrl = '';
				service = createService();

				await expect(
					service.updateAdminSettings(
						{
							modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } },
							modelName: 'gpt-5',
							sandboxProvider: 'n8n-sandbox',
						},
						adminUser,
					),
				).rejects.toThrow(/N8N_SANDBOX_SERVICE_URL/);
				expect(credentialsService.runInstanceCredentialHooks).not.toHaveBeenCalled();
			});

			it('should allow selecting existing credential ids without the manage scope', async () => {
				await expect(
					service.updateAdminSettings({ searchCredentialId: 'search-cred' }, memberUser),
				).resolves.toBeDefined();
				expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:search' }),
					'search-cred',
					operationContext,
				);
			});

			it('should reject connection payloads without the provider connection scope', async () => {
				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
						memberUser,
					),
				).rejects.toThrow('You do not have permission to manage provider connections');
			});

			it('should need the provider connection scope to change the sandbox service URL', async () => {
				const n8nSandboxServiceUrl = 'https://sandbox.example.com';
				await expect(
					service.updateAdminSettings({ n8nSandboxServiceUrl }, memberUser),
				).rejects.toThrow('You do not have permission to manage provider connections');

				// The saved URL can be sent again, as the wizard does with an existing credential
				await service.updateAdminSettings({ n8nSandboxServiceUrl }, adminUser);
				await expect(
					service.updateAdminSettings({ n8nSandboxServiceUrl }, memberUser),
				).resolves.toBeDefined();
			});

			it('should reject connection payloads on cloud deployments', async () => {
				globalConfig.deployment.type = 'cloud';

				for (const update of [
					{
						modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } },
						modelName: 'gpt-5',
					},
					{
						sandboxConnection: {
							type: 'daytonaApi',
							data: { apiUrl: 'https://daytona.example.com', apiKey: 'k' },
						},
					},
					{ searchConnection: { type: 'braveSearchApi', data: { apiKey: 'k' } } },
				] as const) {
					await expect(service.updateAdminSettings(update, adminUser)).rejects.toThrow(
						UnprocessableRequestError,
					);
				}
				expect(credentialsService.runInstanceCredentialHooks).not.toHaveBeenCalled();
			});

			it('should keep model, Daytona, and search connections proxy-managed', async () => {
				aiService.isProxyEnabled.mockReturnValue(true);

				for (const update of [
					{
						modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } },
						modelName: 'gpt-5',
					},
					{ daytonaCredentialId: 'daytona-cred' },
					{
						sandboxConnection: {
							type: 'daytonaApi',
							data: { apiUrl: 'https://daytona.example.com', apiKey: 'k' },
						},
					},
					{ searchConnection: { type: 'braveSearchApi', data: { apiKey: 'k' } } },
				] as const) {
					await expect(service.updateAdminSettings(update, adminUser)).rejects.toThrow(
						UnprocessableRequestError,
					);
				}
				expect(credentialsService.runInstanceCredentialHooks).not.toHaveBeenCalled();
			});

			it('should clear the inactive Daytona slot when selecting n8n Sandbox behind the proxy', async () => {
				aiService.isProxyEnabled.mockReturnValue(true);
				globalConfig.instanceAi.n8nSandboxServiceUrl = 'http://sandbox-api:8080';
				service = createService();

				await expect(
					service.updateAdminSettings({
						daytonaCredentialId: null,
						n8nSandboxCredentialId: 'sandbox-cred',
						sandboxProvider: 'n8n-sandbox',
					}),
				).resolves.toMatchObject({
					daytonaCredentialId: null,
					n8nSandboxCredentialId: 'sandbox-cred',
					sandboxProvider: 'n8n-sandbox',
				});
				expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:sandbox:daytona' }),
					operationContext,
				);
				expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'instance-ai:sandbox:n8n' }),
					'sandbox-cred',
					operationContext,
				);
			});

			it('should accept n8n Sandbox connections on proxy deployments', async () => {
				aiService.isProxyEnabled.mockReturnValue(true);
				globalConfig.instanceAi.n8nSandboxServiceUrl = 'http://sandbox-api:8080';
				service = createService();
				credentialsService.createInstanceCredential.mockResolvedValue({
					id: 'sandbox-cred',
				} as never);

				await expect(
					service.updateAdminSettings(
						{
							sandboxConnection: {
								type: 'httpHeaderAuth',
								data: { name: 'x-api-key', value: 'k' },
							},
						},
						adminUser,
					),
				).resolves.toMatchObject({ sandboxProvider: 'n8n-sandbox' });
			});

			it('should reject a connection payload combined with a credential id', async () => {
				await expect(
					service.updateAdminSettings(
						{
							modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } },
							modelCredentialId: 'cred-1',
							modelName: 'gpt-5',
						},
						adminUser,
					),
				).rejects.toThrow(/Cannot combine/);
			});

			it('should reject an unsupported connection type', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue(null);

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'slackApi', data: {} }, modelName: 'gpt-5' },
						adminUser,
					),
				).rejects.toThrow(/not supported/);
			});

			describe('with a target connection', () => {
				const savedConnection = {
					id: 'cred-2',
					name: 'EU production',
					type: 'openAiApi',
					data: { apiKey: 'saved-key' },
				};
				const savedSettings = () => JSON.parse(persistedSettingsValue ?? '{}');

				beforeEach(() => {
					persistedSettingsValue = JSON.stringify({ modelName: 'gpt-5' });
					instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-1');
					instanceCredentialBroker.readAssigned.mockResolvedValue({
						id: 'cred-1',
						name: 'n8n Assistant model',
						type: 'openAiApi',
						data: { apiKey: 'first-key' },
					});
					instanceCredentialBroker.readAvailable.mockResolvedValue(savedConnection);
					credentialsService.createInstanceCredential.mockResolvedValue({ id: 'cred-3' } as never);
				});

				it('creates a second connection of the type in use and puts it in use', async () => {
					await service.updateAdminSettings(
						{
							modelConnection: { id: null, type: 'openAiApi', data: { apiKey: '__redacted__' } },
							modelName: 'gpt-6',
						},
						adminUser,
					);

					expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
					// A new connection takes no value from the connection in use
					expect(credentialsService.unredact).not.toHaveBeenCalled();
					expect(credentialsService.createInstanceCredential).toHaveBeenCalledWith(
						expect.objectContaining({
							name: 'n8n Assistant model',
							type: 'openAiApi',
							data: { apiKey: '__redacted__' },
						}),
						adminUser,
						operationContext,
						expect.anything(),
					);
					expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
						expect.objectContaining({ id: 'instance-ai:model' }),
						'cred-3',
						operationContext,
					);
					expect(savedSettings()).toMatchObject({
						modelName: 'gpt-6',
						modelByCredentialId: { 'cred-3': { modelName: 'gpt-6', modelApiFormat: 'auto' } },
					});
				});

				it('creates a named connection and keeps the connection in use', async () => {
					const response = await service.updateAdminSettings(
						{
							modelConnection: {
								id: null,
								name: 'US production',
								use: false,
								type: 'openAiApi',
								data: { apiKey: 'k' },
							},
							modelName: 'gpt-6',
							modelApiFormat: 'responses',
						},
						adminUser,
					);

					expect(credentialsService.createInstanceCredential).toHaveBeenCalledWith(
						expect.objectContaining({ name: 'US production', type: 'openAiApi' }),
						adminUser,
						operationContext,
						expect.anything(),
					);
					expect(instanceCredentialBroker.assignForUse).not.toHaveBeenCalled();
					expect(response).toMatchObject({ modelCredentialId: 'cred-1', modelName: 'gpt-5' });
					expect(savedSettings()).toMatchObject({
						modelName: 'gpt-5',
						modelByCredentialId: {
							'cred-3': { modelName: 'gpt-6', modelApiFormat: 'responses' },
						},
					});
					expect(savedSettings().modelApiFormat).toBeUndefined();
				});

				it('updates and renames a connection that is not in use, without a switch', async () => {
					credentialsService.unredact.mockReturnValue({ apiKey: 'saved-key' });

					const response = await service.updateAdminSettings(
						{
							modelConnection: {
								id: 'cred-2',
								name: 'EU staging',
								use: false,
								type: 'openAiApi',
								data: { apiKey: '__redacted__' },
							},
							modelName: 'gpt-6',
						},
						adminUser,
					);

					expect(credentialsService.unredact).toHaveBeenCalledWith(
						{ apiKey: '__redacted__' },
						{ apiKey: 'saved-key' },
						expect.any(Array),
					);
					expect(credentialsService.updateInstanceCredential).toHaveBeenCalledWith(
						adminUser,
						'cred-2',
						expect.objectContaining({ name: 'EU staging', type: 'openAiApi' }),
						operationContext,
						expect.anything(),
					);
					expect(credentialsService.createInstanceCredential).not.toHaveBeenCalled();
					expect(instanceCredentialBroker.assignForUse).not.toHaveBeenCalled();
					expect(response).toMatchObject({ modelCredentialId: 'cred-1', modelName: 'gpt-5' });
					expect(savedSettings()).toMatchObject({
						modelName: 'gpt-5',
						modelByCredentialId: { 'cred-2': { modelName: 'gpt-6', modelApiFormat: 'auto' } },
					});
				});

				it('keeps the model record of a connection on an update without a model', async () => {
					const record = { modelName: 'gpt-6', modelApiFormat: 'chat' };
					persistedSettingsValue = JSON.stringify({
						modelName: 'gpt-5',
						modelByCredentialId: { 'cred-2': record },
					});

					await service.updateAdminSettings(
						{
							modelConnection: {
								id: 'cred-2',
								use: false,
								type: 'openAiApi',
								data: { apiKey: 'k' },
							},
						},
						adminUser,
					);

					expect(savedSettings().modelByCredentialId['cred-2']).toEqual(record);
				});

				it('changes the model of the instance when the saved connection is the one in use', async () => {
					instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-2');
					instanceCredentialBroker.readAssigned.mockResolvedValue(savedConnection);

					const response = await service.updateAdminSettings(
						{
							modelConnection: {
								id: 'cred-2',
								use: false,
								type: 'openAiApi',
								data: { apiKey: 'k' },
							},
							modelName: 'gpt-6',
						},
						adminUser,
					);

					expect(response).toMatchObject({ modelCredentialId: 'cred-2', modelName: 'gpt-6' });
					expect(savedSettings()).toMatchObject({
						modelName: 'gpt-6',
						modelByCredentialId: { 'cred-2': { modelName: 'gpt-6', modelApiFormat: 'auto' } },
					});
				});

				it('records the model of the connection in use before a switch to another connection', async () => {
					await service.updateAdminSettings(
						{ modelCredentialId: 'cred-2', modelName: 'gpt-6', modelApiFormat: 'chat' },
						adminUser,
					);

					expect(savedSettings()).toMatchObject({
						modelName: 'gpt-6',
						modelApiFormat: 'chat',
						modelByCredentialId: {
							// The first connection is from before the records existed
							'cred-1': { modelName: 'gpt-5', modelApiFormat: 'auto' },
							'cred-2': { modelName: 'gpt-6', modelApiFormat: 'chat' },
						},
					});
				});

				it('takes the model that a connection ran last on a switch without a model', async () => {
					persistedSettingsValue = JSON.stringify({
						modelName: 'gpt-5',
						modelByCredentialId: { 'cred-2': { modelName: 'gpt-6', modelApiFormat: 'chat' } },
					});

					const response = await service.updateAdminSettings(
						{ modelCredentialId: 'cred-2' },
						adminUser,
					);

					expect(response).toMatchObject({ modelCredentialId: 'cred-2', modelName: 'gpt-6' });
					expect(savedSettings()).toMatchObject({ modelName: 'gpt-6', modelApiFormat: 'chat' });
				});

				it('rejects a save without a switch that names no target', async () => {
					await expect(
						service.updateAdminSettings(
							{
								modelConnection: { use: false, type: 'openAiApi', data: { apiKey: 'k' } },
								modelName: 'gpt-6',
							},
							adminUser,
						),
					).rejects.toThrow(UnprocessableRequestError);
					expect(credentialsService.createInstanceCredential).not.toHaveBeenCalled();
					expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
				});

				it('rejects a target of another connection type', async () => {
					await expect(
						service.updateAdminSettings(
							{
								modelConnection: { id: 'cred-2', type: 'anthropicApi', data: { apiKey: 'k' } },
								modelName: 'claude-x',
							},
							adminUser,
						),
					).rejects.toThrow('Provider connection type cannot be changed');
					expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
				});

				it('rejects when the target connection changes while its hook runs', async () => {
					instanceCredentialBroker.readAvailable
						.mockResolvedValueOnce(savedConnection)
						.mockResolvedValueOnce({ ...savedConnection, data: { apiKey: 'other-key' } });

					await expect(
						service.updateAdminSettings(
							{
								modelConnection: {
									id: 'cred-2',
									use: false,
									type: 'openAiApi',
									data: { apiKey: 'k' },
								},
								modelName: 'gpt-6',
							},
							adminUser,
						),
					).rejects.toThrow('Provider connection changed; retry');
					expect(credentialsService.updateInstanceCredential).not.toHaveBeenCalled();
				});
			});

			it('should stop when the current connection cannot be resolved', async () => {
				instanceCredentialBroker.readAssigned.mockRejectedValue(new Error('database unavailable'));

				await expect(
					service.updateAdminSettings(
						{ modelConnection: { type: 'openAiApi', data: { apiKey: 'k' } }, modelName: 'gpt-5' },
						adminUser,
					),
				).rejects.toThrow('database unavailable');
				expect(credentialsService.createInstanceCredential).not.toHaveBeenCalled();
			});

			it('should reject incomplete Daytona credentials', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'daytona-cred',
					name: 'n8n Assistant sandbox',
					type: 'daytonaApi',
					data: { apiUrl: 'https://daytona.example.com', apiKey: ' ' },
				});

				await expect(
					service.updateAdminSettings({
						daytonaCredentialId: 'daytona-cred',
						sandboxProvider: 'daytona',
					}),
				).rejects.toThrow(/apiKey/);
			});

			it('should reject invalid SearXNG URLs', async () => {
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'search-cred',
					name: 'n8n Assistant web search',
					type: 'searXngApi',
					data: { apiUrl: 'not-a-url' },
				});

				await expect(
					service.updateAdminSettings({ searchCredentialId: 'search-cred' }),
				).rejects.toThrow(/valid HTTP URL/);
			});
		});

		it('should reject n8n sandbox selection without a service URL', async () => {
			globalConfig.instanceAi.sandboxEnabled = true;
			globalConfig.instanceAi.n8nSandboxServiceUrl = '';
			service = createService();

			await expect(
				service.updateAdminSettings({
					n8nSandboxCredentialId: 'sandbox-cred',
					sandboxProvider: 'n8n-sandbox',
				}),
			).rejects.toThrow(/N8N_SANDBOX_SERVICE_URL/);
		});

		it('should not offer Ollama credentials to the unsupported runtime', () => {
			expect(INSTANCE_AI_MODEL_CREDENTIAL_POLICY.credentialTypes).not.toContain('ollamaApi');
		});

		it.each([
			['model', INSTANCE_AI_MODEL_CREDENTIAL_POLICY, { type: 'openAiApi', data: {} }, /apiKey/],
			[
				'Daytona',
				INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY,
				{ type: 'daytonaApi', data: { apiUrl: 'https://daytona.example.com' } },
				/apiKey/,
			],
			[
				'n8n Sandbox',
				INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
				{ type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'k' } },
				/x-api-key/,
			],
			[
				'search',
				INSTANCE_AI_SEARCH_CREDENTIAL_POLICY,
				{ type: 'braveSearchApi', data: {} },
				/apiKey/,
			],
		] as const)(
			'should expose PATCH validation for %s connections',
			(_name, policy, credential, error) => {
				expect(() => policy.validate?.(credential)).toThrow(error);
			},
		);

		it('should clear a service credential assignment', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);

			await service.updateAdminSettings({ searchCredentialId: null });

			expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'instance-ai:search' }),
				operationContext,
			);
		});

		it('should reject env-managed fields even when proxy is enabled', async () => {
			aiService.isProxyEnabled.mockReturnValue(true);

			await expect(service.updateAdminSettings({ mcpServers: '[]' })).rejects.toThrow(
				UnprocessableRequestError,
			);
		});

		it('should allow sandbox provider updates when proxy routing is enabled', async () => {
			aiService.isProxyEnabled.mockReturnValue(true);

			await expect(
				service.updateAdminSettings({ sandboxProvider: 'daytona' }),
			).resolves.toMatchObject({ sandboxProvider: 'daytona' });
		});

		it('should honor persisted sandbox providers when proxy routing is enabled', async () => {
			aiService.isProxyEnabled.mockReturnValue(true);
			settingsRepository.findByKey.mockResolvedValueOnce({
				key: 'instanceAi.settings',
				value: JSON.stringify({ sandboxProvider: 'n8n-sandbox' }),
				loadOnStartup: true,
			} as never);

			await service.loadFromDb();

			await expect(service.getAdminSettings()).resolves.toMatchObject({
				sandboxProvider: 'n8n-sandbox',
			});
		});

		it('should keep the selected sandbox provider when proxy routing activates', () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			expect(service.getSandboxStatus().provider).toBe('n8n-sandbox');

			aiService.isProxyEnabled.mockReturnValue(true);
			expect(service.getSandboxStatus().provider).toBe('n8n-sandbox');
		});

		it('should persist a sandbox provider override on self-hosted', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
			globalConfig.instanceAi.sandboxProvider = 'n8n-sandbox';

			await expect(
				service.updateAdminSettings({ sandboxProvider: 'daytona' }),
			).resolves.toMatchObject({ sandboxProvider: 'daytona' });
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({ value: expect.stringContaining('"sandboxProvider":"daytona"') }),
				['key'],
			);
		});

		it('should allow the enable toggle and permissions', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);

			await expect(service.updateAdminSettings({ enabled: true })).resolves.toBeDefined();
			await expect(
				service.updateAdminSettings({ permissions: { createWorkflow: 'always_allow' } }),
			).resolves.toBeDefined();
		});

		it('should allow unrelated admin updates when existing n8n sandbox URL is missing', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
			globalConfig.instanceAi.sandboxEnabled = true;
			globalConfig.instanceAi.sandboxProvider = 'n8n-sandbox';
			globalConfig.instanceAi.n8nSandboxServiceUrl = '';

			await expect(
				service.updateAdminSettings({ browserUseEnabled: false }),
			).resolves.toMatchObject({
				browserUseEnabled: false,
			});
		});

		it('should expose workflow builder as unavailable when n8n sandbox URL is missing', () => {
			globalConfig.instanceAi.sandboxEnabled = true;
			globalConfig.instanceAi.sandboxProvider = 'n8n-sandbox';
			globalConfig.instanceAi.n8nSandboxServiceUrl = '';

			expect(service.getSandboxStatus()).toEqual({
				enabled: true,
				provider: 'n8n-sandbox',
				workflowBuilderAvailable: false,
				unavailableReason:
					'N8N_SANDBOX_SERVICE_URL is required when Instance AI sandbox provider is n8n-sandbox.',
			});
		});
	});

	describe('mcpAccessEnabled', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
		});

		it('defaults to true', async () => {
			expect((await service.getAdminSettings()).mcpAccessEnabled).toBe(true);
			expect(service.isMcpAccessEnabled()).toBe(true);
		});

		it('isMcpAccessEnabled reflects an update', async () => {
			await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(service.isMcpAccessEnabled()).toBe(false);
		});

		it('applies a persisted value when loading from the database', async () => {
			settingsRepository.findByKey.mockResolvedValue({
				key: 'instanceAi.settings',
				value: JSON.stringify({ mcpAccessEnabled: false }),
				loadOnStartup: true,
			} as never);

			await service.loadFromDb();

			expect(service.isMcpAccessEnabled()).toBe(false);
		});

		it('round-trips an update through getAdminSettings and persists it', async () => {
			const result = await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(result.mcpAccessEnabled).toBe(false);
			expect((await service.getAdminSettings()).mcpAccessEnabled).toBe(false);
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					value: expect.stringContaining('"mcpAccessEnabled":false'),
				}),
				['key'],
			);
		});

		it('merges an update with the latest persisted settings', async () => {
			settingsRepository.findByKey.mockResolvedValue({
				key: 'instanceAi.settings',
				value: JSON.stringify({ mcpAccessEnabled: false }),
				loadOnStartup: true,
			} as never);

			await service.updateAdminSettings({ permissions: { createWorkflow: 'always_allow' } });

			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					value: expect.stringContaining('"mcpAccessEnabled":false'),
				}),
				['key'],
			);
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					value: expect.stringContaining('"createWorkflow":"always_allow"'),
				}),
				['key'],
			);
		});

		it('does not apply an update when persistence fails', async () => {
			settingsRepository.upsert.mockRejectedValue(new Error('write failed'));

			await expect(service.updateAdminSettings({ mcpAccessEnabled: false })).rejects.toThrow(
				'write failed',
			);

			expect((await service.getAdminSettings()).mcpAccessEnabled).toBe(true);
		});

		it('returns a committed update without re-reading admin settings', async () => {
			const getAdminSettings = vi
				.spyOn(service, 'getAdminSettings')
				.mockRejectedValue(new Error('read failed'));

			await expect(service.updateAdminSettings({ mcpAccessEnabled: false })).resolves.toMatchObject(
				{
					mcpAccessEnabled: false,
				},
			);
			expect(getAdminSettings).not.toHaveBeenCalled();
			getAdminSettings.mockRestore();
		});
	});

	describe('enabled', () => {
		it('is on for a non-Enterprise plan when nothing is saved', async () => {
			await service.loadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(true);
			expect(service.isAgentEnabled()).toBe(true);
			expect((await service.getAdminSettings()).enabled).toBe(true);
		});

		it('is off on Enterprise without threads and saves nothing', async () => {
			license.isEnterprisePlan.mockReturnValue(true);

			await service.loadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(false);
			expect((await service.getAdminSettings()).enabled).toBe(false);
			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
		});

		it('saves enabled for Enterprise with threads and keeps it after the threads are gone', async () => {
			license.isEnterprisePlan.mockReturnValue(true);
			threadRepository.exists.mockResolvedValue(true);
			persistedSettingsValue = JSON.stringify({ mcpAccessEnabled: false });

			await service.loadFromDb();

			expect(jsonParse(persistedSettingsValue)).toEqual({
				mcpAccessEnabled: false,
				enabled: true,
			});
			expect(service.isInstanceAiEnabled()).toBe(true);

			threadRepository.exists.mockResolvedValue(false);
			service = createService();
			await service.loadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(true);
		});

		it('keeps the plan default and warns when the keep-on query fails', async () => {
			license.isEnterprisePlan.mockReturnValue(true);
			threadRepository.exists.mockRejectedValue(new Error('db down'));

			await expect(service.loadFromDb()).resolves.toBeUndefined();

			expect(service.isInstanceAiEnabled()).toBe(false);
			expect(logger.warn).toHaveBeenCalledWith('Failed to keep n8n Assistant on at startup', {
				error: 'db down',
			});
		});

		it('keeps the plan default when the keep-on transaction fails to commit', async () => {
			license.isEnterprisePlan.mockReturnValue(true);
			threadRepository.exists.mockResolvedValue(true);
			dbLockService.withLockContext.mockImplementation(async (_lockId, fn) => {
				await fn({});
				throw new Error('commit failed');
			});

			await service.loadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(false);
			expect(logger.warn).toHaveBeenCalledWith('Failed to keep n8n Assistant on at startup', {
				error: 'commit failed',
			});
		});

		it('does not overwrite a choice saved before it got the lock', async () => {
			license.isEnterprisePlan.mockReturnValue(true);
			threadRepository.exists.mockResolvedValue(true);
			settingsRepository.findByKeyInContext.mockResolvedValueOnce({
				key: 'instanceAi.settings',
				value: JSON.stringify({ enabled: false }),
				loadOnStartup: true,
			} as never);

			await service.loadFromDb();

			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
			expect(service.isInstanceAiEnabled()).toBe(false);
		});

		it('prefers the env var over a saved choice', async () => {
			globalConfig.instanceAi.enabled = true;
			persistedSettingsValue = JSON.stringify({ enabled: false });
			await service.loadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(true);
			expect((await service.getAdminSettings()).envManaged.enabled).toBe(true);

			globalConfig.instanceAi.enabled = false;
			persistedSettingsValue = JSON.stringify({ enabled: true });
			await service.reloadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(false);
		});

		it('prefers a saved choice over the plan when the env var is unset', async () => {
			license.isEnterprisePlan.mockReturnValue(true);
			persistedSettingsValue = JSON.stringify({ enabled: true });
			await service.loadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(true);
			expect((await service.getAdminSettings()).envManaged.enabled).toBe(false);
		});

		it('rejects a different value when the env var sets it and accepts the same one', async () => {
			globalConfig.instanceAi.enabled = false;

			await expect(service.updateAdminSettings({ enabled: true })).rejects.toThrow(
				'Cannot update environment-managed fields: enabled',
			);
			await expect(
				service.updateAdminSettings({ enabled: false, mcpAccessEnabled: false }),
			).resolves.toMatchObject({ enabled: false, mcpAccessEnabled: false });
			expect(jsonParse(persistedSettingsValue ?? '{}')).toEqual({
				mcpAccessEnabled: false,
				modelName: null,
			});
		});

		it('prefers the env var over the plan and saves nothing', async () => {
			license.isEnterprisePlan.mockReturnValue(true);
			threadRepository.exists.mockResolvedValue(true);
			globalConfig.instanceAi.enabled = false;

			await service.loadFromDb();

			expect(service.isInstanceAiEnabled()).toBe(false);
			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();

			globalConfig.instanceAi.enabled = true;

			expect(service.isInstanceAiEnabled()).toBe(true);
		});

		it('follows a plan change after load without a reload', async () => {
			await service.loadFromDb();

			license.isEnterprisePlan.mockReturnValue(true);

			expect(service.isInstanceAiEnabled()).toBe(false);
			expect(service.isAgentEnabled()).toBe(false);
		});

		it('does not save enabled when another setting is saved', async () => {
			await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(jsonParse(persistedSettingsValue ?? '{}')).not.toHaveProperty('enabled');

			license.isEnterprisePlan.mockReturnValue(true);

			expect(service.isInstanceAiEnabled()).toBe(false);
		});
	});

	describe('switches set by env vars', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			Object.assign(globalConfig.instanceAi, {
				sandboxEnabled: false,
				sandboxEgressEnabled: true,
				browserUseEnabled: true,
				cloudBrowserEnabled: true,
			});
		});

		it('ignores the saved sandbox egress value when the env var sets it', async () => {
			vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED', 'false');
			globalConfig.instanceAi.sandboxEgressEnabled = false;
			persistedSettingsValue = JSON.stringify({ sandboxEgressEnabled: true });

			await service.loadFromDb();
			const settings = await service.getAdminSettings();

			expect(settings.sandboxEgressEnabled).toBe(false);
			expect(settings.envManaged.sandboxEgressEnabled).toBe(true);
			await expect(service.updateAdminSettings({ sandboxEgressEnabled: true })).rejects.toThrow(
				'Cannot update environment-managed fields: sandboxEgressEnabled',
			);
		});

		it('saves the sandbox egress value that an admin picks when no env var sets it', async () => {
			const result = await service.updateAdminSettings({ sandboxEgressEnabled: false });

			expect(result.sandboxEgressEnabled).toBe(false);
			expect(result.envManaged.sandboxEgressEnabled).toBe(false);
			expect(jsonParse(persistedSettingsValue ?? '{}')).toMatchObject({
				sandboxEgressEnabled: false,
			});
		});

		it('ignores saved values for switches that an env var sets', async () => {
			vi.stubEnv('N8N_INSTANCE_AI_BROWSER_USE_ENABLED', 'true');
			vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_ENABLED', 'false');
			persistedSettingsValue = JSON.stringify({
				browserUseEnabled: false,
				sandboxEnabled: true,
				cloudBrowserEnabled: false,
			});

			await service.loadFromDb();
			const settings = await service.getAdminSettings();

			expect(settings.browserUseEnabled).toBe(true);
			expect(settings.sandboxEnabled).toBe(false);
			expect(settings.cloudBrowserEnabled).toBe(false);
			expect(settings.envManaged).toMatchObject({
				browserUseEnabled: true,
				sandboxEnabled: true,
				cloudBrowserEnabled: false,
			});
		});

		it.each(['yes', ' false', '"false"'])(
			'treats %j as unset, because config parsing ignores it',
			async (value) => {
				vi.stubEnv('N8N_INSTANCE_AI_BROWSER_USE_ENABLED', value);
				persistedSettingsValue = JSON.stringify({ browserUseEnabled: false });

				await service.loadFromDb();
				const settings = await service.getAdminSettings();

				expect(settings.browserUseEnabled).toBe(false);
				expect(settings.envManaged.browserUseEnabled).toBe(false);
			},
		);

		it('detects an env var set through its _FILE variant', async () => {
			const file = join(await mkdtemp(join(tmpdir(), 'instance-ai-env-')), 'value');
			await writeFile(file, 'false\n');
			vi.stubEnv('N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED_FILE', file);

			expect((await service.getAdminSettings()).envManaged.cloudBrowserEnabled).toBe(true);
		});

		it('treats a quoted _FILE value as unset, because config parsing ignores it', async () => {
			const file = join(await mkdtemp(join(tmpdir(), 'instance-ai-env-')), 'value');
			await writeFile(file, '"false"\n');
			vi.stubEnv('N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED_FILE', file);

			expect((await service.getAdminSettings()).envManaged.cloudBrowserEnabled).toBe(false);
		});

		it('rejects a different value for a switch that an env var sets', async () => {
			vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_ENABLED', 'false');

			await expect(service.updateAdminSettings({ sandboxEnabled: true })).rejects.toThrow(
				'Cannot update environment-managed fields: sandboxEnabled',
			);
			await expect(service.updateAdminSettings({ sandboxEnabled: false })).resolves.toMatchObject({
				sandboxEnabled: false,
			});
			expect(jsonParse(persistedSettingsValue ?? '{}')).not.toHaveProperty('sandboxEnabled');
		});

		it('lets the MCP access env var win over a saved value and refuses a change', async () => {
			vi.stubEnv('N8N_INSTANCE_AI_MCP_ACCESS_ENABLED', 'false');
			globalConfig.instanceAi.mcpAccessEnabled = false;
			persistedSettingsValue = JSON.stringify({ mcpAccessEnabled: true });

			await service.loadFromDb();

			expect(service.isMcpAccessEnabled()).toBe(false);
			expect((await service.getAdminSettings()).envManaged.mcpAccessEnabled).toBe(true);
			await expect(service.updateAdminSettings({ mcpAccessEnabled: true })).rejects.toThrow(
				'Cannot update environment-managed fields: mcpAccessEnabled',
			);
		});

		it('does not switch on a sandbox that an env var keeps off when a connection is assigned', async () => {
			vi.stubEnv('N8N_INSTANCE_AI_SANDBOX_ENABLED', 'false');
			await service.updateAdminSettings(
				{ n8nSandboxServiceUrl: 'http://sandbox-api:8080' },
				connectionManager,
			);

			const result = await service.updateAdminSettings({
				n8nSandboxCredentialId: 'sandbox-cred',
			});

			expect(result.sandboxEnabled).toBe(false);
			expect(jsonParse(persistedSettingsValue ?? '{}')).not.toHaveProperty('sandboxEnabled');
		});
	});

	describe('approval settings set by an env var', () => {
		const admin = mock<User>({ id: 'admin-1' });

		const createServiceWithEnvironmentPermissions = (permissions: string) => {
			globalConfig.instanceAi.permissions = permissions;
			service = createService();
		};

		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			globalConfig.instanceAi.browserUseEnabled = true;
		});

		it('wins over saved values and leaves the other saved values in place', async () => {
			createServiceWithEnvironmentPermissions('fetchUrl=blocked,mcpRead=blocked');
			persistedSettingsValue = JSON.stringify({
				permissions: { fetchUrl: 'always_allow', webSearch: 'always_allow' },
			});

			await service.loadFromDb();
			const settings = await service.getAdminSettings();

			expect(service.getPermissions()).toMatchObject({
				fetchUrl: 'blocked',
				webSearch: 'always_allow',
				mcpRead: 'blocked',
			});
			expect(service.getMcpToolPermissions().categories.read).toBe('blocked');
			expect(settings.permissions.fetchUrl).toBe('blocked');
			expect(settings.envManaged.permissions).toEqual(['fetchUrl', 'mcpRead']);
		});

		it('applies before anything is loaded or saved', () => {
			createServiceWithEnvironmentPermissions('webSearch=blocked');

			expect(service.getPermissions().webSearch).toBe('blocked');
		});

		it('blocks executeNode with runWorkflow, even when executeNode is saved as allowed', async () => {
			createServiceWithEnvironmentPermissions('runWorkflow=blocked');
			persistedSettingsValue = JSON.stringify({
				permissions: { runWorkflow: 'always_allow', executeNode: 'always_allow' },
			});

			await service.loadFromDb();

			expect(service.getPermissions()).toMatchObject({
				runWorkflow: 'blocked',
				executeNode: 'blocked',
			});
			expect((await service.getAdminSettings()).envManaged.permissions).toEqual([
				'runWorkflow',
				'executeNode',
			]);
		});

		it('keeps applying after an admin saves another approval setting', async () => {
			createServiceWithEnvironmentPermissions('fetchUrl=blocked');

			const result = await service.updateAdminSettings({
				permissions: { webSearch: 'always_allow' },
			});

			expect(result.permissions).toMatchObject({ fetchUrl: 'blocked', webSearch: 'always_allow' });
			expect(service.getPermissions().fetchUrl).toBe('blocked');
			expect(
				jsonParse<{ permissions: object }>(persistedSettingsValue ?? '{}').permissions,
			).toEqual({ ...DEFAULT_INSTANCE_AI_PERMISSIONS, webSearch: 'always_allow' });
		});

		it('rejects a different value for an approval setting that the env var sets', async () => {
			createServiceWithEnvironmentPermissions('fetchUrl=blocked,mcpRead=blocked');

			await expect(
				service.updateAdminSettings({
					permissions: { fetchUrl: 'always_allow', mcpRead: 'always_allow', webSearch: 'blocked' },
				}),
			).rejects.toThrow(
				'Cannot update environment-managed fields: permissions.fetchUrl, permissions.mcpRead',
			);
			expect(persistedSettingsValue).toBeUndefined();
		});

		it('accepts the value that the env var sets and does not save it', async () => {
			createServiceWithEnvironmentPermissions('fetchUrl=blocked');

			await service.updateAdminSettings({ permissions: { fetchUrl: 'blocked' } });

			expect(jsonParse(persistedSettingsValue ?? '{}')).toEqual({ modelName: null });
		});

		it('does not record a change of an approval setting that the env var sets', async () => {
			createServiceWithEnvironmentPermissions('fetchUrl=blocked');
			persistedSettingsValue = JSON.stringify({
				permissions: {
					...DEFAULT_INSTANCE_AI_PERMISSIONS,
					fetchUrl: 'always_allow',
					webSearch: 'always_allow',
				},
			});
			await service.loadFromDb();

			await service.updateAdminSettings({ browserUseEnabled: false }, admin);

			expect(eventService.emit).toHaveBeenCalledWith('assistant-admin-settings-saved', {
				user: expect.objectContaining({ id: 'admin-1' }),
				settingsChanged: { browserUseEnabled: { from: true, to: false } },
				connectionsUpdated: [],
			});
		});

		it('logs the pairs it ignores', async () => {
			createServiceWithEnvironmentPermissions(
				'fetchUrl=deny,webSearch=blocked,runWorkflows=blocked',
			);

			await service.loadFromDb();

			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringMatching(
					/^Ignoring N8N_INSTANCE_AI_PERMISSIONS entries .*: fetchUrl=deny, runWorkflows=blocked\. Known actions: createWorkflow, .*fetchUrl, webSearch/,
				),
			);
			expect(service.getPermissions().webSearch).toBe('blocked');
		});

		it('logs nothing when every pair is valid', async () => {
			createServiceWithEnvironmentPermissions('webSearch=blocked');

			await service.loadFromDb();

			expect(logger.warn).not.toHaveBeenCalledWith(
				expect.stringContaining('N8N_INSTANCE_AI_PERMISSIONS'),
			);
		});
	});

	describe('saved admin settings', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
		});

		it('saves only the values an admin changed', async () => {
			await service.updateAdminSettings({ browserUseEnabled: false });

			expect(jsonParse(persistedSettingsValue ?? '{}')).toEqual({
				browserUseEnabled: false,
				modelName: null,
			});
		});

		it('preserves the executeNode default without saving the web search default', async () => {
			await service.updateAdminSettings({ permissions: { runWorkflow: 'blocked' } });
			await service.loadFromDb();

			const saved = jsonParse(persistedSettingsValue ?? '{}');
			expect(saved).toMatchObject({ permissions: { runWorkflow: 'blocked' } });
			expect(saved).not.toHaveProperty('permissions.webSearch');
			expect((await service.getAdminSettings()).permissions.executeNode).toBe(
				DEFAULT_INSTANCE_AI_PERMISSIONS.executeNode,
			);
		});

		it('keeps values saved before and adds the new ones', async () => {
			persistedSettingsValue = JSON.stringify({ browserUseEnabled: false });

			await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(jsonParse(persistedSettingsValue ?? '{}')).toEqual({
				browserUseEnabled: false,
				mcpAccessEnabled: false,
				modelName: null,
			});
		});

		it('lets env vars apply again over values that older versions saved for them', async () => {
			Object.assign(globalConfig.instanceAi, {
				mcpServers: 'github=https://mcp.example.com/sse',
				sandboxImage: 'env-image',
				sandboxTimeout: 120_000,
			});
			persistedSettingsValue = JSON.stringify({
				mcpServers: '',
				sandboxImage: 'saved-image',
				sandboxTimeout: 60,
				mcpAccessEnabled: false,
			});

			await service.loadFromDb();
			await service.updateAdminSettings({ permissions: { createWorkflow: 'always_allow' } });

			expect(globalConfig.instanceAi.mcpServers).toBe('github=https://mcp.example.com/sse');
			expect(globalConfig.instanceAi.sandboxImage).toBe('env-image');
			expect(globalConfig.instanceAi.sandboxTimeout).toBe(120_000);
			expect(service.isMcpAccessEnabled()).toBe(false);
			expect(jsonParse(persistedSettingsValue ?? '{}')).toEqual({
				mcpAccessEnabled: false,
				permissions: expect.objectContaining({ createWorkflow: 'always_allow' }),
				modelName: null,
			});
		});
	});

	describe('instance model credential', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
		});

		it('delegates model credential validation to the broker', async () => {
			instanceCredentialBroker.assignForUse.mockRejectedValue(
				new UnprocessableRequestError('Invalid instance credential'),
			);
			await expect(
				service.updateAdminSettings({ modelCredentialId: 'cred-1', modelName: 'gpt-4' }),
			).rejects.toThrow('Invalid instance credential');
			expect(instanceCredentialBroker.assignForUse).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'instance-ai:model' }),
				'cred-1',
				operationContext,
			);
		});

		it('requires the model name when changing credentials', async () => {
			await expect(service.updateAdminSettings({ modelCredentialId: 'cred-1' })).rejects.toThrow(
				'modelName must be set together with modelCredentialId',
			);
			expect(instanceCredentialBroker.assignForUse).not.toHaveBeenCalled();
		});

		it('rejects a null model name when assigning a credential', async () => {
			await expect(
				service.updateAdminSettings({ modelCredentialId: 'cred-1', modelName: null }),
			).rejects.toThrow('modelName must be set together with modelCredentialId');
			expect(instanceCredentialBroker.assignForUse).not.toHaveBeenCalled();
		});

		it('rejects clearing the model name while a credential stays assigned', async () => {
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-1');

			await expect(service.updateAdminSettings({ modelName: null })).rejects.toThrow(
				'modelName must be set together with modelCredentialId',
			);
			expect(instanceCredentialBroker.clearForUse).not.toHaveBeenCalled();
		});

		it('rejects a model name without an admin credential', async () => {
			await expect(service.updateAdminSettings({ modelName: 'gpt-4' })).rejects.toThrow(
				'modelName requires modelCredentialId',
			);
		});

		it('does not block unrelated updates on a legacy half pair', async () => {
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-1');

			await expect(service.updateAdminSettings({ mcpAccessEnabled: false })).resolves.toMatchObject(
				{ mcpAccessEnabled: false },
			);
		});

		it('clears the model name when clearing the credential', async () => {
			instanceCredentialBroker.getAssignedCredentialId
				.mockResolvedValueOnce('cred-1')
				.mockResolvedValue(null);
			settingsRepository.findByKey.mockResolvedValueOnce({
				key: 'instanceAi.settings',
				value: JSON.stringify({ modelName: 'gpt-4' }),
				loadOnStartup: true,
			} as never);

			const result = await service.updateAdminSettings({ modelCredentialId: null });

			expect(result).toMatchObject({ modelCredentialId: null, modelName: null });
			expect(instanceCredentialBroker.clearForUse).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'instance-ai:model' }),
				operationContext,
			);
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					value: expect.not.stringContaining('modelCredentialId'),
				}),
				['key'],
			);
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					value: expect.stringContaining('"modelName":null'),
				}),
				['key'],
			);
		});

		it('uses the admin credential before per-user credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: 'cred-1',
				name: 'Admin model',
				type: 'openAiApi',
				usageScope: 'instance',
			});
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				data: {
					apiKey: 'admin-key',
					organizationId: 'org-1',
					header: true,
					headerName: 'x-proxy-key',
					headerValue: 'proxy-key',
				},
			});
			instanceCredentialBroker.assignForUse.mockResolvedValue({
				id: credential.id,
				name: credential.name,
				type: credential.type,
			});

			await service.updateAdminSettings({
				modelCredentialId: credential.id,
				modelName: 'gpt-4.1',
			});
			const result = await service.resolveModelConfig(
				Object.assign(new Person(), {
					settings: {
						instanceAi: { credentialId: 'user-credential', modelName: 'gpt-4.1' },
					},
				}),
			);

			expect(result).toEqual({
				kind: 'endpoint',
				id: 'openai/gpt-4.1',
				url: '',
				apiKey: 'admin-key',
				headers: { 'OpenAI-Organization': 'org-1', 'x-proxy-key': 'proxy-key' },
			});
			expect(instanceCredentialBroker.resolveForUse).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'instance-ai:model' }),
				operationContext,
			);
			expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({ value: expect.not.stringContaining('modelCredentialId') }),
				['key'],
			);
		});

		it.each([
			['no URL', '', 'model-x', { id: 'openai/model-x' }],
			['the official OpenAI URL', 'https://api.openai.com/v1', 'model-x', { id: 'openai/model-x' }],
			['a self-hosted URL', 'https://kimi.example/v1', 'model-x', { id: 'openai/model-x' }],
			[
				'a self-hosted URL and a known model',
				'https://kimi.example/v1',
				'moonshotai/Kimi-K3',
				{ id: 'custom/moonshotai/Kimi-K3', supportsStructuredOutputs: true },
			],
		])('builds an OpenAI credential with %s', async (_, url, modelName, expected) => {
			const credential = mock<CredentialsEntity>({
				id: 'cred-1',
				name: 'Admin model',
				type: 'openAiApi',
				usageScope: 'instance',
			});
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				data: { apiKey: 'admin-key', url },
			});
			instanceCredentialBroker.assignForUse.mockResolvedValue({
				id: credential.id,
				name: credential.name,
				type: credential.type,
			});

			await service.updateAdminSettings({ modelCredentialId: credential.id, modelName });

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'endpoint',
				...expected,
				url,
				apiKey: 'admin-key',
			});
		});

		it.each([
			[
				'an unmapped model after a mapped one',
				'moonshotai/Kimi-K3',
				'gpt-5.6-sol',
				{ id: 'openai/gpt-5.6-sol' },
			],
			[
				'a mapped model after an unmapped one',
				'gpt-5.6-sol',
				'moonshotai/Kimi-K3',
				{ id: 'custom/moonshotai/Kimi-K3', supportsStructuredOutputs: true },
			],
		])(
			'verifies %s on a saved self-hosted URL with the route of the selected model',
			async (_, savedModelName, selectedModelName, expected) => {
				const url = 'https://kimi.example/v1';
				instanceCredentialBroker.readAssigned.mockResolvedValue({
					id: 'cred-1',
					name: 'Admin model',
					type: 'openAiApi',
					data: { apiKey: 'admin-key', url },
				});
				instanceCredentialBroker.assignForUse.mockResolvedValue({
					id: 'cred-1',
					name: 'Admin model',
					type: 'openAiApi',
				});
				await service.updateAdminSettings({
					modelCredentialId: 'cred-1',
					modelName: savedModelName,
				});

				await expect(
					service.resolveModelConfigForVerification(mock<User>(), selectedModelName),
				).resolves.toEqual({ kind: 'endpoint', ...expected, url, apiKey: 'admin-key' });
			},
		);

		describe('when the credential policy blocks the saved admin model credential', () => {
			const assigned = {
				id: 'cred-1',
				name: 'Admin model',
				type: 'openAiApi',
				data: { apiKey: 'admin-key' },
			};
			const violation = new PolicyViolationError([
				{ kind: 'credential-type-unavailable', checkId: 'test.check', message: 'not allowed' },
			]);

			beforeEach(async () => {
				instanceCredentialBroker.assignForUse.mockResolvedValue({
					id: 'cred-1',
					name: 'Admin model',
					type: 'openAiApi',
				});
				await service.updateAdminSettings({ modelCredentialId: 'cred-1', modelName: 'gpt-admin' });
				instanceCredentialBroker.readAssigned.mockResolvedValue(assigned);
				instanceCredentialBroker.enforceUse.mockRejectedValue(violation);
				instanceCredentialBroker.resolveForUse.mockRejectedValue(violation);
			});

			it.each([
				['the saved model', undefined],
				['a selected model', 'gpt-other'],
			])('fails the check of %s with the policy error of the user', async (_case, modelName) => {
				await expect(
					service.resolveModelConfigForVerification(connectionManager, modelName),
				).rejects.toBe(violation);
				expect(instanceCredentialBroker.enforceUse).toHaveBeenCalledWith(
					assigned,
					connectionManager,
				);
			});

			it('falls back to the environment config for a run', async () => {
				await expect(service.resolveModelConfig(connectionManager)).resolves.toBeDefined();
				expect(instanceCredentialBroker.resolveForUse).toHaveBeenCalled();
				expect(instanceCredentialBroker.enforceUse).not.toHaveBeenCalled();
			});
		});

		it.each([
			[
				'an unmapped utility model after a mapped main model',
				'moonshotai/Kimi-K3',
				'gpt-5.6-sol',
				{ id: 'openai/gpt-5.6-sol' },
			],
			[
				'a mapped utility model after an unmapped main model',
				'gpt-5.6-sol',
				'moonshotai/Kimi-K3',
				{ id: 'custom/moonshotai/Kimi-K3', supportsStructuredOutputs: true },
			],
		])(
			'runs %s on a saved self-hosted URL with the route of the utility model',
			async (_, mainModelName, utilityModelName, expected) => {
				const url = 'https://kimi.example/v1';
				globalConfig.instanceAi.utilityModel = utilityModelName;
				instanceCredentialBroker.resolveForUse.mockResolvedValue({
					id: 'cred-1',
					name: 'Admin model',
					type: 'openAiApi',
					data: { apiKey: 'admin-key', url },
				});
				instanceCredentialBroker.assignForUse.mockResolvedValue({
					id: 'cred-1',
					name: 'Admin model',
					type: 'openAiApi',
				});
				await service.updateAdminSettings({
					modelCredentialId: 'cred-1',
					modelName: mainModelName,
				});
				const modelService = new InstanceAiModelService(
					service,
					aiService,
					mock<OutboundHttp>(),
					logger,
					globalConfig.instanceAi,
				);
				const user = mock<User>();
				const mainModel = await modelService.resolveAgentModelConfig(user);

				await expect(modelService.resolveUtilityModelConfig(user, mainModel, {})).resolves.toEqual({
					kind: 'endpoint',
					...expected,
					url,
					apiKey: 'admin-key',
				});
			},
		);

		it('uses the environment model connection without resolving stored credentials', async () => {
			Object.assign(globalConfig.instanceAi, {
				model: 'openai/gpt-5',
				modelApiKey: 'environment-key',
			});
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'stored-model',
				name: 'Stored model',
				type: 'openAiApi',
				data: { apiKey: 'database-key' },
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'endpoint',
				id: 'openai/gpt-5',
				url: '',
				apiKey: 'environment-key',
			});
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
		});

		it('uses the Bedrock environment variables without resolving stored credentials', async () => {
			Object.assign(globalConfig.instanceAi, {
				model: 'aws-bedrock/us.anthropic.claude-opus-4-8',
				bedrockRegion: 'us-east-1',
				bedrockAccessKeyId: 'AKIAENV',
				bedrockSecretAccessKey: 'env-secret',
			});
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'stored-model',
				name: 'Stored model',
				type: 'openAiApi',
				data: { apiKey: 'database-key' },
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'aws-bedrock',
				id: 'aws-bedrock/us.anthropic.claude-opus-4-8',
				region: 'us-east-1',
				baseURL: 'https://bedrock-runtime.us-east-1.amazonaws.com',
				accessKeyId: 'AKIAENV',
				secretAccessKey: 'env-secret',
			});
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);
		});

		it.each([
			[
				{ bedrockAccessKeyId: 'AKIAENV', bedrockSecretAccessKey: 'env-secret' },
				'N8N_INSTANCE_AI_BEDROCK_REGION is not set',
			],
			[{ bedrockSecretAccessKey: 'env-secret' }, 'N8N_INSTANCE_AI_BEDROCK_REGION is not set'],
			[{ bedrockSessionToken: 'env-token' }, 'N8N_INSTANCE_AI_BEDROCK_REGION is not set'],
			[{ bedrockExternalId: 'env-external-id' }, 'N8N_INSTANCE_AI_BEDROCK_REGION is not set'],
			[
				{ bedrockEndpoint: 'https://vpce-1.bedrock-runtime.us-east-1.vpce.amazonaws.com' },
				'N8N_INSTANCE_AI_BEDROCK_REGION is not set',
			],
			[{ bedrockRegion: 'us-east-1' }, 'N8N_AWS_SYSTEM_CREDENTIALS_ACCESS_ENABLED=true'],
			[
				{ bedrockRegion: 'us-east-1', bedrockAccessKeyId: 'AKIAENV' },
				'Set both N8N_INSTANCE_AI_BEDROCK_ACCESS_KEY_ID and N8N_INSTANCE_AI_BEDROCK_SECRET_ACCESS_KEY',
			],
			[
				{
					bedrockRegion: 'us-east-1',
					bedrockAccessKeyId: 'AKIAENV',
					bedrockSecretAccessKey: 'env-secret',
					bedrockRoleArn: 'arn:aws:iam::123456789012:role/bedrock',
				},
				'External ID is required',
			],
		])(
			'falls back to saved settings and warns once for incomplete Bedrock variables %j',
			async (variables, warning) => {
				Object.assign(globalConfig.instanceAi, {
					model: 'aws-bedrock/us.anthropic.claude-opus-4-8',
					...variables,
				});
				persistedSettingsValue = JSON.stringify({ modelName: 'eu.anthropic.claude-sonnet-4-5' });
				instanceCredentialBroker.resolveForUse.mockResolvedValue({
					id: 'saved-model',
					name: 'Saved model',
					type: 'aws',
					data: { region: 'eu-central-1', accessKeyId: 'AKIASAVED', secretAccessKey: 'saved' },
				});

				expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);
				await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
					kind: 'aws-bedrock',
					id: 'aws-bedrock/eu.anthropic.claude-sonnet-4-5',
					region: 'eu-central-1',
					baseURL: 'https://bedrock-runtime.eu-central-1.amazonaws.com',
					accessKeyId: 'AKIASAVED',
					secretAccessKey: 'saved',
				});
				expect(logger.warn).toHaveBeenCalledTimes(1);
				expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(warning));
			},
		);

		it('signs in to Bedrock with the identity of the host once an admin allows it', async () => {
			Object.assign(globalConfig.instanceAi, {
				model: 'aws-bedrock/us.anthropic.claude-opus-4-8',
				bedrockRegion: 'us-east-1',
			});
			// Without the permission, the model has no credentials and fails to start
			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'aws-bedrock',
				id: 'aws-bedrock/us.anthropic.claude-opus-4-8',
				region: 'us-east-1',
			});

			globalConfig.security.awsSystemCredentialsAccess = true;

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'aws-bedrock',
				id: 'aws-bedrock/us.anthropic.claude-opus-4-8',
				region: 'us-east-1',
				baseURL: 'https://bedrock-runtime.us-east-1.amazonaws.com',
				credentialProvider: expect.any(Function),
			});
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);
		});

		describe('Microsoft Foundry variables', () => {
			const foundryEndpoint = 'https://acme.services.ai.azure.com/openai/v1';

			beforeEach(() => {
				persistedSettingsValue = JSON.stringify({ modelName: 'saved-deployment' });
				instanceCredentialBroker.resolveForUse.mockResolvedValue({
					id: 'foundry',
					name: 'Foundry',
					type: 'azureOpenAiApi',
					data: {
						endpointType: 'foundry',
						foundryEndpoint: 'https://saved.services.ai.azure.com/openai/v1',
						apiKey: 'saved-key',
					},
				});
			});

			it.each([
				{
					signInName: 'an API key',
					variables: { modelApiKey: 'env-key' },
					signIn: { apiKey: 'env-key' },
				},
				{
					signInName: 'Entra ID',
					variables: {
						foundryTenantId: 'tenant-id',
						foundryClientId: 'client-id',
						foundryClientSecret: 'client-secret',
					},
					signIn: {
						oauthClientId: 'client-id',
						oauthClientSecret: 'client-secret',
						oauthAccessTokenUrl: 'https://login.microsoftonline.com/tenant-id/oauth2/token',
						oauthScope: 'openid offline_access',
						oauthAuthentication: 'body',
					},
				},
			])(
				'uses the variables with $signInName instead of the saved connection',
				async ({ variables, signIn }) => {
					vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'azure-openai/anthropic/claude-opus-5-5');
					Object.assign(globalConfig.instanceAi, {
						model: 'azure-openai/anthropic/claude-opus-5-5',
						modelUrl: foundryEndpoint,
						...variables,
					});

					await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
						kind: 'azure-openai',
						id: 'azure-openai/anthropic/claude-opus-5-5',
						catalogModelId: 'azure-openai/claude-opus-5-5',
						endpointType: 'foundry',
						baseURL: foundryEndpoint,
						...signIn,
					});
					expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
					expect((await service.getAdminSettings()).envManaged.model).toMatchObject({
						provider: true,
						apiKey: true,
						baseUrl: true,
					});
				},
			);

			it('checks another deployment with the API format of a run', async () => {
				vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'azure-openai/gpt-6-luna');
				Object.assign(globalConfig.instanceAi, {
					model: 'azure-openai/gpt-6-luna',
					modelUrl: foundryEndpoint,
					modelApiKey: 'env-key',
					modelApiFormat: 'chat',
				});

				// The name asks for the Responses API, and the pinned format wins
				await expect(
					service.resolveModelConfigForVerification(mock<User>(), 'gpt-6-sol'),
				).resolves.toEqual({
					kind: 'azure-openai',
					id: 'azure-openai/gpt-6-sol',
					endpointType: 'foundry',
					baseURL: foundryEndpoint,
					apiKey: 'env-key',
				});
			});

			it('warns once and uses the saved connection when both sign-ins are set', async () => {
				Object.assign(globalConfig.instanceAi, {
					model: 'azure-openai/gpt-6-luna',
					modelUrl: foundryEndpoint,
					modelApiKey: 'env-key',
					foundryTenantId: 'tenant-id',
					foundryClientId: 'client-id',
					foundryClientSecret: 'client-secret',
				});

				const saved = {
					kind: 'azure-openai',
					id: 'azure-openai/saved-deployment',
					endpointType: 'foundry',
					baseURL: 'https://saved.services.ai.azure.com/openai/v1',
					apiKey: 'saved-key',
				};
				await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual(saved);
				await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual(saved);
				expect(logger.warn).toHaveBeenCalledTimes(1);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining(
						'Set N8N_INSTANCE_AI_MODEL_API_KEY or the N8N_INSTANCE_AI_FOUNDRY_* variables, not both',
					),
				);
			});
		});

		it('builds a Vertex model from a saved credential until the Vertex variables are set', async () => {
			persistedSettingsValue = JSON.stringify({ modelName: 'claude-opus-5-5' });
			// The editor does not store default values, so the region and the project choice are missing
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'vertex',
				name: 'Vertex',
				type: 'googleVertexAiApi',
				data: {
					email: 'svc@acme.iam.gserviceaccount.com',
					privateKey: 'private-key',
					projectId: 'acme',
				},
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'google-vertex',
				id: 'google-vertex/claude-opus-5-5',
				project: 'acme',
				location: 'global',
				clientEmail: 'svc@acme.iam.gserviceaccount.com',
				privateKey: 'private-key',
			});

			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex/gemini-4-neon');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex/gemini-4-neon',
				vertexProjectId: 'env-project',
				vertexServiceAccountJson: '{"client_email":"env@example.com","private_key":"env-key"}',
			});
			instanceCredentialBroker.resolveForUse.mockClear();

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'google-vertex',
				id: 'google-vertex/gemini-4-neon',
				project: 'env-project',
				location: 'global',
				clientEmail: 'env@example.com',
				privateKey: 'env-key',
			});
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
		});

		it('reads the admin model name and same-id credential update in one locked snapshot', async () => {
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'credential-a',
				name: 'Admin model',
				type: 'openAiApi',
				data: { apiKey: 'key-a' },
			});
			await service.updateAdminSettings({
				modelCredentialId: 'credential-a',
				modelName: 'model-x',
			});
			persistedSettingsValue = JSON.stringify({ modelName: 'model-y' });
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'credential-a',
				name: 'Admin model',
				type: 'openAiApi',
				data: { apiKey: 'updated-key' },
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'endpoint',
				id: 'openai/model-y',
				url: '',
				apiKey: 'updated-key',
			});
			expect(instanceCredentialBroker.resolveForUse).toHaveBeenLastCalledWith(
				expect.objectContaining({ id: 'instance-ai:model' }),
				operationContext,
			);
		});

		it('uses the user credential only when the credential policy of the user allows it', async () => {
			const user = Object.assign(new Person(), {
				settings: { instanceAi: { credentialId: 'user-credential', modelName: 'gpt-user' } },
			});
			const credential = mock<CredentialsEntity>({ id: 'user-credential', type: 'openAiApi' });
			credentialsFinderService.findCredentialForUser.mockResolvedValue(credential);
			const violation = new Error('Blocked by the credential policy');
			credentialsService.decryptForUse.mockRejectedValue(violation);

			await expect(service.resolveModelConfig(user)).rejects.toBe(violation);
			expect(credentialsService.decryptForUse).toHaveBeenCalledWith(credential, {
				kind: 'user',
				user,
			});
			expect(credentialsService.decrypt).not.toHaveBeenCalled();
		});

		it('keeps the user model paired with the user credential on fallback', async () => {
			instanceCredentialBroker.assignForUse.mockResolvedValue({
				id: 'admin-credential',
				name: 'Admin model',
				type: 'openAiApi',
			});
			await service.updateAdminSettings({
				modelCredentialId: 'admin-credential',
				modelName: 'gpt-admin',
			});
			instanceCredentialBroker.resolveForUse.mockResolvedValue(null);
			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'user-credential', type: 'openAiApi' }),
			);
			credentialsService.decryptForUse.mockResolvedValue({ apiKey: 'user-key' });

			await expect(
				service.resolveModelConfig(
					Object.assign(new Person(), {
						settings: {
							instanceAi: { credentialId: 'user-credential', modelName: 'gpt-user' },
						},
					}),
				),
			).resolves.toEqual({ kind: 'endpoint', id: 'openai/gpt-user', url: '', apiKey: 'user-key' });
		});

		it('falls back to the user credential when the admin credential data is incomplete', async () => {
			instanceCredentialBroker.assignForUse.mockResolvedValue({
				id: 'admin-credential',
				name: 'Admin model',
				type: 'openAiApi',
			});
			await service.updateAdminSettings({
				modelCredentialId: 'admin-credential',
				modelName: 'gpt-admin',
			});
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'admin-credential',
				name: 'Admin model',
				type: 'openAiApi',
				data: {},
			});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'user-credential', type: 'openAiApi' }),
			);
			credentialsService.decryptForUse.mockResolvedValue({ apiKey: 'user-key' });

			await expect(
				service.resolveModelConfig(
					Object.assign(new Person(), {
						settings: {
							instanceAi: { credentialId: 'user-credential', modelName: 'gpt-user' },
						},
					}),
				),
			).resolves.toEqual({ kind: 'endpoint', id: 'openai/gpt-user', url: '', apiKey: 'user-key' });
			expect(logger.warn).toHaveBeenCalledWith(
				'Could not resolve the configured model credential; using environment fallback',
				{
					credentialUseId: 'instance-ai:model',
					error: 'Credential data is incomplete',
				},
			);
		});

		it('falls back to the full user pair when the instance credential fails to resolve', async () => {
			instanceCredentialBroker.assignForUse.mockResolvedValue({
				id: 'admin-credential',
				name: 'Admin model',
				type: 'openAiApi',
			});
			await service.updateAdminSettings({
				modelCredentialId: 'admin-credential',
				modelName: 'gpt-admin',
			});
			instanceCredentialBroker.resolveForUse.mockRejectedValue(new Error('gone'));
			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'user-credential', type: 'openAiApi' }),
			);
			credentialsService.decryptForUse.mockResolvedValue({ apiKey: 'user-key' });

			await expect(
				service.resolveModelConfig(
					Object.assign(new Person(), {
						settings: {
							instanceAi: { credentialId: 'user-credential', modelName: 'gpt-user' },
						},
					}),
				),
			).resolves.toEqual({ kind: 'endpoint', id: 'openai/gpt-user', url: '', apiKey: 'user-key' });
			expect(logger.warn).toHaveBeenCalledWith(
				'Could not resolve the configured model credential; using environment fallback',
				{ credentialUseId: 'instance-ai:model', error: 'gone' },
			);
		});

		it('skips an instance credential assignment without an instance model', async () => {
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'admin-credential',
				name: 'Admin model',
				type: 'openAiApi',
				data: { apiKey: 'admin-key' },
			});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'user-credential', type: 'openAiApi' }),
			);
			credentialsService.decryptForUse.mockResolvedValue({ apiKey: 'user-key' });

			await expect(
				service.resolveModelConfig(
					Object.assign(new Person(), {
						settings: {
							instanceAi: { credentialId: 'user-credential', modelName: 'gpt-user' },
						},
					}),
				),
			).resolves.toEqual({ kind: 'endpoint', id: 'openai/gpt-user', url: '', apiKey: 'user-key' });
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
		});
		it('reads the configured model credential from the broker', async () => {
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-1');
			settingsRepository.findByKey.mockResolvedValue({
				key: 'instanceAi.settings',
				value: JSON.stringify({ modelName: 'gpt-4' }),
				loadOnStartup: true,
			} as never);
			await service.loadFromDb();

			await expect(service.getAdminSettings()).resolves.toMatchObject({
				modelCredentialId: 'cred-1',
				modelName: 'gpt-4',
			});
		});

		it('exposes a dangling assignment so it can be cleared', async () => {
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-1');

			await expect(service.getAdminSettings()).resolves.toMatchObject({
				modelCredentialId: 'cred-1',
				modelName: null,
			});
		});

		it('rejects assigning a model credential with incomplete data', async () => {
			instanceCredentialBroker.readAssigned.mockResolvedValue({
				id: 'cred-1',
				name: 'Admin model',
				type: 'anthropicApi',
				data: {},
			});

			await expect(
				service.updateAdminSettings({ modelCredentialId: 'cred-1', modelName: 'claude-x' }),
			).rejects.toThrow(
				'The field "apiKey" or "url" is required for provider connection type "anthropicApi"',
			);
			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
		});

		it('accepts a model credential that only provides a base url', async () => {
			instanceCredentialBroker.readAssigned.mockResolvedValue({
				id: 'cred-1',
				name: 'Admin model',
				type: 'anthropicApi',
				data: { url: 'http://localhost:1234/v1' },
			});

			await expect(
				service.updateAdminSettings({ modelCredentialId: 'cred-1', modelName: 'claude-x' }),
			).resolves.toBeDefined();
		});

		it('ignores a configured admin credential on cloud', async () => {
			const credential = mock<CredentialsEntity>({
				id: 'cred-1',
				name: 'Admin model',
				type: 'openAiApi',
				usageScope: 'instance',
			});
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				data: { apiKey: 'admin-key' },
			});
			instanceCredentialBroker.assignForUse.mockResolvedValue({
				id: credential.id,
				name: credential.name,
				type: credential.type,
			});
			await service.updateAdminSettings({
				modelCredentialId: credential.id,
				modelName: 'gpt-4',
			});
			vi.clearAllMocks();
			globalConfig.deployment.type = 'cloud';

			await expect(service.resolveModelConfig(mock<User>())).resolves.toBe('openai/gpt-4');
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
			await expect(service.listInstanceModelCredentials()).resolves.toEqual([]);
		});

		it('ignores a persisted admin model when the proxy is enabled', async () => {
			const logger = mock<Logger>();
			logger.scoped.mockReturnValue(logger);
			Container.set(Logger, logger);
			settingsRepository.findByKey.mockResolvedValue({
				key: 'instanceAi.settings',
				value: JSON.stringify({ modelCredentialId: 'cred-1', modelName: 'admin-model' }),
				loadOnStartup: true,
			} as never);
			await service.loadFromDb();
			aiService.isProxyEnabled.mockReturnValue(true);

			expect(
				service.resolveModelName(
					Object.assign(new Person(), { settings: { instanceAi: { modelName: 'user-model' } } }),
				),
			).toBe('user-model');
		});
	});

	describe('listInstanceModelCredentials', () => {
		const member = mock<User>({ role: { scopes: [] } });

		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			instanceCredentialBroker.listForUse.mockResolvedValue([
				{ id: 'cred-1', name: 'n8n Assistant model', type: 'azureOpenAiApi' },
				{ id: 'cred-2', name: 'EU production', type: 'azureOpenAiApi' },
				{ id: 'cred-3', name: 'n8n Assistant model', type: 'anthropicApi' },
			]);
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-1');
			instanceCredentialBroker.readAvailable.mockImplementation(async (_use, id) => {
				if (id === 'cred-3') throw new Error('cannot read');
				return {
					id,
					name: 'n8n Assistant model',
					type: 'azureOpenAiApi',
					data: {
						endpointType: 'foundry',
						foundryEndpoint: `https://${id}.services.ai.azure.com/api/projects/p`,
						apiKey: 'secret',
					},
				};
			});
			persistedSettingsValue = JSON.stringify({
				modelName: 'gpt-5',
				modelApiFormat: 'responses',
				modelByCredentialId: { 'cred-2': { modelName: 'claude-x', modelApiFormat: 'chat' } },
			});
		});

		it('returns the model and the detail of each connection', async () => {
			await expect(service.listInstanceModelCredentials(connectionManager)).resolves.toEqual([
				{
					id: 'cred-1',
					name: 'n8n Assistant model',
					type: 'azureOpenAiApi',
					// The connection in use has no record yet, so it takes the model of the instance
					modelName: 'gpt-5',
					modelApiFormat: 'responses',
					detail: 'cred-1.services.ai.azure.com',
				},
				{
					id: 'cred-2',
					name: 'EU production',
					type: 'azureOpenAiApi',
					modelName: 'claude-x',
					modelApiFormat: 'chat',
					detail: 'cred-2.services.ai.azure.com',
				},
				{
					id: 'cred-3',
					name: 'n8n Assistant model',
					type: 'anthropicApi',
					modelName: null,
					modelApiFormat: 'auto',
					detail: null,
				},
			]);
		});

		it('leaves out the detail for a user who cannot manage connections', async () => {
			const connections = await service.listInstanceModelCredentials(member);

			expect(connections).toHaveLength(3);
			expect(connections.every((connection) => !('detail' in connection))).toBe(true);
			expect(connections[1]).toMatchObject({ id: 'cred-2', modelName: 'claude-x' });
			expect(instanceCredentialBroker.readAvailable).not.toHaveBeenCalled();
		});
	});

	describe('search credential', () => {
		it.each([
			['brave', { braveApiKey: 'env-key' }],
			['searxng', { searxngUrl: 'https://search.example.com' }],
			['disabled', {}],
		] as const)('uses only the selected search provider: %s', async (provider, expected) => {
			globalConfig.instanceAi.searchProvider = provider;
			globalConfig.instanceAi.braveSearchApiKey = 'env-key';
			globalConfig.instanceAi.searxngUrl = 'https://search.example.com';
			expect(await service.resolveSearchConfig()).toEqual(expected);
			expect((await service.getAdminSettings()).searchDisabled).toBe(provider === 'disabled');
		});

		it('locks search without falling back when the selected provider lacks its key', async () => {
			globalConfig.instanceAi.searchProvider = 'brave';
			globalConfig.instanceAi.searxngUrl = 'https://search.example.com';
			expect(await service.resolveSearchConfig()).toEqual({});
			expect(await service.getAdminSettings()).toMatchObject({
				searchEnvConfigured: true,
				searchDisabled: true,
			});
			await expect(service.updateAdminSettings({ searchDisabled: false })).rejects.toThrow(
				'searchDisabled',
			);
		});

		it('uses environment search settings without resolving the stored credential', async () => {
			globalConfig.instanceAi.braveSearchApiKey = 'env-key';
			globalConfig.instanceAi.searxngUrl = 'https://search.example.com';
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'search-credential',
				name: 'Search',
				type: 'braveSearchApi',
				data: { apiKey: 'credential-key' },
			});

			await expect(service.resolveSearchConfig()).resolves.toEqual({
				braveApiKey: 'env-key',
				searxngUrl: 'https://search.example.com',
			});
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('does not resolve an unavailable stored credential when search is environment-managed', async () => {
			globalConfig.instanceAi.braveSearchApiKey = 'env-key';
			globalConfig.instanceAi.searxngUrl = 'https://search.example.com';
			instanceCredentialBroker.resolveForUse.mockRejectedValue(new Error('not found'));

			await expect(service.resolveSearchConfig()).resolves.toEqual({
				braveApiKey: 'env-key',
				searxngUrl: 'https://search.example.com',
			});
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('does not inspect incomplete stored credential data when search is environment-managed', async () => {
			globalConfig.instanceAi.braveSearchApiKey = 'env-key';
			globalConfig.instanceAi.searxngUrl = 'https://search.example.com';
			instanceCredentialBroker.resolveForUse.mockResolvedValue({
				id: 'search-credential',
				name: 'Search',
				type: 'braveSearchApi',
				data: {},
			});

			await expect(service.resolveSearchConfig()).resolves.toEqual({
				braveApiKey: 'env-key',
				searxngUrl: 'https://search.example.com',
			});
			expect(instanceCredentialBroker.resolveForUse).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});
	});

	describe('n8n sandbox credential', () => {
		it('uses environment settings without resolving the stored credential', async () => {
			Object.assign(globalConfig.instanceAi, {
				n8nSandboxServiceUrl: 'http://sandbox-api:8080',
				n8nSandboxServiceApiKey: 'environment-key',
			});
			service = createService();

			await expect(service.resolveN8nSandboxConfig()).resolves.toEqual({
				serviceUrl: 'http://sandbox-api:8080',
				apiKey: 'environment-key',
			});
			expect(sandboxSettingsService.resolveN8nSandboxConfig).not.toHaveBeenCalled();
		});

		it('uses the resolved api key when the assistant proxy is enabled', async () => {
			aiService.isProxyEnabled.mockReturnValue(true);
			sandboxSettingsService.resolveN8nSandboxConfig.mockResolvedValue({
				serviceUrl: 'http://sandbox-api:8080',
				apiKey: 'credential-key',
			});

			await expect(service.resolveN8nSandboxConfig()).resolves.toEqual({
				serviceUrl: 'http://sandbox-api:8080',
				apiKey: 'credential-key',
			});
		});
	});

	describe('cloud browser setting', () => {
		const admin = mock<User>({ id: 'admin-1' });

		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			cloudBrowserService.isAvailable.mockResolvedValue(true);
		});

		it('is on by default outside Enterprise', async () => {
			expect((await service.getAdminSettings()).cloudBrowserEnabled).toBe(true);
			expect(service.isCloudBrowserEnabled()).toBe(true);
		});

		it('is off by default on Enterprise', async () => {
			license.isEnterprisePlan.mockReturnValue(true);

			expect((await service.getAdminSettings()).cloudBrowserEnabled).toBe(false);
			expect(service.isCloudBrowserEnabled()).toBe(false);
		});

		it('uses the env var value over the Enterprise default', () => {
			license.isEnterprisePlan.mockReturnValue(true);
			vi.stubEnv('N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED', 'true');
			globalConfig.instanceAi.cloudBrowserEnabled = true;

			expect(service.isCloudBrowserEnabled()).toBe(true);
		});

		it('uses the env var value when the admin has not saved one', () => {
			vi.stubEnv('N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED', 'false');
			globalConfig.instanceAi.cloudBrowserEnabled = false;

			expect(service.isCloudBrowserEnabled()).toBe(false);
		});

		it('turns on on Enterprise when an admin saves it', async () => {
			license.isEnterprisePlan.mockReturnValue(true);

			const result = await service.updateAdminSettings({ cloudBrowserEnabled: true }, admin);

			expect(result.cloudBrowserEnabled).toBe(true);
			expect(service.isCloudBrowserEnabled()).toBe(true);
		});

		it('loads a saved value on Enterprise over the Enterprise default', async () => {
			license.isEnterprisePlan.mockReturnValue(true);
			persistedSettingsValue = JSON.stringify({ cloudBrowserEnabled: true });

			await service.loadFromDb();

			expect(service.isCloudBrowserEnabled()).toBe(true);
		});

		it('turns off and is saved', async () => {
			const result = await service.updateAdminSettings({ cloudBrowserEnabled: false }, admin);

			expect(result.cloudBrowserEnabled).toBe(false);
			expect(persistedSettingsValue).toContain('"cloudBrowserEnabled":false');
			expect(service.isCloudBrowserEnabled()).toBe(false);
		});

		it('turns on and is saved when the instance can use the cloud browser', async () => {
			globalConfig.instanceAi.cloudBrowserEnabled = false;

			const result = await service.updateAdminSettings({ cloudBrowserEnabled: true }, admin);

			expect(result.cloudBrowserEnabled).toBe(true);
			expect(persistedSettingsValue).toContain('"cloudBrowserEnabled":true');
			expect(service.isCloudBrowserEnabled()).toBe(true);
		});

		it('turns on on cloud, where other fields are managed', async () => {
			globalConfig.deployment.type = 'cloud';
			globalConfig.instanceAi.cloudBrowserEnabled = false;

			await expect(
				service.updateAdminSettings({ cloudBrowserEnabled: true }, admin),
			).resolves.toMatchObject({ cloudBrowserEnabled: true });
			expect(persistedSettingsValue).toContain('"cloudBrowserEnabled":true');
		});

		it('refuses to turn on, and saves nothing, when the instance cannot use the cloud browser', async () => {
			cloudBrowserService.isAvailable.mockResolvedValue(false);

			await expect(
				service.updateAdminSettings({ cloudBrowserEnabled: true }, admin),
			).rejects.toThrow(UnprocessableRequestError);
			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
		});

		it('turns off even when the instance cannot use the cloud browser', async () => {
			await service.updateAdminSettings({ cloudBrowserEnabled: true }, admin);
			cloudBrowserService.isAvailable.mockResolvedValue(false);

			const result = await service.updateAdminSettings({ cloudBrowserEnabled: false }, admin);

			expect(result.cloudBrowserEnabled).toBe(false);
		});

		it('loads the saved toggle from the database, over the environment value', async () => {
			persistedSettingsValue = JSON.stringify({ cloudBrowserEnabled: false });

			await service.loadFromDb();

			expect((await service.getAdminSettings()).cloudBrowserEnabled).toBe(false);
		});
	});

	describe('cloud browser saved logins setting', () => {
		const admin = mock<User>({ id: 'admin-1' });

		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
		});

		it('turns saved logins off by default', async () => {
			const settings = await service.getAdminSettings();

			expect(settings.cloudBrowserSavedLoginsMode).toBe('off');
			expect(settings.cloudBrowserSavedLoginSites).toEqual([]);
			expect(service.isCloudBrowserSavedLoginsEnabled()).toBe(false);
		});

		it.each([
			{ mode: 'off' as const, enabled: false },
			{ mode: 'all' as const, enabled: true },
			// No sites are listed, so no site is allowed.
			{ mode: 'only' as const, enabled: false },
			{ mode: 'except' as const, enabled: true },
		])('saves the $mode mode', async ({ mode, enabled }) => {
			const result = await service.updateAdminSettings(
				{ cloudBrowserSavedLoginsMode: mode },
				admin,
			);

			expect(result.cloudBrowserSavedLoginsMode).toBe(mode);
			expect(persistedSettingsValue).toContain(`"cloudBrowserSavedLoginsMode":"${mode}"`);
			expect(service.isCloudBrowserSavedLoginsEnabled()).toBe(enabled);
		});

		it('allows saved logins in the "only" mode when a site is listed', async () => {
			await service.updateAdminSettings(
				{ cloudBrowserSavedLoginsMode: 'only', cloudBrowserSavedLoginSites: ['github.com'] },
				admin,
			);

			expect(service.isCloudBrowserSavedLoginsEnabled()).toBe(true);
			expect(service.getCloudBrowserSavedLoginPolicy()).toEqual({
				mode: 'only',
				sites: ['github.com'],
			});
		});

		it('saves the registrable domain of each site once', async () => {
			const result = await service.updateAdminSettings(
				{
					cloudBrowserSavedLoginSites: [
						'https://www.github.com/login',
						'GitHub.com',
						'accounts.linkedin.com',
					],
				},
				admin,
			);

			expect(result.cloudBrowserSavedLoginSites).toEqual(['github.com', 'linkedin.com']);
			expect(jsonParse<Record<string, unknown>>(persistedSettingsValue ?? '{}')).toMatchObject({
				cloudBrowserSavedLoginSites: ['github.com', 'linkedin.com'],
			});
		});

		it('rejects the sites without a registrable domain, names all of them, and saves nothing', async () => {
			const update = service.updateAdminSettings(
				{ cloudBrowserSavedLoginSites: ['localhost', 'github.com', '10.0.0.1'] },
				admin,
			);

			await expect(update).rejects.toThrow(UnprocessableRequestError);
			await expect(update).rejects.toMatchObject({
				meta: { invalidSites: ['localhost', '10.0.0.1'] },
			});
			expect(settingsRepository.upsertByKey).not.toHaveBeenCalled();
			expect((await service.getAdminSettings()).cloudBrowserSavedLoginSites).toEqual([]);
		});

		describe('a mode change', () => {
			beforeEach(async () => {
				await service.updateAdminSettings(
					{ cloudBrowserSavedLoginsMode: 'only', cloudBrowserSavedLoginSites: ['github.com'] },
					admin,
				);
			});

			it.each(['except', 'off', 'all'] as const)(
				'clears the sites when the mode becomes %s',
				async (mode) => {
					const result = await service.updateAdminSettings(
						{ cloudBrowserSavedLoginsMode: mode },
						admin,
					);

					expect(result.cloudBrowserSavedLoginsMode).toBe(mode);
					expect(result.cloudBrowserSavedLoginSites).toEqual([]);
				},
			);

			it('keeps the sites that the same update sends', async () => {
				const result = await service.updateAdminSettings(
					{ cloudBrowserSavedLoginsMode: 'except', cloudBrowserSavedLoginSites: ['gitlab.com'] },
					admin,
				);

				expect(result.cloudBrowserSavedLoginSites).toEqual(['gitlab.com']);
			});

			it('compares with the stored mode when this main still has an older one', async () => {
				const staleService = createService();
				// Another main stored "only" with a list. This main still has the default, "off".
				persistedSettingsValue = JSON.stringify({
					cloudBrowserSavedLoginsMode: 'only',
					cloudBrowserSavedLoginSites: ['github.com'],
				});

				const result = await staleService.updateAdminSettings(
					{ cloudBrowserSavedLoginsMode: 'off' },
					admin,
				);

				expect(result.cloudBrowserSavedLoginSites).toEqual([]);
			});

			it('keeps the sites when the mode stays the same', async () => {
				const result = await service.updateAdminSettings(
					{ cloudBrowserSavedLoginsMode: 'only' },
					admin,
				);

				expect(result.cloudBrowserSavedLoginSites).toEqual(['github.com']);
			});
		});

		it('loads the saved mode and sites from the database', async () => {
			persistedSettingsValue = JSON.stringify({
				cloudBrowserSavedLoginsMode: 'except',
				cloudBrowserSavedLoginSites: ['github.com'],
			});

			await service.loadFromDb();

			const settings = await service.getAdminSettings();
			expect(settings.cloudBrowserSavedLoginsMode).toBe('except');
			expect(settings.cloudBrowserSavedLoginSites).toEqual(['github.com']);
		});
	});

	describe('getAdminSettings env-configured flags', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('OPENAI_API_KEY', '');
			vi.stubEnv('ANTHROPIC_API_KEY', '');
			Object.assign(globalConfig.instanceAi, {
				model: 'openai/gpt-4',
				modelApiKey: '',
				modelUrl: '',
				n8nSandboxServiceUrl: '',
			});
			service = createService();
		});

		it('reports the model as env-configured when a custom or provider key is set', async () => {
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);

			globalConfig.instanceAi.modelApiKey = 'env-key';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);

			globalConfig.instanceAi.modelApiKey = '';
			globalConfig.instanceAi.modelUrl = 'http://localhost:1234/v1';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);

			globalConfig.instanceAi.modelUrl = '   ';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);

			globalConfig.instanceAi.model = 'anthropic/claude-sonnet-4-6';
			vi.stubEnv('ANTHROPIC_API_KEY', 'provider-key');
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);
		});

		it('reports Vertex as env-configured only when a project id is resolvable', async () => {
			globalConfig.instanceAi.model = 'google-vertex-anthropic/claude-opus-4-8';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);

			globalConfig.instanceAi.vertexServiceAccountJson =
				'{"client_email":"svc@example.com","private_key":"k"}';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);

			globalConfig.instanceAi.vertexServiceAccountJson =
				'{"project_id":"from-json","client_email":"svc@example.com","private_key":"k"}';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);

			globalConfig.instanceAi.vertexServiceAccountJson = '';
			globalConfig.instanceAi.vertexProjectId = 'from-env';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);
		});

		it('reports google-vertex as env-configured only when project id and service-account credentials are present', async () => {
			globalConfig.instanceAi.model = 'google-vertex/gemini-3-flash-preview';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);

			// Leftover generic API key or model URL must not mark incomplete Vertex credentials ready.
			globalConfig.instanceAi.modelApiKey = 'stale-key';
			globalConfig.instanceAi.modelUrl = 'https://stale.example.com/v1';
			const incompleteWithLeftovers = await service.getAdminSettings();
			expect(incompleteWithLeftovers.modelEnvConfigured).toBe(false);
			expect(incompleteWithLeftovers.envManaged.model.provider).toBe(false);
			globalConfig.instanceAi.modelApiKey = '';
			globalConfig.instanceAi.modelUrl = '';

			globalConfig.instanceAi.vertexProjectId = 'from-env';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);

			globalConfig.instanceAi.vertexServiceAccountJson =
				'{"client_email":"svc@example.com","private_key":"k"}';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);

			globalConfig.instanceAi.vertexProjectId = '';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(false);

			globalConfig.instanceAi.vertexServiceAccountJson =
				'{"project_id":"from-json","client_email":"svc@example.com","private_key":"k"}';
			expect((await service.getAdminSettings()).modelEnvConfigured).toBe(true);
		});

		it('reports environment configuration for the selected sandbox provider', async () => {
			globalConfig.instanceAi.sandboxProvider = 'daytona';
			globalConfig.instanceAi.daytonaApiKey = 'dtn-key';
			service = createService();
			expect((await service.getAdminSettings()).sandboxEnvConfigured).toBe(true);

			globalConfig.instanceAi.daytonaApiKey = '';
			expect((await service.getAdminSettings()).sandboxEnvConfigured).toBe(false);

			globalConfig.instanceAi.sandboxProvider = 'n8n-sandbox';
			globalConfig.instanceAi.n8nSandboxServiceUrl = 'http://sandbox-api:8080';
			service = createService();
			expect((await service.getAdminSettings()).sandboxEnvConfigured).toBe(true);

			globalConfig.instanceAi.n8nSandboxServiceUrl = '';
			service = createService();
			expect((await service.getAdminSettings()).sandboxEnvConfigured).toBe(false);
		});

		it('reports search as env-configured for brave or searxng', async () => {
			expect((await service.getAdminSettings()).searchEnvConfigured).toBe(false);

			globalConfig.instanceAi.braveSearchApiKey = 'brave-key';
			expect((await service.getAdminSettings()).searchEnvConfigured).toBe(true);

			globalConfig.instanceAi.braveSearchApiKey = '';
			globalConfig.instanceAi.searxngUrl = 'http://searxng:8080';
			expect((await service.getAdminSettings()).searchEnvConfigured).toBe(true);
		});

		it('reports the Bedrock sign-in and endpoint variables as environment-managed fields', async () => {
			Object.assign(globalConfig.instanceAi, {
				model: 'aws-bedrock/us.anthropic.claude-opus-4-8',
				bedrockRegion: 'us-east-1',
				bedrockAccessKeyId: 'AKIAENV',
				bedrockSecretAccessKey: 'env-secret',
				bedrockEndpoint: 'https://vpce-1.bedrock-runtime.{region}.vpce.amazonaws.com',
				// Leftovers of another provider, which a Bedrock model does not read
				modelApiKey: '',
				modelUrl: 'https://stale.example.com/v1',
			});

			expect((await service.getAdminSettings()).envManaged.model).toMatchObject({
				provider: true,
				apiKey: true,
				baseUrl: true,
			});

			Object.assign(globalConfig.instanceAi, { bedrockSecretAccessKey: '', bedrockEndpoint: '' });
			expect((await service.getAdminSettings()).envManaged.model).toMatchObject({
				provider: false,
				apiKey: false,
				baseUrl: false,
			});
		});

		it('only exposes env-management booleans for server-managed values', async () => {
			globalConfig.instanceAi.modelApiKey = 'model-secret';
			globalConfig.instanceAi.braveSearchApiKey = 'search-secret';

			const settings = await service.getAdminSettings();
			const serialized = JSON.stringify(settings);

			expect(settings.envManaged.model.apiKey).toBe(true);
			expect(settings.envManaged.search.apiKey).toBe(true);
			expect(serialized).not.toContain('model-secret');
			expect(serialized).not.toContain('search-secret');
		});
	});

	describe('verification connection resolution', () => {
		beforeEach(() => {
			credentialsService.unredact.mockImplementation((_data, currentData) => currentData);
			instanceCredentialBroker.readAssigned.mockImplementation(async (policy) => {
				if (policy.id === INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id) {
					return {
						id: 'model-credential',
						name: 'Model',
						type: 'openAiApi',
						data: { apiKey: 'saved-model-key' },
					} as never;
				}
				if (policy.id === INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY.id) {
					return {
						id: 'sandbox-credential',
						name: 'Sandbox',
						type: 'httpHeaderAuth',
						data: { name: 'x-api-key', value: 'saved-sandbox-key' },
					} as never;
				}
				return {
					id: 'search-credential',
					name: 'Search',
					type: 'braveSearchApi',
					data: { apiKey: 'saved-search-key' },
				} as never;
			});
		});

		const verifyRedacted = {
			model: async () =>
				await service.resolveModelConnectionForVerification(
					{ type: 'openAiApi', data: { apiKey: '__redacted__' } },
					connectionManager,
				),
			sandbox: async () =>
				await service.resolveSandboxConnectionForVerification(
					{ type: 'httpHeaderAuth', data: { name: 'x-api-key', value: '__redacted__' } },
					connectionManager,
				),
			search: async () =>
				await service.resolveSearchConnectionForVerification(
					{ type: 'braveSearchApi', data: { apiKey: '__redacted__' } },
					connectionManager,
				),
		};

		it('restores redacted model, sandbox, and search fields on the server', async () => {
			await expect(verifyRedacted.model()).resolves.toEqual({
				type: 'openAiApi',
				data: { apiKey: 'saved-model-key' },
			});
			await expect(verifyRedacted.sandbox()).resolves.toEqual({
				type: 'httpHeaderAuth',
				data: { name: 'x-api-key', value: 'saved-sandbox-key' },
			});
			await expect(verifyRedacted.search()).resolves.toEqual({
				type: 'braveSearchApi',
				data: { apiKey: 'saved-search-key' },
			});
		});

		it.each([
			['from the connection that the draft names', 'other-credential', 'key-of-other-credential'],
			// A draft of a new connection has no saved fields
			['from no connection for a draft of a new connection', null, '__redacted__'],
		])('restores redacted model fields %s', async (_case, id, apiKey) => {
			instanceCredentialBroker.readAvailable.mockImplementation(async (_use, id) => ({
				id,
				name: 'Other',
				type: 'openAiApi',
				data: { apiKey: `key-of-${id}` },
			}));

			await expect(
				service.resolveModelConnectionForVerification(
					{ id, type: 'openAiApi', data: { apiKey: '__redacted__' } },
					connectionManager,
				),
			).resolves.toEqual({ type: 'openAiApi', data: { apiKey } });
		});

		it.each([
			['model', 'model-credential', 'openAiApi'],
			['sandbox', 'sandbox-credential', 'httpHeaderAuth'],
			['search', 'search-credential', 'braveSearchApi'],
		] as const)(
			'checks the credential policy of the user before it restores %s fields from the assigned credential',
			async (kind, id, type) => {
				const violation = new Error('Blocked by the credential policy');
				instanceCredentialBroker.enforceUse.mockRejectedValue(violation);

				await expect(verifyRedacted[kind]()).rejects.toBe(violation);
				expect(instanceCredentialBroker.enforceUse).toHaveBeenCalledWith(
					{ id, type },
					connectionManager,
				);
			},
		);

		it('checks the credential policy of the user before it restores fields from the connection that the draft names', async () => {
			instanceCredentialBroker.readAvailable.mockResolvedValue({
				id: 'other-credential',
				name: 'Other',
				type: 'openAiApi',
				data: { apiKey: 'key-of-other-credential' },
			});
			const violation = new Error('Blocked by the credential policy');
			instanceCredentialBroker.enforceUse.mockRejectedValue(violation);

			await expect(
				service.resolveModelConnectionForVerification(
					{ id: 'other-credential', type: 'openAiApi', data: { apiKey: '__redacted__' } },
					connectionManager,
				),
			).rejects.toBe(violation);
			expect(instanceCredentialBroker.enforceUse).toHaveBeenCalledWith(
				{ id: 'other-credential', type: 'openAiApi' },
				connectionManager,
			);
		});

		it.each([
			['a draft of a new connection', null, 'openAiApi'],
			['a draft of another type than the assigned connection', undefined, 'anthropicApi'],
		])('does not check the credential policy for %s', async (_case, id, type) => {
			await service.resolveModelConnectionForVerification(
				{ id, type, data: { apiKey: 'draft-key' } } as never,
				connectionManager,
			);

			expect(instanceCredentialBroker.enforceUse).not.toHaveBeenCalled();
		});

		it('does not check the credential policy for a draft with no hidden fields', async () => {
			// Nothing to restore, so the draft keeps its own values
			credentialsService.unredact.mockImplementation((data) => data);

			await expect(
				service.resolveModelConnectionForVerification(
					{ type: 'openAiApi', data: { apiKey: 'draft-key' } },
					connectionManager,
				),
			).resolves.toEqual({ type: 'openAiApi', data: { apiKey: 'draft-key' } });
			expect(instanceCredentialBroker.enforceUse).not.toHaveBeenCalled();
		});

		it('rejects a missing prepared connection', async () => {
			await expect(
				service.resolveModelConnectionForVerification(undefined as never, connectionManager),
			).rejects.toThrow('Prepared provider connection is missing');
		});
	});

	describe('model verification config', () => {
		it.each([
			['openai/original', 'replacement', 'openai/replacement'],
			['original', 'replacement', 'custom/replacement'],
			[
				{ kind: 'endpoint', id: 'anthropic/original', url: '', apiKey: 'key' },
				'replacement',
				{ kind: 'endpoint', id: 'anthropic/replacement', url: '', apiKey: 'key' },
			],
			[
				{ kind: 'endpoint', id: 'original', url: '', apiKey: 'key' },
				'replacement',
				{ kind: 'endpoint', id: 'custom/replacement', url: '', apiKey: 'key' },
			],
			[
				{
					kind: 'vertex-anthropic',
					id: 'google-vertex-anthropic/original',
					project: 'acme',
					location: 'us-east5',
				},
				'replacement',
				{
					kind: 'vertex-anthropic',
					id: 'google-vertex-anthropic/replacement',
					project: 'acme',
					location: 'us-east5',
				},
			],
			[
				{
					kind: 'google-vertex',
					id: 'google-vertex/original',
					project: 'acme',
					location: 'global',
					clientEmail: 'svc@acme.iam.gserviceaccount.com',
					privateKey: 'private-key',
				},
				'replacement',
				{
					kind: 'google-vertex',
					id: 'google-vertex/replacement',
					project: 'acme',
					location: 'global',
					clientEmail: 'svc@acme.iam.gserviceaccount.com',
					privateKey: 'private-key',
				},
			],
		] as const)(
			'replaces the selected model while keeping its provider',
			async (config, model, expected) => {
				vi.spyOn(service, 'resolveModelConfig').mockResolvedValue(config as never);

				await expect(
					service.resolveModelConfigForVerification(mock<User>(), model),
				).resolves.toEqual(expected);
			},
		);

		it('keeps the resolved config when no model is selected or the config is opaque', async () => {
			const opaqueConfig = { provider: 'custom' };
			const resolveModelConfig = vi
				.spyOn(service, 'resolveModelConfig')
				.mockResolvedValueOnce('openai/original')
				.mockResolvedValueOnce(opaqueConfig as never);

			await expect(service.resolveModelConfigForVerification(mock<User>())).resolves.toBe(
				'openai/original',
			);
			await expect(
				service.resolveModelConfigForVerification(mock<User>(), 'replacement'),
			).resolves.toBe(opaqueConfig);
			expect(resolveModelConfig).toHaveBeenCalledTimes(2);
		});

		it('builds and validates a model config from a draft connection', () => {
			expect(
				service.buildModelConfigForConnection(
					{ type: 'openAiApi', data: { apiKey: 'key' } },
					'gpt-5.4',
				),
			).toEqual({ kind: 'endpoint', id: 'openai/gpt-5.4', url: '', apiKey: 'key' });

			expect(() =>
				service.buildModelConfigForConnection(
					{ type: 'braveSearchApi', data: { apiKey: 'key' } },
					'gpt-5.4',
				),
			).toThrow('is not supported for the model');
			expect(() =>
				service.buildModelConfigForConnection({ type: 'openAiApi', data: {} }, 'gpt-5.4'),
			).toThrow('The field "apiKey" or "url" is required');
		});

		it('builds a model config that signs in as a Custom Model Endpoint credential does', async () => {
			const config = service.buildModelConfigForConnection(
				{
					type: 'customModelEndpointApi',
					data: {
						url: 'https://gateway.example.com/v1/',
						authentication: 'header',
						apiKey: 'gateway-key',
						authHeaderName: 'Ocp-Apim-Subscription-Key',
						gatewayHeaders: { headers: [{ name: 'x-team', value: 'platform' }] },
					},
				},
				'gpt-5.4',
			);

			expect(config).toMatchObject({
				kind: 'endpoint',
				id: 'openai/gpt-5.4',
				url: 'https://gateway.example.com/v1',
			});
			const baseFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
			if (typeof config !== 'object' || !('wrapFetch' in config)) throw new Error('no wrapper');
			// The client signs each request with its key before the transport sees it
			await config.wrapFetch?.(baseFetch)('https://gateway.example.com/v1/responses', {
				headers: { authorization: 'Bearer client-key' },
			});

			const sent = new Headers(baseFetch.mock.calls[0][1]?.headers);
			expect(Object.fromEntries(sent)).toEqual({
				'ocp-apim-subscription-key': 'gateway-key',
				'x-team': 'platform',
			});
		});

		it('requires a usable base URL on a Custom Model Endpoint connection', () => {
			expect(() =>
				service.buildModelConfigForConnection(
					{ type: 'customModelEndpointApi', data: { apiKey: 'key' } },
					'gpt-5.4',
				),
			).toThrow('The field "url" is required');
			// The check that the nodes of this credential make applies here too
			expect(() =>
				service.buildModelConfigForConnection(
					{
						type: 'customModelEndpointApi',
						data: { url: 'https://name:secret@gateway.example.com/v1', authentication: 'none' },
					},
					'gpt-5.4',
				),
			).toThrow('carries a user name or a password');
			// A save applies the same check, so a connection that cannot run is not stored
			expect(() =>
				INSTANCE_AI_MODEL_CREDENTIAL_POLICY.validate?.({
					type: 'customModelEndpointApi',
					data: { url: 'https://gateway.example.com/v1', authentication: 'oauth2', tokenUrl: '' },
				}),
			).toThrow('no usable Token URL');
		});

		it('builds a Bedrock model config from a draft connection of each AWS credential type', () => {
			expect(
				service.buildModelConfigForConnection(
					{
						type: 'aws',
						data: {
							region: 'eu-central-1',
							accessKeyId: 'AKIAEXAMPLE',
							secretAccessKey: 'secret',
							temporaryCredentials: true,
							sessionToken: 'session',
							customEndpoints: true,
							bedrockRuntimeEndpoint: 'https://vpce-1.bedrock-runtime.{region}.vpce.amazonaws.com/',
						},
					},
					'eu.anthropic.claude-sonnet-4-5',
				),
			).toEqual({
				kind: 'aws-bedrock',
				id: 'aws-bedrock/eu.anthropic.claude-sonnet-4-5',
				region: 'eu-central-1',
				accessKeyId: 'AKIAEXAMPLE',
				secretAccessKey: 'secret',
				sessionToken: 'session',
				baseURL: 'https://vpce-1.bedrock-runtime.eu-central-1.vpce.amazonaws.com',
			});

			expect(
				service.buildModelConfigForConnection(
					{
						type: 'awsAssumeRole',
						data: {
							region: 'us-east-1',
							roleArn: 'arn:aws:iam::123456789012:role/bedrock',
							externalId: 'external-id',
							roleSessionName: 'n8n-session',
							stsAccessKeyId: 'AKIASTS',
							stsSecretAccessKey: 'sts-secret',
						},
					},
					'us.anthropic.claude-sonnet-4-5',
				),
			).toEqual({
				kind: 'aws-bedrock',
				id: 'aws-bedrock/us.anthropic.claude-sonnet-4-5',
				region: 'us-east-1',
				baseURL: 'https://bedrock-runtime.us-east-1.amazonaws.com',
				credentialProvider: expect.any(Function),
			});
		});

		it.each([
			[
				'aws',
				{ region: 'us-east-1', accessKeyId: 'AKIA' },
				'The field "secretAccessKey" is required',
			],
			[
				'aws',
				{ region: 'mars-north-1', accessKeyId: 'AKIA', secretAccessKey: 'secret' },
				'Unsupported AWS region',
			],
			[
				'aws',
				{
					region: 'us-east-1',
					accessKeyId: 'AKIA',
					secretAccessKey: 'secret',
					customEndpoints: true,
					bedrockRuntimeEndpoint: 'https://user:pass@bedrock.example.com',
				},
				'The Bedrock endpoint carries a user name or a password',
			],
			[
				'awsAssumeRole',
				{
					region: 'us-east-1',
					roleArn: 'arn:aws:iam::123456789012:role/bedrock',
					roleSessionName: 'n8n-session',
					useSystemCredentialsForRole: true,
				},
				'External ID is required',
			],
			[
				'googleVertexAiApi',
				{ email: 'svc@acme.iam.gserviceaccount.com', privateKey: 'private-key' },
				'Google Cloud project ID is required',
			],
			[
				'azureOpenAiApi',
				{ resourceName: 'acme', apiKey: 'az-key' },
				'The Assistant supports only Microsoft Foundry endpoints',
			],
			[
				'azureEntraCognitiveServicesOAuth2Api',
				{
					endpointType: 'foundry',
					foundryEndpoint: 'https://acme.services.ai.azure.com/openai/v1',
					clientId: 'client-id',
					clientSecret: 'client-secret',
				},
				'Tenant ID is required',
			],
		])('refuses to save a %s connection that cannot sign in (%j)', (type, data, message) => {
			expect(() => INSTANCE_AI_MODEL_CREDENTIAL_POLICY.validate?.({ type, data })).toThrow(message);
		});

		describe('Microsoft Foundry', () => {
			const foundryEndpoint = 'https://acme.services.ai.azure.com/openai/v1';
			// The editor stores only the values that differ from the defaults of the type
			const apiKeyConnection = {
				type: 'azureOpenAiApi',
				data: { endpointType: 'foundry', foundryEndpoint, apiKey: 'az-key' },
			};

			afterEach(() => Container.reset());

			it.each([
				{
					deployment: 'anthropic/claude-opus-5-5',
					apiFormat: undefined,
					expected: {
						id: 'azure-openai/anthropic/claude-opus-5-5',
						catalogModelId: 'azure-openai/claude-opus-5-5',
					},
				},
				{
					deployment: 'glm-5',
					apiFormat: undefined,
					expected: { id: 'azure-openai/glm-5' },
				},
				{
					deployment: 'glm-5',
					apiFormat: 'responses' as const,
					expected: { id: 'azure-openai/glm-5', apiStyle: 'responses' },
				},
				{
					deployment: 'gpt-6-luna',
					apiFormat: 'auto' as const,
					expected: { id: 'azure-openai/gpt-6-luna', apiStyle: 'responses' },
				},
				{
					deployment: 'gpt-6-luna',
					apiFormat: 'chat' as const,
					expected: { id: 'azure-openai/gpt-6-luna' },
				},
			])(
				'builds the deployment $deployment with the API format $apiFormat',
				({ deployment, apiFormat, expected }) => {
					expect(
						service.buildModelConfigForConnection(apiKeyConnection, deployment, apiFormat),
					).toEqual({
						kind: 'azure-openai',
						endpointType: 'foundry',
						baseURL: foundryEndpoint,
						apiKey: 'az-key',
						...expected,
					});
				},
			);

			it('signs in with Entra ID under the outbound policy of the instance', () => {
				const ssrfProtectionService = mock<SsrfProtectionService>();
				Container.set(SsrfProtectionConfig, mock<SsrfProtectionConfig>({ enabled: true }));
				Container.set(SsrfProtectionService, ssrfProtectionService);

				expect(
					service.buildModelConfigForConnection(
						{
							type: 'azureEntraCognitiveServicesOAuth2Api',
							data: {
								endpointType: 'foundry',
								foundryEndpoint,
								tenantId: 'acme.onmicrosoft.com',
								clientId: 'client-id',
								clientSecret: 'client-secret',
							},
						},
						'gpt-6-luna',
					),
				).toEqual({
					kind: 'azure-openai',
					id: 'azure-openai/gpt-6-luna',
					endpointType: 'foundry',
					baseURL: foundryEndpoint,
					oauthClientId: 'client-id',
					oauthClientSecret: 'client-secret',
					oauthAccessTokenUrl:
						'https://login.microsoftonline.com/acme.onmicrosoft.com/oauth2/token',
					oauthScope: 'openid offline_access',
					oauthAuthentication: 'body',
					ssrfBridge: ssrfProtectionService,
					apiStyle: 'responses',
				});
			});
		});

		it('applies the chosen API format to a Custom Model Endpoint connection', () => {
			expect(
				service.buildModelConfigForConnection(
					{
						type: 'customModelEndpointApi',
						data: { url: 'https://gateway.example.com/v1', authentication: 'none' },
					},
					'gateway-model',
					'chat',
				),
			).toMatchObject({ id: 'openai/gateway-model', apiStyle: 'chat' });
		});

		it('builds a model config from an instance credential that is not assigned', async () => {
			instanceCredentialBroker.resolveAvailableForUse.mockResolvedValue({
				id: 'cred-1',
				name: 'Gateway',
				type: 'openAiApi',
				data: { apiKey: 'key' },
			});

			const user = mock<User>();
			await expect(
				service.buildModelConfigForCredential(user, 'cred-1', 'gpt-5.4'),
			).resolves.toEqual({
				kind: 'endpoint',
				id: 'openai/gpt-5.4',
				url: '',
				apiKey: 'key',
			});
			expect(instanceCredentialBroker.resolveAvailableForUse).toHaveBeenCalledWith(
				INSTANCE_AI_MODEL_CREDENTIAL_POLICY,
				'cred-1',
				user,
			);
		});

		it('adds the headers of the environment to the environment model config', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			Object.assign(globalConfig.instanceAi, {
				model: 'openai/gpt-4',
				modelUrl: 'https://model.example.com/v1',
				modelApiKey: 'model-key',
				modelHeaders: '{"x-team":"platform","x-env":"prod"}',
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'endpoint',
				id: 'openai/gpt-4',
				url: 'https://model.example.com/v1',
				apiKey: 'model-key',
				headers: { 'x-team': 'platform', 'x-env': 'prod' },
			});

			// An entry that is not a valid HTTP header is left out
			globalConfig.instanceAi.modelHeaders = '{"x team":"platform","x-env":"prod","x-count":1}';
			await expect(service.resolveModelConfig(mock<User>())).resolves.toMatchObject({
				headers: { 'x-env': 'prod' },
			});
			expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('x team, x-count'));

			globalConfig.instanceAi.modelHeaders = '["not","an","object"]';
			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'endpoint',
				id: 'openai/gpt-4',
				url: 'https://model.example.com/v1',
				apiKey: 'model-key',
			});
			globalConfig.instanceAi.modelHeaders = '';
		});

		it('builds model configs from environment URL and API key combinations', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			Object.assign(globalConfig.instanceAi, {
				model: 'openai/gpt-4',
				modelUrl: 'https://model.example.com/v1',
				modelApiKey: 'model-key',
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'endpoint',
				id: 'openai/gpt-4',
				url: 'https://model.example.com/v1',
				apiKey: 'model-key',
			});

			globalConfig.instanceAi.modelUrl = '';
			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'endpoint',
				id: 'openai/gpt-4',
				url: '',
				apiKey: 'model-key',
			});

			globalConfig.instanceAi.modelApiKey = '';
			await expect(service.resolveModelConfig(mock<User>())).resolves.toBe('openai/gpt-4');
		});

		describe('with a model API format', () => {
			const url = 'https://gateway.example.com/v1';
			const endpoint = { kind: 'endpoint', url, apiKey: 'key' };

			afterEach(() => {
				globalConfig.instanceAi.modelApiFormat = 'auto';
			});

			const settingsConfig = (modelName: string) =>
				service.buildModelConfigForConnection(
					{ type: 'openAiApi', data: { apiKey: 'key', url } },
					modelName,
				);
			const environmentConfig = async (model: string) => {
				aiService.isProxyEnabled.mockReturnValue(false);
				Object.assign(globalConfig.instanceAi, { model, modelUrl: url, modelApiKey: 'key' });
				return await service.resolveModelConfig(mock<User>());
			};

			it.each([
				{ format: 'auto', pin: {} },
				{ format: 'chat', pin: { apiStyle: 'chat' } },
				{ format: 'responses', pin: { apiStyle: 'responses', statelessResponses: true } },
			] as const)(
				'pins only the models with an automatic choice for the format $format',
				async ({ format, pin }) => {
					globalConfig.instanceAi.modelApiFormat = format;
					const model = { ...endpoint, id: 'openai/gateway-model', ...pin };

					expect(settingsConfig('gateway-model')).toEqual(model);
					await expect(environmentConfig('openai/gateway-model')).resolves.toEqual(model);
					// These models use Chat Completions only, so no value changes them.
					expect(settingsConfig('moonshotai/Kimi-K3')).toEqual({
						...endpoint,
						id: 'custom/moonshotai/Kimi-K3',
						supportsStructuredOutputs: true,
					});
					await expect(environmentConfig('gateway-model')).resolves.toEqual({
						...endpoint,
						id: 'custom/gateway-model',
					});
				},
			);

			const saveModel = async (modelApiFormat: 'auto' | 'responses' | 'chat') => {
				const credential = { id: 'cred-1', name: 'Admin model', type: 'openAiApi' };
				instanceCredentialBroker.resolveForUse.mockResolvedValue({
					...credential,
					data: { apiKey: 'key', url },
				});
				instanceCredentialBroker.assignForUse.mockResolvedValue(credential);
				return await service.updateAdminSettings({
					modelCredentialId: credential.id,
					modelName: 'gateway-model',
					modelApiFormat,
				});
			};

			it('pins the saved model to the format saved in Settings', async () => {
				const saved = await saveModel('chat');

				expect(saved.modelApiFormat).toBe('chat');
				await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
					...endpoint,
					id: 'openai/gateway-model',
					apiStyle: 'chat',
				});
			});

			it('keeps the saved format when an update leaves it out', async () => {
				await saveModel('chat');
				instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('cred-1');

				const updated = await service.updateAdminSettings({ modelName: 'other-model' });

				expect(updated.modelApiFormat).toBe('chat');
				await expect(service.resolveModelConfig(mock<User>())).resolves.toMatchObject({
					id: 'openai/other-model',
					apiStyle: 'chat',
				});
			});

			it('lets the environment format win over the format saved in Settings', async () => {
				await saveModel('chat');
				globalConfig.instanceAi.modelApiFormat = 'responses';

				await expect(service.resolveModelConfig(mock<User>())).resolves.toMatchObject({
					apiStyle: 'responses',
				});
				expect((await service.getAdminSettings()).envManaged.model.apiFormat).toBe(true);
				await expect(service.updateAdminSettings({ modelApiFormat: 'auto' })).rejects.toThrow(
					'Cannot update environment-managed fields: modelApiFormat',
				);
			});

			it.each([
				[
					'the environment',
					async () => {
						globalConfig.instanceAi.modelApiFormat = 'chat';
						return await environmentConfig('openai/gateway-model');
					},
				],
				[
					'Settings',
					async () => {
						await saveModel('chat');
						return await service.resolveModelConfig(mock<User>());
					},
				],
			])('pins the utility model and the approval judge to the format from %s', async (_, main) => {
				Object.assign(globalConfig.instanceAi, {
					utilityModel: 'gateway-small',
					approvalJudgeModel: 'gateway-judge',
				});
				const mainModel = await main();
				const modelService = new InstanceAiModelService(
					service,
					aiService,
					mock<OutboundHttp>(),
					logger,
					globalConfig.instanceAi,
				);
				const user = mock<User>();
				const pinned = { ...endpoint, apiStyle: 'chat' };

				await expect(modelService.resolveUtilityModelConfig(user, mainModel, {})).resolves.toEqual({
					...pinned,
					id: 'openai/gateway-small',
				});
				await expect(
					modelService.resolveApprovalJudgeModelConfig(user, mainModel, {}),
				).resolves.toEqual({ ...pinned, id: 'openai/gateway-judge' });
			});

			it('applies a format only to an OpenAI-compatible model on a custom URL', async () => {
				globalConfig.instanceAi.modelApiFormat = 'responses';

				expect(
					service.buildModelConfigForConnection(
						{ type: 'openAiApi', data: { apiKey: 'key' } },
						'gpt-5.4',
					),
				).toEqual({ kind: 'endpoint', id: 'openai/gpt-5.4', url: '', apiKey: 'key' });
				expect(
					service.buildModelConfigForConnection(
						{ type: 'anthropicApi', data: { apiKey: 'key', url } },
						'gateway-model',
					),
				).toEqual({ ...endpoint, id: 'anthropic/gateway-model' });
				await expect(environmentConfig('anthropic/gateway-model')).resolves.toEqual({
					...endpoint,
					id: 'anthropic/gateway-model',
				});
				await expect(environmentConfig('custom/gateway-model')).resolves.toEqual({
					...endpoint,
					id: 'custom/gateway-model',
				});
			});
		});

		it('builds google-vertex-anthropic configs from Vertex environment variables', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex-anthropic/claude-opus-4-8');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex-anthropic/claude-opus-4-8',
				modelUrl: '',
				modelApiKey: '',
				vertexProjectId: 'instance-ai-494613',
				vertexLocation: 'global',
				vertexServiceAccountJson: '{"client_email":"svc@example.com","private_key":"k"}',
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'vertex-anthropic',
				id: 'google-vertex-anthropic/claude-opus-4-8',
				project: 'instance-ai-494613',
				location: 'global',
				googleCredentials: '{"client_email":"svc@example.com","private_key":"k"}',
			});
		});

		it('derives the Vertex project from service-account JSON when env project is unset', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex-anthropic/claude-opus-4-8');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex-anthropic/claude-opus-4-8',
				modelUrl: '',
				modelApiKey: '',
				vertexProjectId: '',
				vertexLocation: '',
				vertexServiceAccountJson:
					'{"project_id":"from-json","client_email":"svc@example.com","private_key":"k"}',
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'vertex-anthropic',
				id: 'google-vertex-anthropic/claude-opus-4-8',
				project: 'from-json',
				location: 'global',
				googleCredentials:
					'{"project_id":"from-json","client_email":"svc@example.com","private_key":"k"}',
			});
		});

		it('falls back to GOOGLE_VERTEX_LOCATION when the n8n Vertex location env is empty', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex-anthropic/claude-opus-4-8');
			vi.stubEnv('GOOGLE_VERTEX_LOCATION', 'us-east5');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex-anthropic/claude-opus-4-8',
				modelUrl: '',
				modelApiKey: '',
				vertexProjectId: 'instance-ai-494613',
				vertexLocation: '',
				vertexServiceAccountJson: '{"client_email":"svc@example.com","private_key":"k"}',
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toMatchObject({
				location: 'us-east5',
			});
		});

		it('builds google-vertex configs from Vertex environment variables', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex/gemini-3-flash-preview');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex/gemini-3-flash-preview',
				modelUrl: '',
				modelApiKey: '',
				vertexProjectId: 'instance-ai-494613',
				vertexLocation: 'global',
				vertexServiceAccountJson: '{"client_email":"svc@example.com","private_key":"k"}',
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'google-vertex',
				id: 'google-vertex/gemini-3-flash-preview',
				project: 'instance-ai-494613',
				location: 'global',
				clientEmail: 'svc@example.com',
				privateKey: 'k',
			});
		});

		it('derives the google-vertex project from service-account JSON when env project is unset', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex/claude-opus-5-5');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex/claude-opus-5-5',
				modelUrl: '',
				modelApiKey: '',
				vertexProjectId: '',
				vertexLocation: '',
				vertexServiceAccountJson:
					'{"project_id":"from-json","client_email":"svc@example.com","private_key":"k"}',
			});

			await expect(service.resolveModelConfig(mock<User>())).resolves.toEqual({
				kind: 'google-vertex',
				id: 'google-vertex/claude-opus-5-5',
				project: 'from-json',
				location: 'global',
				clientEmail: 'svc@example.com',
				privateKey: 'k',
			});
		});

		it('logs a warning when google-vertex service-account JSON cannot be parsed', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex/gemini-3-flash-preview');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex/gemini-3-flash-preview',
				modelUrl: '',
				modelApiKey: '',
				vertexProjectId: 'instance-ai-494613',
				vertexLocation: 'global',
				vertexServiceAccountJson: '{"client_email":"svc@example.com","private_key":"line1\nline2"}',
			});

			await service.resolveModelConfig(mock<User>());

			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON'),
			);
		});

		it('logs a warning when google-vertex service-account JSON is missing required fields', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			vi.stubEnv('N8N_INSTANCE_AI_MODEL', 'google-vertex/gemini-3-flash-preview');
			Object.assign(globalConfig.instanceAi, {
				model: 'google-vertex/gemini-3-flash-preview',
				modelUrl: '',
				modelApiKey: '',
				vertexProjectId: 'instance-ai-494613',
				vertexLocation: 'global',
				vertexServiceAccountJson: '{"project_id":"instance-ai-494613"}',
			});

			await service.resolveModelConfig(mock<User>());

			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('missing client_email or private_key'),
			);
		});
	});

	describe('isSetupCompleted', () => {
		it('is complete on managed deployments', async () => {
			globalConfig.deployment.type = 'cloud';
			await expect(service.isSetupCompleted()).resolves.toBe(true);

			globalConfig.deployment.type = 'default';
			aiService.isProxyEnabled.mockReturnValue(true);
			await expect(service.isSetupCompleted()).resolves.toBe(true);
			expect(instanceCredentialBroker.getAssignedCredentialId).not.toHaveBeenCalled();
		});

		it('accepts a setup fully configured through environment variables', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			Object.assign(globalConfig.instanceAi, {
				modelApiKey: 'model-key',
				sandboxEnabled: true,
				sandboxProvider: 'daytona',
				daytonaApiKey: 'sandbox-key',
				braveSearchApiKey: 'search-key',
			});
			service = createService();

			await expect(service.isSetupCompleted()).resolves.toBe(true);
		});

		it('accepts Daytona and search credential assignments', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			persistedSettingsValue = JSON.stringify({
				modelName: 'gpt-5.4',
				sandboxEnabled: true,
				sandboxProvider: 'daytona',
			});
			instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) => {
				if (policy.id === INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id) return 'model-credential';
				if (policy.id === INSTANCE_AI_DAYTONA_CREDENTIAL_POLICY.id) return 'sandbox-credential';
				if (policy.id === INSTANCE_AI_SEARCH_CREDENTIAL_POLICY.id) return 'search-credential';
				return null;
			});
			await service.reloadFromDb();

			await expect(service.isSetupCompleted()).resolves.toBe(true);
		});

		it('requires an explicit web-search decision after model and sandbox are configured', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			persistedSettingsValue = JSON.stringify({
				modelName: 'gpt-5.4',
				sandboxEnabled: true,
				sandboxProvider: 'n8n-sandbox',
			});
			instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) => {
				if (policy.id === INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id) return 'model-credential';
				if (policy.id === INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY.id) {
					return 'sandbox-credential';
				}
				return null;
			});

			await expect(service.isSetupCompleted()).resolves.toBe(false);

			persistedSettingsValue = JSON.stringify({
				modelName: 'gpt-5.4',
				sandboxEnabled: true,
				sandboxProvider: 'n8n-sandbox',
				searchDisabled: true,
			});
			await service.reloadFromDb();

			await expect(service.isSetupCompleted()).resolves.toBe(true);
		});
	});

	describe('isModelConfigured', () => {
		it('has a model on managed deployments', async () => {
			globalConfig.deployment.type = 'cloud';
			await expect(service.isModelConfigured()).resolves.toBe(true);

			globalConfig.deployment.type = 'default';
			aiService.isProxyEnabled.mockReturnValue(true);
			await expect(service.isModelConfigured()).resolves.toBe(true);
		});

		it('accepts a model from environment variables', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			Object.assign(globalConfig.instanceAi, { modelApiKey: 'model-key' });
			service = createService();

			await expect(service.isModelConfigured()).resolves.toBe(true);
		});

		it('accepts a model selected through the admin UI, without sandbox or search', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			persistedSettingsValue = JSON.stringify({ modelName: 'gpt-5.4' });
			instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
				policy.id === INSTANCE_AI_MODEL_CREDENTIAL_POLICY.id ? 'model-credential' : null,
			);
			await service.reloadFromDb();

			await expect(service.isModelConfigured()).resolves.toBe(true);
			// The rest of setup is still outstanding — a conversation only needs the model.
			await expect(service.isSetupCompleted()).resolves.toBe(false);
		});

		it('rejects a model name with no credential behind it', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			persistedSettingsValue = JSON.stringify({ modelName: 'gpt-5.4' });
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue(null);
			await service.reloadFromDb();

			await expect(service.isModelConfigured()).resolves.toBe(false);
		});

		it('rejects an instance with nothing configured', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue(null);

			await expect(service.isModelConfigured()).resolves.toBe(false);
		});
	});

	describe('service credential assignments', () => {
		it('reads service credential selections from broker assignments', async () => {
			const assignments: Record<string, string> = {
				'instance-ai:sandbox:daytona': 'daytona-cred',
				'instance-ai:sandbox:n8n': 'sandbox-cred',
				'instance-ai:search': 'search-cred',
			};
			instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (credentialUse) => {
				return assignments[credentialUse.id] ?? null;
			});

			await expect(service.getAdminSettings()).resolves.toMatchObject({
				daytonaCredentialId: 'daytona-cred',
				n8nSandboxCredentialId: 'sandbox-cred',
				searchCredentialId: 'search-cred',
			});
		});

		it('hides stored assignments when environment connections are active', async () => {
			Object.assign(globalConfig.instanceAi, {
				modelApiKey: 'model-environment-key',
				n8nSandboxServiceUrl: 'http://sandbox-api:8080',
				braveSearchApiKey: 'search-environment-key',
			});
			service = createService();
			instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (credentialUse) => {
				return `${credentialUse.id}-credential`;
			});

			await expect(service.getAdminSettings()).resolves.toMatchObject({
				modelCredentialId: null,
				daytonaCredentialId: null,
				n8nSandboxCredentialId: null,
				searchCredentialId: null,
			});
		});

		it('exposes n8n Sandbox assignments when the assistant proxy is enabled', async () => {
			aiService.isProxyEnabled.mockReturnValue(true);
			instanceCredentialBroker.getAssignedCredentialId.mockResolvedValue('sandbox-cred');
			instanceCredentialBroker.listForUse.mockResolvedValue([
				{ id: 'sandbox-cred', name: 'n8n Sandbox', type: 'httpHeaderAuth' },
			] as never);

			await expect(service.getAdminSettings()).resolves.toMatchObject({
				daytonaCredentialId: null,
				n8nSandboxCredentialId: 'sandbox-cred',
				searchCredentialId: null,
			});
			await expect(service.listInstanceServiceCredentials()).resolves.toEqual([
				{ id: 'sandbox-cred', name: 'n8n Sandbox', type: 'httpHeaderAuth' },
			]);
			expect(instanceCredentialBroker.listForUse).toHaveBeenCalledOnce();
			expect(instanceCredentialBroker.listForUse).toHaveBeenCalledWith(
				INSTANCE_AI_N8N_SANDBOX_CREDENTIAL_POLICY,
			);
		});
	});

	describe('getTrustedDomains', () => {
		const setTrustedDomainsConfig = (
			defaultTrustedDomainsEnabled: boolean,
			trustedDomains: string[],
		) => {
			Object.assign(globalConfig.instanceAi, { defaultTrustedDomainsEnabled, trustedDomains });
			service = createService();
		};

		it('returns the built-in list by default', () => {
			expect(service.getTrustedDomains()).toEqual(ALLOWED_DOMAINS);
		});

		it('adds the configured domains to the built-in list', () => {
			setTrustedDomainsConfig(true, ['wiki.example.com']);

			const domains = service.getTrustedDomains();

			expect(domains.has('wiki.example.com')).toBe(true);
			expect(domains.size).toBe(ALLOWED_DOMAINS.size + 1);
		});

		it('uses only the configured domains when the built-in list is off', () => {
			setTrustedDomainsConfig(false, [' *.Example.com ', 'https://docs.acme.io/guide']);

			expect(service.getTrustedDomains()).toEqual(new Set(['example.com', 'docs.acme.io']));
		});

		it('trusts no domain when the built-in list is off and no domains are configured', () => {
			setTrustedDomainsConfig(false, []);

			expect(service.getTrustedDomains().size).toBe(0);
		});

		it('warns about entries that are not domains and drops them', () => {
			setTrustedDomainsConfig(false, ['docs.example.com', 'a*b.example.com']);

			expect(service.getTrustedDomains()).toEqual(new Set(['docs.example.com']));
			expect(logger.warn).toHaveBeenCalledWith(
				'Ignoring invalid entries in N8N_INSTANCE_AI_TRUSTED_DOMAINS',
				{ entries: ['a*b.example.com'] },
			);
		});

		it('checks the trusted domains at startup', async () => {
			setTrustedDomainsConfig(false, ['a*b.example.com']);

			await service.loadFromDb();

			expect(logger.warn).toHaveBeenCalledWith(
				'Ignoring invalid entries in N8N_INSTANCE_AI_TRUSTED_DOMAINS',
				{ entries: ['a*b.example.com'] },
			);
		});
	});

	describe('MCP tool permissions', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
		});

		it('defaults read tools to always allow and write tools to require approval', async () => {
			expect(service.getMcpToolPermissions()).toEqual({
				categories: { read: 'always_allow', write: 'require_approval' },
			});
		});

		it('persists and reflects an update', async () => {
			const result = await service.updateAdminSettings({
				permissions: { mcpRead: 'blocked', mcpWrite: 'always_allow' },
			});

			expect(result.permissions).toMatchObject({
				mcpRead: 'blocked',
				mcpWrite: 'always_allow',
			});
			expect(service.getMcpToolPermissions()).toEqual({
				categories: { read: 'blocked', write: 'always_allow' },
			});
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					value: expect.stringContaining('"mcpRead":"blocked","mcpWrite":"always_allow"'),
				}),
				['key'],
			);
		});

		it('loads persisted category permissions without global tool overrides', async () => {
			persistedSettingsValue = JSON.stringify({
				permissions: {
					mcpRead: 'blocked',
					mcpWrite: 'require_approval',
				},
			});

			await service.loadFromDb();

			expect(service.getMcpToolPermissions()).toEqual({
				categories: { read: 'blocked', write: 'require_approval' },
			});
		});
	});

	describe('executeNode permission', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
		});

		const persistPermissions = async (permissions: Record<string, string>) => {
			settingsRepository.findByKey.mockResolvedValue({
				key: 'instanceAi.settings',
				value: JSON.stringify({ permissions }),
				loadOnStartup: true,
			} as never);

			await service.loadFromDb();
		};

		it('defaults to require_approval', async () => {
			expect((await service.getAdminSettings()).permissions.executeNode).toBe('require_approval');
		});

		it('persists and reflects an update', async () => {
			const result = await service.updateAdminSettings({
				permissions: { executeNode: 'always_allow' },
			});

			expect(result.permissions.executeNode).toBe('always_allow');
			expect((await service.getAdminSettings()).permissions.executeNode).toBe('always_allow');
			expect(settingsRepository.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					value: expect.stringContaining('"executeNode":"always_allow"'),
				}),
				['key'],
			);
		});

		it('inherits a blocked runWorkflow from settings saved before the scope existed', async () => {
			await persistPermissions({ runWorkflow: 'blocked' });

			expect((await service.getAdminSettings()).permissions.executeNode).toBe('blocked');
		});

		it('does not inherit an always_allow runWorkflow', async () => {
			await persistPermissions({ runWorkflow: 'always_allow' });

			expect((await service.getAdminSettings()).permissions.executeNode).toBe('require_approval');
		});

		it('keeps an explicitly persisted value over the runWorkflow fallback', async () => {
			await persistPermissions({ runWorkflow: 'blocked', executeNode: 'always_allow' });

			expect((await service.getAdminSettings()).permissions.executeNode).toBe('always_allow');
		});
	});

	describe('createPreference permission', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
		});

		it('fills createPreference with its default when a persisted row predates the key', async () => {
			// Reuse the existing persisted-settings fixture pattern in this file: a
			// stored permissions object that omits `createPreference`.
			const persisted: Partial<InstanceAiPermissions> = { ...DEFAULT_INSTANCE_AI_PERMISSIONS };
			delete persisted.createPreference;
			settingsRepository.findByKey.mockResolvedValue({
				key: 'instanceAi.settings',
				value: JSON.stringify({ permissions: persisted }),
				loadOnStartup: true,
			} as never);

			await service.loadFromDb();

			expect(service.getPermissions().createPreference).toBe('always_allow');
		});
	});

	describe('assistant-settings-updated event', () => {
		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
		});

		it('emits on every successful update', async () => {
			await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-settings-updated',
				expect.any(Object),
			);
		});

		it('does not flag mcpSettingsChanged for unrelated field changes', async () => {
			await service.updateAdminSettings({ permissions: { createWorkflow: 'always_allow' } });

			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-settings-updated',
				expect.objectContaining({ mcpSettingsChanged: false }),
			);
		});

		it('flags mcpSettingsChanged when mcpAccessEnabled changes', async () => {
			await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-settings-updated',
				expect.objectContaining({ mcpSettingsChanged: true }),
			);
		});

		it('flags mcpSettingsChanged when MCP tool permissions change', async () => {
			await service.updateAdminSettings({
				permissions: { mcpRead: 'blocked' },
			});

			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-settings-updated',
				expect.objectContaining({ mcpSettingsChanged: true }),
			);
		});

		it('does not flag mcpSettingsChanged when mcpAccessEnabled is set to the same value', async () => {
			await service.updateAdminSettings({ mcpAccessEnabled: true });

			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-settings-updated',
				expect.objectContaining({ mcpSettingsChanged: false }),
			);
		});

		it('does not fail a committed update when a local event listener throws', async () => {
			eventService.emit.mockImplementationOnce(() => {
				throw new Error('listener failed');
			});

			await expect(service.updateAdminSettings({ mcpAccessEnabled: false })).resolves.toBeDefined();
			expect(logger.warn).toHaveBeenCalledWith('Failed to apply local settings event', {
				error: 'listener failed',
			});
		});
	});

	describe('assistant-admin-settings-saved event', () => {
		// Saves that change a connection or the sandbox URL need this scope.
		const admin = mock<User>({
			id: 'admin-1',
			role: { scopes: [{ slug: 'credential:manageInstance' }] },
		});

		beforeEach(() => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);
		});

		it('names the admin and the values that changed', async () => {
			await service.updateAdminSettings(
				{ mcpAccessEnabled: false, modelCredentialId: 'model-cred', modelName: 'gpt-4' },
				admin,
			);

			expect(eventService.emit).toHaveBeenCalledWith('assistant-admin-settings-saved', {
				user: expect.objectContaining({ id: 'admin-1' }),
				settingsChanged: {
					mcpAccessEnabled: { from: true, to: false },
					modelCredentialId: { from: null, to: 'model-cred' },
					modelName: { from: null, to: 'gpt-4' },
				},
				connectionsUpdated: [],
			});
		});

		it('records a change of the model API format', async () => {
			persistedSettingsValue = JSON.stringify({ modelApiFormat: 'auto' });

			await service.updateAdminSettings({ modelApiFormat: 'chat' }, admin);

			expect(eventService.emit).toHaveBeenCalledWith('assistant-admin-settings-saved', {
				user: expect.objectContaining({ id: 'admin-1' }),
				settingsChanged: { modelApiFormat: { from: 'auto', to: 'chat' } },
				connectionsUpdated: [],
			});
		});

		it('does not record the default model API format as a change when none was saved', async () => {
			await service.updateAdminSettings({ modelApiFormat: 'auto' }, admin);

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'assistant-admin-settings-saved',
				expect.anything(),
			);
		});

		it('does not emit for a save that changes nothing', async () => {
			await service.updateAdminSettings({ mcpAccessEnabled: true }, admin);

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'assistant-admin-settings-saved',
				expect.anything(),
			);
		});

		it('does not emit without a user', async () => {
			await service.updateAdminSettings({ mcpAccessEnabled: false });

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'assistant-admin-settings-saved',
				expect.anything(),
			);
		});

		it('names the connection when a save only replaces its key', async () => {
			persistedSettingsValue = JSON.stringify({ modelName: 'gpt-5' });
			instanceCredentialBroker.getAssignedCredentialId.mockImplementation(async (policy) =>
				policy.id === 'instance-ai:model' ? 'cred-1' : null,
			);
			instanceCredentialBroker.readAssigned.mockResolvedValue({
				id: 'cred-1',
				name: 'n8n Assistant model',
				type: 'openAiApi',
				data: { apiKey: 'old-key' },
			});

			await service.updateAdminSettings(
				{ modelConnection: { type: 'openAiApi', data: { apiKey: 'new-key' } }, modelName: 'gpt-5' },
				admin,
			);

			expect(eventService.emit).toHaveBeenCalledWith('assistant-admin-settings-saved', {
				user: expect.objectContaining({ id: 'admin-1' }),
				settingsChanged: {},
				connectionsUpdated: ['model'],
			});
		});

		it('compares with the saved settings, not a stale local copy', async () => {
			// Another main saved this value, and this main has not reloaded yet.
			persistedSettingsValue = JSON.stringify({ mcpAccessEnabled: false });

			await service.updateAdminSettings({ mcpAccessEnabled: false }, admin);

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'assistant-admin-settings-saved',
				expect.anything(),
			);
		});

		it('records a change of the token in the sandbox URL without the token', async () => {
			persistedSettingsValue = JSON.stringify({
				n8nSandboxServiceUrl: 'https://sandbox.example.com/api?token=old',
			});

			await service.updateAdminSettings(
				{ n8nSandboxServiceUrl: 'https://sandbox.example.com/api?token=new' },
				admin,
			);

			expect(eventService.emit).toHaveBeenCalledWith('assistant-admin-settings-saved', {
				user: expect.objectContaining({ id: 'admin-1' }),
				settingsChanged: {
					n8nSandboxServiceUrl: {
						from: 'https://sandbox.example.com/api',
						to: 'https://sandbox.example.com/api',
					},
				},
				connectionsUpdated: [],
			});
		});

		it('does not record a saved search choice that an env search connection overrides', async () => {
			globalConfig.instanceAi.braveSearchApiKey = 'environment-key';
			persistedSettingsValue = JSON.stringify({ searchDisabled: true });

			await service.updateAdminSettings({ mcpAccessEnabled: false }, admin);

			expect(eventService.emit).toHaveBeenCalledWith('assistant-admin-settings-saved', {
				user: expect.objectContaining({ id: 'admin-1' }),
				settingsChanged: { mcpAccessEnabled: { from: true, to: false } },
				connectionsUpdated: [],
			});
		});

		it('leaves secrets in the sandbox URL out of the event', async () => {
			await service.updateAdminSettings(
				{ n8nSandboxServiceUrl: 'https://user:pass@sandbox.example.com/api?token=abc#frag' },
				admin,
			);

			expect(eventService.emit).toHaveBeenCalledWith('assistant-admin-settings-saved', {
				user: expect.objectContaining({ id: 'admin-1' }),
				settingsChanged: {
					n8nSandboxServiceUrl: { from: null, to: 'https://sandbox.example.com/api' },
				},
				connectionsUpdated: [],
			});
		});
	});

	describe('cloud-managed fields', () => {
		beforeEach(() => {
			globalConfig.deployment.type = 'cloud';
		});

		afterEach(() => {
			globalConfig.deployment.type = 'default';
		});

		describe('updateAdminSettings', () => {
			it('should reject model credentials on cloud', async () => {
				await expect(service.updateAdminSettings({ modelCredentialId: 'cred-1' })).rejects.toThrow(
					UnprocessableRequestError,
				);
			});

			it('should reject service credential assignments on cloud', async () => {
				await expect(service.updateAdminSettings({ searchCredentialId: 'cred-1' })).rejects.toThrow(
					UnprocessableRequestError,
				);
			});

			it('should reject advanced fields on cloud', async () => {
				await expect(service.updateAdminSettings({ mcpServers: '[]' })).rejects.toThrow(
					UnprocessableRequestError,
				);
			});

			it('should reject sandbox fields on cloud', async () => {
				await expect(service.updateAdminSettings({ sandboxEnabled: true })).rejects.toThrow(
					UnprocessableRequestError,
				);
				await expect(service.updateAdminSettings({ sandboxProvider: 'daytona' })).rejects.toThrow(
					UnprocessableRequestError,
				);
			});

			it('should include cloud-managed label in error message', async () => {
				await expect(service.updateAdminSettings({ mcpServers: '[]' })).rejects.toThrow(
					/cloud-managed/,
				);
			});

			it('should allow enabled toggle on cloud', async () => {
				settingsRepository.upsert.mockResolvedValue(undefined as never);

				await expect(service.updateAdminSettings({ enabled: true })).resolves.toBeDefined();
			});

			it('should allow permissions on cloud', async () => {
				settingsRepository.upsert.mockResolvedValue(undefined as never);

				await expect(
					service.updateAdminSettings({
						permissions: { createWorkflow: 'always_allow' },
					}),
				).resolves.toBeDefined();
			});

			it('should allow browserUseEnabled on cloud', async () => {
				settingsRepository.upsert.mockResolvedValue(undefined as never);

				await expect(
					service.updateAdminSettings({ browserUseEnabled: false }),
				).resolves.toBeDefined();
			});
		});
	});

	describe('setup telemetry event payload', () => {
		it('carries the previous and next credential selections on the settings-updated event', async () => {
			aiService.isProxyEnabled.mockReturnValue(false);
			settingsRepository.upsert.mockResolvedValue(undefined as never);

			await service.updateAdminSettings({ modelCredentialId: 'model-cred', modelName: 'gpt-4' });

			expect(eventService.emit).toHaveBeenCalledWith(
				'assistant-settings-updated',
				expect.objectContaining({
					credentialSelections: {
						previous: expect.objectContaining({ modelCredentialId: null, modelName: null }),
						next: expect.objectContaining({ modelCredentialId: 'model-cred', modelName: 'gpt-4' }),
						// No connection payload in this save — a raw credential-id assignment
						connectionsUpdated: { model: false, sandbox: false, search: false },
					},
				}),
			);
		});
	});
});
