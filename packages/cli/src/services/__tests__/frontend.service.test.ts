import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Mock } from 'vitest';
import type { LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
import type { GlobalConfig, SecurityConfig } from '@n8n/config';
import type { WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';
import type { BinaryDataConfig, InstanceSettings } from 'n8n-core';
import { jsonParse, type ICredentialType, type INodeTypeDescription } from 'n8n-workflow';

import type { CredentialTypes } from '@/credential-types';
import type { CredentialsOverwrites } from '@/credentials-overwrites';
import { License } from '@/license';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { MfaService } from '@/mfa/mfa.service';
import type { InboxService } from '@/modules/inbox/inbox.service';
import { CommunityPackagesConfig } from '@/modules/community-packages/community-packages.config';
import type { PushConfig } from '@/push/push.config';
import type { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';
import type { AiUsageService } from '@/services/ai-usage.service';
import { FrontendService, type PublicFrontendSettings } from '@/services/frontend.service';
import type { LocalesService } from '@/services/locales/locales.service';
import type { TranslatedTypeFilesService } from '@/services/locales/translated-type-files.service';
import type { UrlService } from '@n8n/backend-services';
import type { WorkflowReviewPolicyService } from '@/services/workflow-review-policy.service';
import type { UserManagementMailer } from '@/user-management/email';
import type { OwnershipService } from '../ownership.service';

// Mock the workflow history helper functions to avoid DI container issues in tests
vi.mock('@/workflows/workflow-history/workflow-history-helper', () => ({
	getWorkflowHistoryLicensePruneTime: vi.fn(() => 24),
	getWorkflowHistoryPruneTime: vi.fn(() => 24),
}));

describe('FrontendService', () => {
	let originalEnv: NodeJS.ProcessEnv;
	const globalConfig = mock<GlobalConfig>({
		database: { type: 'sqlite' },
		endpoints: { rest: 'rest', health: '/healthz' },
		diagnostics: { enabled: false },
		templates: { enabled: false, host: '' },
		nodes: {},
		collaboration: { crdt: 'off' },
		logging: { level: 'info' },
		expressionEngine: { frontendEngine: 'legacy' },
		hiringBanner: { enabled: false },
		versionNotifications: {
			enabled: false,
			endpoint: '',
			whatsNewEnabled: false,
			whatsNewEndpoint: '',
			infoUrl: '',
		},
		dynamicBanners: {
			endpoint: 'https://api.n8n.io/api/banners',
			enabled: true,
		},
		personalization: { enabled: false },
		localization: { defaultLocale: 'en' },
		auth: { cookie: { secure: false } },
		generic: { releaseChannel: 'stable', timezone: 'UTC' },
		publicApi: { path: 'api', swaggerUiDisabled: false },
		workflows: { callerPolicyDefaultOption: 'workflowsFromSameOwner' },
		executions: {
			pruneData: false,
			pruneDataMaxAge: 336,
			pruneDataMaxCount: 10000,
			concurrency: { productionLimit: -1, evaluationLimit: -1 },
		},
		hideUsagePage: false,
		license: { tenantId: 1 },
		mfa: { enabled: false },
		deployment: { type: 'default' },
		workflowHistory: { pruneTime: 24 },
		path: '/',
		sso: {
			ldap: { loginEnabled: false },
			saml: { loginEnabled: false },
			oidc: { loginEnabled: false },
		},
		credentials: {
			overwrite: { skipTypes: [] },
		},
		userManagement: {
			password: { minLength: 8 },
		},
		ai: { allowSendingParameterValues: true },
		aiAssistant: { baseUrl: '' },
		aiGateway: { enabled: false },
		evaluation: {
			collectionsEnabled: false,
			configEvalsEnabled: false,
			agentEvalsEnabled: false,
			agentEvalsRunTimeoutMinutes: 60,
			forceAgentWorthTesting: false,
		},
		queue: { workerPool: { enabled: false } },
	});

	const instanceSettings = mock<InstanceSettings>({
		isDocker: false,
		instanceId: 'test-instance',
		installId: 'test-install',
		isMultiMain: false,
		hostId: 'test-host',
		staticCacheDir: '/tmp/test-cache',
	});

	const logger = mock<Logger>();

	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>({
		addPostProcessor: vi.fn(),
		collectTypes: vi.fn().mockResolvedValue({
			credentials: [],
			nodes: [],
		}),
		types: {
			credentials: [],
			nodes: [],
		},
	});

	const binaryDataConfig = mock<BinaryDataConfig>({
		mode: 'filesystem',
		availableModes: ['filesystem'],
	});

	const credentialTypes = mock<CredentialTypes>({
		getParentTypes: vi.fn().mockReturnValue([]),
	});

	const credentialsOverwrites = mock<CredentialsOverwrites>({
		getAll: vi.fn().mockReturnValue({}),
		getNewerAppProperties: vi.fn().mockReturnValue([]),
	});

	const license = mock<License>({
		getUsersLimit: vi.fn().mockReturnValue(100),
		getPlanName: vi.fn().mockReturnValue('Community'),
		getConsumerId: vi.fn().mockReturnValue('test-consumer'),
		isSharingEnabled: vi.fn().mockReturnValue(false),
		isLogStreamingEnabled: vi.fn().mockReturnValue(false),
		isLdapEnabled: vi.fn().mockReturnValue(false),
		isSamlEnabled: vi.fn().mockReturnValue(false),
		isAdvancedExecutionFiltersEnabled: vi.fn().mockReturnValue(false),
		isVariablesEnabled: vi.fn().mockReturnValue(false),
		isSourceControlLicensed: vi.fn().mockReturnValue(false),
		isExternalSecretsEnabled: vi.fn().mockReturnValue(false),
		isLicensed: vi.fn().mockReturnValue(false),
		isDebugInEditorLicensed: vi.fn().mockReturnValue(false),
		isWorkerViewLicensed: vi.fn().mockReturnValue(false),
		isAdvancedPermissionsLicensed: vi.fn().mockReturnValue(false),

		getVariablesLimit: vi.fn().mockReturnValue(0),
		getTeamProjectLimit: vi.fn().mockReturnValue(0),
		isBinaryDataS3Licensed: vi.fn().mockReturnValue(false),
		isAiAssistantEnabled: vi.fn().mockReturnValue(false),
		isAiCreditsEnabled: vi.fn().mockReturnValue(false),
		getAiCredits: vi.fn().mockReturnValue(0),
		isFoldersEnabled: vi.fn().mockReturnValue(false),
	});

	const mailer = mock<UserManagementMailer>({
		isEmailSetUp: false,
	});

	const urlService = mock<UrlService>({
		getInstanceBaseUrl: vi.fn().mockReturnValue('http://localhost:5678'),
		getWebhookBaseUrl: vi.fn().mockReturnValue('http://localhost:5678'),
		getInstanceJwksUri: vi.fn().mockReturnValue('http://localhost:5678/rest/.well-known/jwks.json'),
	});

	const securityConfig = mock<SecurityConfig>({
		blockFileAccessToN8nFiles: false,
		postMessageAllowedOrigins: '',
	});

	const pushConfig = mock<PushConfig>({
		backend: 'websocket',
	});

	const licenseState = mock<LicenseState>({
		isOidcLicensed: vi.fn().mockReturnValue(false),
		isMFAEnforcementLicensed: vi.fn().mockReturnValue(false),
		isOtelCustomSpanAttributesLicensed: vi.fn().mockReturnValue(false),
		isWorkerPoolsLicensed: vi.fn().mockReturnValue(false),
		getMaxWorkflowsWithEvaluations: vi.fn().mockReturnValue(0),
	});

	const moduleRegistry = mock<ModuleRegistry>({
		getActiveModules: vi.fn().mockReturnValue([]),
	});

	const mfaService = mock<MfaService>({
		isMFAEnforced: vi.fn().mockReturnValue(false),
	});

	const ownershipService = mock<OwnershipService>({
		hasInstanceOwner: vi.fn().mockReturnValue(false),
	});

	const aiUsageService = mock<AiUsageService>({
		isParameterValueSharingAllowed: vi.fn().mockResolvedValue(true),
		isModelTrainingManagedByEnv: false,
	});

	const workflowRepository = mock<WorkflowRepository>({
		getPublishedCount: vi.fn().mockResolvedValue(7),
	});

	const workflowReviewPolicyService = mock<WorkflowReviewPolicyService>();
	const inboxService = mock<InboxService>();
	const aiPreferenceSettingsService = mock<AiPreferenceSettingsService>({
		isSwitchOn: true,
		isManagedByEnv: false,
	});

	const localesService = mock<LocalesService>({
		getDefaultLocale: () => 'de',
		getAvailableLocales: () => [
			{ code: 'en' },
			{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
		],
	});

	const createMockService = () => {
		Container.set(
			CommunityPackagesConfig,
			mock<CommunityPackagesConfig>({
				enabled: false,
			}),
		);
		// isApiKeyAuthEnabled() reads License via the container directly, so the
		// constructor-injected mock above must also be registered here.
		Container.set(License, license);

		// Suppress the constructor's background write so it cannot outlive the test.
		// Restore the method so tests and reload handlers can call it explicitly.
		const generateTypes = vi
			.spyOn(FrontendService.prototype, 'generateTypes')
			.mockResolvedValueOnce();
		try {
			return {
				service: new FrontendService(
					globalConfig,
					logger,
					loadNodesAndCredentials,
					credentialTypes,
					credentialsOverwrites,
					license,
					mailer,
					instanceSettings,
					urlService,
					securityConfig,
					pushConfig,
					binaryDataConfig,
					licenseState,
					moduleRegistry,
					mfaService,
					ownershipService,
					aiUsageService,
					workflowRepository,
					workflowReviewPolicyService,
					inboxService,
					aiPreferenceSettingsService,
					localesService,
					mock<TranslatedTypeFilesService>(),
				),
				license,
			};
		} finally {
			generateTypes.mockRestore();
		}
	};

	beforeEach(() => {
		originalEnv = { ...process.env };
		vi.clearAllMocks();
		moduleRegistry.isActive.mockReturnValue(false);
		globalConfig.diagnostics.enabled = false;
		globalConfig.endpoints.frontendHealthCheckTimeoutMs = 5000;
		globalConfig.aiAssistant.baseUrl = '';
		globalConfig.aiGateway.enabled = false;
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		licenseState.isAiGatewayLicensed.mockReturnValue(false);
		licenseState.isAiGatewayCloudUbbLicensed.mockReturnValue(false);
	});

	afterEach(() => {
		vi.useRealTimers();
		process.env = originalEnv;
	});

	describe('credentials overwrite reload handler', () => {
		it('registers a reload handler that regenerates types', async () => {
			const { service } = createMockService();

			expect(credentialsOverwrites.registerReloadHandler).toHaveBeenCalledWith(
				expect.any(Function),
			);

			// The registered handler is what CredentialsOverwrites invokes after a
			// reload; it must regenerate the credential types.
			const handler = vi.mocked(credentialsOverwrites.registerReloadHandler).mock.calls[0][0];
			const generateTypesSpy = vi.spyOn(service, 'generateTypes').mockResolvedValue();

			await handler();

			expect(generateTypesSpy).toHaveBeenCalled();
		});
	});

	describe('getSettings', () => {
		it('refreshes the execution limits license on each request', async () => {
			const { service } = createMockService();
			licenseState.isExecutionLimitsLicensed.mockReturnValue(true);
			expect((await service.getSettings()).enterprise.executionLimits).toBe(true);

			licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
			expect((await service.getSettings()).enterprise.executionLimits).toBe(false);
		});

		it('refreshes Inbox availability from registered sources on each request', async () => {
			moduleRegistry.isActive.mockReturnValue(true);
			inboxService.getSettings
				.mockResolvedValueOnce({
					enabled: true,
					availableTypes: ['workflow_review'],
					failedTypes: [],
				})
				.mockResolvedValueOnce({
					enabled: true,
					availableTypes: [],
					failedTypes: ['workflow_review'],
				});
			const { service } = createMockService();

			expect((await service.getSettings()).inbox).toEqual({
				enabled: true,
				availableTypes: ['workflow_review'],
				failedTypes: [],
			});
			expect((await service.getSettings()).inbox).toEqual({
				enabled: true,
				availableTypes: [],
				failedTypes: ['workflow_review'],
			});
			expect(inboxService.getSettings).toHaveBeenCalledTimes(2);
		});

		it('does not query Inbox sources when its module is inactive', async () => {
			const { service } = createMockService();
			expect((await service.getSettings()).inbox).toEqual({
				enabled: false,
				availableTypes: [],
				failedTypes: [],
			});
			expect(inboxService.getSettings).not.toHaveBeenCalled();
		});

		it('should return frontend settings', async () => {
			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings).toEqual(
				expect.objectContaining({
					settingsMode: 'authenticated',
				}),
			);
		});

		it('should expose the configured health check timeout', async () => {
			globalConfig.endpoints.frontendHealthCheckTimeoutMs = 1500;
			const { service } = createMockService();

			const settings = await service.getSettings();

			expect(settings.healthCheckTimeoutMs).toBe(1500);
		});

		it('should expose excluded node types from NODES_EXCLUDE', async () => {
			globalConfig.nodes.exclude = ['n8n-nodes-base.executeWorkflow'];
			const { service } = createMockService();

			const settings = await service.getSettings();

			expect(settings.excludeNodes).toEqual(['n8n-nodes-base.executeWorkflow']);
		});

		it('should enable the AI Gateway when configured and licensed', async () => {
			globalConfig.aiAssistant.baseUrl = 'https://ai-assistant.n8n.io';
			globalConfig.aiGateway.enabled = true;
			licenseState.isAiGatewayLicensed.mockReturnValue(true);
			const { service } = createMockService();

			const settings = await service.getSettings();

			expect(settings.aiGateway?.enabled).toBe(true);
		});

		it('should keep the AI Gateway disabled when configured but not licensed', async () => {
			globalConfig.aiAssistant.baseUrl = 'https://ai-assistant.n8n.io';
			globalConfig.aiGateway.enabled = true;
			const { service } = createMockService();

			const settings = await service.getSettings();

			expect(settings.aiGateway).toBeUndefined();
		});

		it('should enable Cloud UBB mode when the AI Gateway is also licensed', async () => {
			globalConfig.aiAssistant.baseUrl = 'https://ai-assistant.n8n.io';
			globalConfig.aiGateway.enabled = true;
			licenseState.isAiGatewayLicensed.mockReturnValue(true);
			licenseState.isAiGatewayCloudUbbLicensed.mockReturnValue(true);
			const { service } = createMockService();

			const settings = await service.getSettings();

			expect(settings.aiGateway).toMatchObject({ enabled: true, cloudUbbEnabled: true });
		});

		it('should surface the assistant Cloud UBB entitlement when the AI Assistant is enabled and entitled', async () => {
			globalConfig.aiAssistant.baseUrl = 'https://ai-assistant.n8n.io';
			licenseState.isAiAssistantCloudUbbEntitlementLicensed.mockReturnValue(true);
			const { service, license } = createMockService();
			license.isAiAssistantEnabled.mockReturnValue(true);

			const settings = await service.getSettings();

			expect(settings.aiAssistant).toMatchObject({ enabled: true, cloudUbbEnabled: true });
		});

		it('should keep the assistant Cloud UBB entitlement off when the AI Assistant is disabled', async () => {
			globalConfig.aiAssistant.baseUrl = '';
			licenseState.isAiAssistantCloudUbbEntitlementLicensed.mockReturnValue(true);
			const { service, license } = createMockService();
			license.isAiAssistantEnabled.mockReturnValue(false);

			const settings = await service.getSettings();

			expect(settings.aiAssistant).toMatchObject({ enabled: false, cloudUbbEnabled: false });
		});

		it('should normalize configured postMessage origins', async () => {
			securityConfig.postMessageAllowedOrigins =
				'HTTPS://Example.COM/, https://app.example.com:443, http://localhost:5678/path, not a url, data:text/html;foo';
			const { service } = createMockService();

			const settings = await service.getSettings();
			expect(settings.security.postMessageAllowedOrigins).toEqual([
				'https://example.com',
				'https://app.example.com',
				'http://localhost:5678',
				'not a url',
				'data:text/html;foo',
			]);

			securityConfig.postMessageAllowedOrigins = '';
		});

		it('should refresh the workflow reviews policy on every settings fetch', async () => {
			licenseState.isWorkflowReviewsLicensed.mockReturnValue(true);
			workflowReviewPolicyService.get
				.mockResolvedValueOnce({ enabled: true })
				.mockResolvedValueOnce({ enabled: false });
			const { service } = createMockService();

			const initialSettings = await service.getSettings();
			expect(initialSettings.workflowReviews).toEqual({ enabled: true });

			const refreshedSettings = await service.getSettings();
			expect(refreshedSettings.workflowReviews).toEqual({ enabled: false });
			expect(workflowReviewPolicyService.get).toHaveBeenCalledTimes(2);
		});

		it('should cache dynamic banner filters for 30 seconds', async () => {
			vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') });
			globalConfig.diagnostics.enabled = true;
			globalConfig.diagnostics.frontendConfig = 'key;http://localhost';
			workflowRepository.getPublishedCount.mockResolvedValueOnce(7).mockResolvedValueOnce(8);

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.dynamicBanners.filters).toEqual({
				publishedWorkflowCount: 7,
			});
			expect(workflowRepository.getPublishedCount).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(29_999);
			const cachedSettings = await service.getSettings();

			expect(cachedSettings.dynamicBanners.filters).toEqual({
				publishedWorkflowCount: 7,
			});
			expect(workflowRepository.getPublishedCount).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(1);
			const refreshedSettings = await service.getSettings();

			expect(refreshedSettings.dynamicBanners.filters).toEqual({
				publishedWorkflowCount: 8,
			});
			expect(workflowRepository.getPublishedCount).toHaveBeenCalledTimes(2);
		});

		it('should fall back when dynamic banner filters cannot be loaded', async () => {
			globalConfig.diagnostics.enabled = true;
			globalConfig.diagnostics.frontendConfig = 'key;http://localhost';
			workflowRepository.getPublishedCount.mockRejectedValueOnce(new Error('database unavailable'));

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.dynamicBanners.filters).toEqual({
				publishedWorkflowCount: 0,
			});
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to fetch published workflow count for dynamic banners',
				expect.objectContaining({ error: expect.any(Error) }),
			);
		});

		it('should fall back to the last published workflow count when refresh fails', async () => {
			vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') });
			globalConfig.diagnostics.enabled = true;
			globalConfig.diagnostics.frontendConfig = 'key;http://localhost';
			workflowRepository.getPublishedCount
				.mockResolvedValueOnce(7)
				.mockRejectedValueOnce(new Error('database unavailable'));

			const { service } = createMockService();
			await service.getSettings();
			vi.advanceTimersByTime(30_000);

			const settings = await service.getSettings();

			expect(settings.dynamicBanners.filters).toEqual({
				publishedWorkflowCount: 7,
			});
			expect(workflowRepository.getPublishedCount).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to fetch published workflow count for dynamic banners',
				expect.objectContaining({ error: expect.any(Error) }),
			);
		});

		it('should surface logStreaming.managedByEnv from instanceSettingsLoader config', async () => {
			globalConfig.instanceSettingsLoader = {
				logStreamingManagedByEnv: true,
			} as GlobalConfig['instanceSettingsLoader'];

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.logStreaming).toEqual({ managedByEnv: true });
		});

		it('should default logStreaming.managedByEnv to false when flag is off', async () => {
			globalConfig.instanceSettingsLoader = {
				logStreamingManagedByEnv: false,
			} as GlobalConfig['instanceSettingsLoader'];

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.logStreaming).toEqual({ managedByEnv: false });
		});

		it('should surface communityNodesManagedByEnv from instanceSettingsLoader config', async () => {
			globalConfig.instanceSettingsLoader = {
				communityPackagesManagedByEnv: true,
			} as GlobalConfig['instanceSettingsLoader'];

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.communityNodesManagedByEnv).toBe(true);
		});

		it('should default communityNodesManagedByEnv to false when flag is off', async () => {
			globalConfig.instanceSettingsLoader = {
				communityPackagesManagedByEnv: false,
			} as GlobalConfig['instanceSettingsLoader'];

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.communityNodesManagedByEnv).toBe(false);
		});

		it('refreshes evaluationConcurrencyLimit when license tier changes between getSettings calls', async () => {
			// Env override unset for this test so the resolver follows the
			// license-tier branch. The override is restored by the suite's
			// afterEach via `process.env = originalEnv`.
			delete process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
			license.getPlanName.mockReturnValue('Community');

			const { service } = createMockService();
			const initial = await service.getSettings();
			expect(initial.evaluationConcurrencyLimit).toBe(1);

			// Simulate a license upgrade landing after settings have been
			// initialised. The next getSettings() call must surface the new
			// tier default without requiring an instance restart.
			license.getPlanName.mockReturnValue('Enterprise');
			const refreshed = await service.getSettings();
			expect(refreshed.evaluationConcurrencyLimit).toBe(5);
		});

		it('keeps env override winning over license tier on refresh', async () => {
			// Operator-set env always wins, even after a license change.
			process.env.N8N_CONCURRENCY_EVALUATION_LIMIT = '7';
			globalConfig.executions = {
				...globalConfig.executions,
				concurrency: { productionLimit: -1, evaluationLimit: 7 },
			} as GlobalConfig['executions'];
			license.getPlanName.mockReturnValue('Community');

			const { service } = createMockService();
			const initial = await service.getSettings();
			expect(initial.evaluationConcurrencyLimit).toBe(7);

			license.getPlanName.mockReturnValue('Enterprise');
			const refreshed = await service.getSettings();
			expect(refreshed.evaluationConcurrencyLimit).toBe(7);
		});

		it('surfaces the license-issued evaluation concurrency quota when env is unset', async () => {
			// `quota:evaluations:concurrencyLimit` lets the license-management
			// service raise (or lower) a customer's cap without a code change.
			// With env unset, the FE settings must reflect the license value
			// rather than the tier default.
			delete process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
			license.getPlanName.mockReturnValue('Community');
			(license.getValue as Mock).mockImplementation((feature: string) =>
				feature === 'quota:evaluations:concurrencyLimit' ? 4 : undefined,
			);

			const { service } = createMockService();
			const settings = await service.getSettings();
			// Community tier would otherwise be 1; the license override lifts
			// it to 4.
			expect(settings.evaluationConcurrencyLimit).toBe(4);
		});

		it('surfaces the license plan group', async () => {
			(license.getValue as Mock).mockImplementation((feature: string) =>
				feature === 'planGroup' ? 'trial' : undefined,
			);

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.license.planGroup).toBe('trial');
		});

		it('surfaces the forceAgentWorthTesting operator override', async () => {
			globalConfig.evaluation = {
				...globalConfig.evaluation,
				forceAgentWorthTesting: true,
			} as GlobalConfig['evaluation'];

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.evaluation.forceAgentWorthTesting).toBe(true);
		});

		it('should surface whether custom OpenTelemetry span attributes are licensed', async () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(true);

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.enterprise.otelCustomSpanAttributes).toBe(true);
		});

		it('should enable worker pools when both the config flag and the license are on', async () => {
			globalConfig.queue = { workerPool: { enabled: true } } as GlobalConfig['queue'];
			licenseState.isWorkerPoolsLicensed.mockReturnValue(true);

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.workerPools.enabled).toBe(true);
		});

		it('should keep worker pools disabled when the config flag is on but the feature is not licensed', async () => {
			globalConfig.queue = { workerPool: { enabled: true } } as GlobalConfig['queue'];
			licenseState.isWorkerPoolsLicensed.mockReturnValue(false);

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.workerPools.enabled).toBe(false);
		});

		it('should keep worker pools disabled when licensed but the config flag is off', async () => {
			globalConfig.queue = { workerPool: { enabled: false } } as GlobalConfig['queue'];
			licenseState.isWorkerPoolsLicensed.mockReturnValue(true);

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.workerPools.enabled).toBe(false);
		});

		it('should surface useWorkflowPublicationService from workflows config', async () => {
			globalConfig.workflows = {
				...globalConfig.workflows,
				useWorkflowPublicationService: true,
			} as GlobalConfig['workflows'];

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.useWorkflowPublicationService).toBe(true);
		});

		it('should default useWorkflowPublicationService to false when flag is off', async () => {
			globalConfig.workflows = {
				...globalConfig.workflows,
				useWorkflowPublicationService: false,
			} as GlobalConfig['workflows'];

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.useWorkflowPublicationService).toBe(false);
		});
	});

	describe('getPublicSettings', () => {
		it('should return public settings', async () => {
			const expectedPublicSettings: PublicFrontendSettings = {
				settingsMode: 'public',
				defaultLocale: 'de',
				availableLocales: [
					{ code: 'en' },
					{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
				],
				userManagement: {
					smtpSetup: false,
					showSetupOnFirstLoad: true,
					authenticationMethod: 'email',
					passwordMinLength: 8,
				},
				sso: {
					saml: { loginEnabled: false },
					ldap: { loginEnabled: false, loginLabel: '' },
					oidc: {
						loginEnabled: false,
						loginUrl: 'http://localhost:5678/rest/sso/oidc/login',
					},
				},
				authCookie: { secure: false },
				communityNodesEnabled: false,
				previewMode: false,
				enterprise: { saml: false, ldap: false, oidc: false },
				activeModules: [],
				expressionEngine: 'legacy',
			};

			const { service } = createMockService();
			const settings = await service.getPublicSettings(false);

			expect(settings).toEqual(expectedPublicSettings);
		});

		it('should return public settings with mfa', async () => {
			const expectedPublicSettings = {
				settingsMode: 'public',
				defaultLocale: 'de',
				availableLocales: [
					{ code: 'en' },
					{ code: 'de', uiCatalogUrl: 'locales/de.6fa8ce5ab2f85192.json' },
				],
				userManagement: {
					smtpSetup: false,
					showSetupOnFirstLoad: true,
					authenticationMethod: 'email',
					passwordMinLength: 8,
				},
				sso: {
					saml: { loginEnabled: false },
					ldap: { loginEnabled: false, loginLabel: '' },
					oidc: {
						loginEnabled: false,
						loginUrl: 'http://localhost:5678/rest/sso/oidc/login',
					},
				},
				authCookie: { secure: false },
				communityNodesEnabled: false,
				previewMode: false,
				enterprise: { saml: false, ldap: false, oidc: false },
				activeModules: [],
				expressionEngine: 'legacy',
				mfa: {
					enabled: false,
					enforced: false,
				},
			};

			const { service } = createMockService();
			const settings = await service.getPublicSettings(true);

			expect(settings).toEqual(expectedPublicSettings);
		});

		it('should include the install ID in the settings for signed-in users', async () => {
			const { service } = createMockService();

			const settings = await service.getSettings();

			expect(settings.instanceId).toBe('test-instance');
			expect(settings.installId).toBe('test-install');
		});

		it('should include the active modules and no settings that need a user', async () => {
			moduleRegistry.getActiveModules.mockReturnValue(['data-table', 'insights']);

			const { service } = createMockService();
			const publicSettings = await service.getPublicSettings(false);

			expect(publicSettings.activeModules).toEqual(['data-table', 'insights']);
			expect(publicSettings).not.toHaveProperty('instanceId');
			expect(publicSettings).not.toHaveProperty('installId');
			expect(publicSettings).not.toHaveProperty('urlBaseWebhook');
			expect(publicSettings).not.toHaveProperty('telemetry');
			expect(publicSettings).not.toHaveProperty('mfa');

			moduleRegistry.getActiveModules.mockReturnValue([]);
		});

		it('should expose configured passwordMinLength in settings', async () => {
			(globalConfig as any).userManagement = { password: { minLength: 12 } };

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.userManagement.passwordMinLength).toBe(12);

			const publicSettings = await service.getPublicSettings(false);
			expect(publicSettings.userManagement.passwordMinLength).toBe(12);

			// Restore default
			(globalConfig as any).userManagement = { password: { minLength: 8 } };
		});

		it('should set showSetupOnFirstLoad to false in preview mode', async () => {
			process.env.N8N_PREVIEW_MODE = 'true';

			const { service } = createMockService();
			const publicSettings = await service.getPublicSettings(false);

			expect(publicSettings.previewMode).toBe(true);
			expect(publicSettings.userManagement.showSetupOnFirstLoad).toBe(false);

			const settings = await service.getSettings();
			expect(settings.previewMode).toBe(true);
			expect(settings.userManagement.showSetupOnFirstLoad).toBe(false);
		});
	});

	describe('envFeatureFlags functionality', () => {
		describe('collectEnvFeatureFlags', () => {
			it('should collect environment variables with N8N_ENV_FEAT_ prefix', () => {
				process.env = {
					N8N_ENV_FEAT_TEST_FLAG: 'true',
					N8N_ENV_FEAT_ANOTHER_FLAG: 'false',
					N8N_ENV_FEAT_NUMERIC_FLAG: '123',
					REGULAR_ENV_VAR: 'should-not-be-included',
					N8N_OTHER_PREFIX: 'should-not-be-included',
				};

				const { service } = createMockService();
				const collectEnvFeatureFlags = (service as any).collectEnvFeatureFlags.bind(service);
				const result = collectEnvFeatureFlags();

				expect(result).toEqual({
					N8N_ENV_FEAT_TEST_FLAG: 'true',
					N8N_ENV_FEAT_ANOTHER_FLAG: 'false',
					N8N_ENV_FEAT_NUMERIC_FLAG: '123',
				});
			});

			it('should return empty object when no N8N_ENV_FEAT_ variables are set', () => {
				process.env = {
					REGULAR_ENV_VAR: 'value',
					N8N_OTHER_PREFIX: 'value',
				};

				const { service } = createMockService();
				const collectEnvFeatureFlags = (service as any).collectEnvFeatureFlags.bind(service);
				const result = collectEnvFeatureFlags();

				expect(result).toEqual({});
			});

			it('should filter out undefined environment variable values', () => {
				process.env = {
					N8N_ENV_FEAT_DEFINED_FLAG: 'true',
					N8N_ENV_FEAT_UNDEFINED_FLAG: undefined,
				};

				const { service } = createMockService();
				const collectEnvFeatureFlags = (service as any).collectEnvFeatureFlags.bind(service);
				const result = collectEnvFeatureFlags();

				expect(result).toEqual({
					N8N_ENV_FEAT_DEFINED_FLAG: 'true',
					// N8N_ENV_FEAT_UNDEFINED_FLAG should be filtered out
				});
			});
		});

		describe('settings integration', () => {
			it('should include envFeatureFlags in initial settings', async () => {
				process.env = {
					N8N_ENV_FEAT_INIT_FLAG: 'true',
					N8N_ENV_FEAT_ANOTHER_FLAG: 'false',
				};

				const { service } = createMockService();
				const settings = await service.getSettings();

				expect(settings.envFeatureFlags).toEqual({
					N8N_ENV_FEAT_INIT_FLAG: 'true',
					N8N_ENV_FEAT_ANOTHER_FLAG: 'false',
				});
			});

			it('should refresh envFeatureFlags when getSettings is called', async () => {
				process.env = {
					N8N_ENV_FEAT_INITIAL_FLAG: 'true',
				};

				const { service } = createMockService();
				const initialSettings = await service.getSettings();

				// Verify initial state
				expect(initialSettings.envFeatureFlags).toEqual({
					N8N_ENV_FEAT_INITIAL_FLAG: 'true',
				});

				// Change environment
				process.env = {
					N8N_ENV_FEAT_INITIAL_FLAG: 'false',
					N8N_ENV_FEAT_NEW_FLAG: 'true',
				};

				// getSettings should refresh the flags
				const settings = await service.getSettings();

				expect(settings.envFeatureFlags).toEqual({
					N8N_ENV_FEAT_INITIAL_FLAG: 'false',
					N8N_ENV_FEAT_NEW_FLAG: 'true',
				});
			});
		});
	});

	describe('serviceAccounts setting', () => {
		it('should be off when the flag is not set', async () => {
			delete process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS;

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.serviceAccounts.enabled).toBe(false);
		});

		it('should be on when the flag is true', async () => {
			process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS = 'true';

			const { service } = createMockService();
			const settings = await service.getSettings();

			expect(settings.serviceAccounts.enabled).toBe(true);
		});

		// The UI reads this boolean, so it must use the same strict check as the API.
		it.each(['1', 'TRUE', 'yes', 'false', ''])(
			'should be off when the flag is %j',
			async (value) => {
				process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS = value;

				const { service } = createMockService();
				const settings = await service.getSettings();

				expect(settings.serviceAccounts.enabled).toBe(false);
			},
		);

		it('should refresh the value when getSettings is called', async () => {
			delete process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS;
			const { service } = createMockService();
			expect((await service.getSettings()).serviceAccounts.enabled).toBe(false);

			process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS = 'true';

			expect((await service.getSettings()).serviceAccounts.enabled).toBe(true);
		});
	});

	describe('expressionEngine setting', () => {
		afterEach(() => {
			globalConfig.expressionEngine.frontendEngine = 'legacy';
		});

		it('should surface the frontend expression engine from config', async () => {
			const { service } = createMockService();
			const settings = await service.getSettings();
			expect(settings.expressionEngine).toBe('legacy');
		});

		// The default alone would still pass if the value were hard-coded.
		it('should surface quickjs when the config selects it', async () => {
			globalConfig.expressionEngine.frontendEngine = 'quickjs';

			const { service } = createMockService();
			const settings = await service.getSettings();
			expect(settings.expressionEngine).toBe('quickjs');
		});

		it('should surface the engine in the public settings', async () => {
			globalConfig.expressionEngine.frontendEngine = 'quickjs';

			const { service } = createMockService();
			const publicSettings = await service.getPublicSettings(false);
			expect(publicSettings.expressionEngine).toBe('quickjs');
		});
	});

	describe('aiBuilder setting', () => {
		it('should initialize aiBuilder setting as disabled by default', async () => {
			const { service } = createMockService();
			const initialSettings = await service.getSettings();
			expect(initialSettings.aiBuilder).toEqual({
				enabled: false,
				setup: false,
			});
		});

		it('should set aiBuilder.enabled to true when license has feat:aiBuilder', async () => {
			const { service, license } = createMockService();

			license.isLicensed.mockImplementation((feature) => {
				return feature === 'feat:aiBuilder';
			});

			const settings = await service.getSettings();

			expect(settings.aiBuilder.enabled).toBe(true);
		});

		it('should keep aiBuilder.enabled as false when license does not have feat:aiBuilder', async () => {
			const { service, license } = createMockService();

			license.isLicensed.mockReturnValue(false);

			const settings = await service.getSettings();

			expect(settings.aiBuilder.enabled).toBe(false);
		});
	});

	describe('ai.allowSendingParameterValues setting', () => {
		afterEach(() => {
			globalConfig.ai.allowSendingParameterValues = true;
		});

		it('should use the effective value from AiUsageService', async () => {
			const { service } = createMockService();
			aiUsageService.isParameterValueSharingAllowed.mockResolvedValueOnce(false);

			const settings = await service.getSettings();

			expect(settings.ai.allowSendingParameterValues).toBe(false);
		});

		it('should fall back to the env value when the stored value cannot be read', async () => {
			const { service } = createMockService();
			globalConfig.ai.allowSendingParameterValues = false;
			aiUsageService.isParameterValueSharingAllowed.mockRejectedValueOnce(new Error('DB error'));

			const settings = await service.getSettings();

			expect(settings.ai.allowSendingParameterValues).toBe(false);
		});
	});

	describe('ai.allowModelTraining setting', () => {
		it('should use the value from AiUsageService', async () => {
			const { service } = createMockService();
			aiUsageService.isModelTrainingAllowed.mockResolvedValueOnce(false);

			const settings = await service.getSettings();

			expect(settings.ai.allowModelTraining).toBe(false);
		});

		it.each([true, false])(
			'should report whether an env var sets the value (%s)',
			async (isModelTrainingManagedByEnv) => {
				const { service } = createMockService();
				Object.assign(aiUsageService, { isModelTrainingManagedByEnv });

				const settings = await service.getSettings();

				expect(settings.ai.allowModelTrainingManagedByEnv).toBe(isModelTrainingManagedByEnv);
				Object.assign(aiUsageService, { isModelTrainingManagedByEnv: false });
			},
		);

		it('should report opted out when the stored value cannot be read', async () => {
			const { service } = createMockService();
			aiUsageService.isModelTrainingAllowed.mockRejectedValueOnce(new Error('DB error'));

			const settings = await service.getSettings();

			expect(settings.ai.allowModelTraining).toBe(false);
		});
	});

	describe('aiPreferences setting', () => {
		afterEach(() => {
			Object.assign(aiPreferenceSettingsService, { isSwitchOn: true, isManagedByEnv: false });
		});

		it('reports the switch and whether the env manages it', async () => {
			const { service } = createMockService();
			Object.assign(aiPreferenceSettingsService, { isSwitchOn: false, isManagedByEnv: true });

			const settings = await service.getSettings();

			expect(settings.aiPreferences).toEqual({ enabled: false, managedByEnv: true });
		});
	});

	describe('collaboration setting', () => {
		afterEach(() => {
			globalConfig.collaboration.crdt = 'off';
		});

		it('should default collaboration.crdt to off', async () => {
			const { service } = createMockService();
			const settings = await service.getSettings();
			expect(settings.collaboration.crdt).toBe('off');
		});

		it('should reflect the collaboration.crdt mode from config', async () => {
			globalConfig.collaboration.crdt = 'local';
			const { service } = createMockService();
			const settings = await service.getSettings();
			expect(settings.collaboration.crdt).toBe('local');
		});
	});

	describe('node version identifiers', () => {
		it('should create type@version identifiers for single and multi-version nodes', () => {
			const { service } = createMockService();
			const getNodeVersionIdentifiers = service.getNodeVersionIdentifiers.bind(service);

			const nodes = [
				{
					name: 'n8n-nodes-base.single',
					version: 1,
				},
				{
					name: 'n8n-nodes-base.multi',
					version: [1, 2],
				},
			] as unknown as INodeTypeDescription[];

			const identifiers = getNodeVersionIdentifiers(nodes);

			expect(identifiers).toEqual(
				expect.arrayContaining([
					'n8n-nodes-base.single@1',
					'n8n-nodes-base.multi@1',
					'n8n-nodes-base.multi@2',
				]),
			);
			expect(identifiers).toHaveLength(3);
		});

		it('should ignore invalid entries and deduplicate identifiers', () => {
			const { service } = createMockService();
			const getNodeVersionIdentifiers = service.getNodeVersionIdentifiers.bind(service);

			const nodes = [
				{
					name: 'n8n-nodes-base.duplicate',
					version: [1, 1, 2],
				},
				{
					name: 'n8n-nodes-base.duplicate',
					version: 2,
				},
				{
					name: undefined as unknown as string,
					version: 3,
				},
				{
					name: 'n8n-nodes-base.invalidVersion',
				},
			] as unknown as INodeTypeDescription[];

			const identifiers = getNodeVersionIdentifiers(nodes);

			expect(identifiers).toEqual(
				expect.arrayContaining(['n8n-nodes-base.duplicate@1', 'n8n-nodes-base.duplicate@2']),
			);
			expect(identifiers).toHaveLength(2);
		});
	});

	describe('overwriteCredentialsProperties', () => {
		afterEach(() => {
			// Restore globalConfig.credentials to the default so other tests are unaffected
			(globalConfig as any).credentials = { overwrite: { showScopes: [], skipTypes: [] } };
			loadNodesAndCredentials.types = { credentials: [], nodes: [] };
		});

		it('should expose managed OAuth scopes only for configured credential types', () => {
			const baseCredential = {
				name: 'googleOAuth2Api',
				displayName: 'Google OAuth2 API',
				properties: [],
			} as ICredentialType;
			const childCredential = {
				name: 'googleSheetsOAuth2Api',
				displayName: 'Google Sheets OAuth2 API',
				properties: [],
			} as ICredentialType;

			loadNodesAndCredentials.types = {
				credentials: [baseCredential, childCredential],
				nodes: [],
			};
			(globalConfig as any).credentials = {
				overwrite: { showScopes: ['googleOAuth2Api'], skipTypes: [] },
			};

			const { service } = createMockService();
			(service as any).overwriteCredentialsProperties();

			expect(baseCredential.__showManagedOAuthScopes).toBe(true);
			expect(childCredential.__showManagedOAuthScopes).toBeUndefined();
		});

		it('should clear stale managed OAuth scope visibility metadata', () => {
			const credential = {
				name: 'googleOAuth2Api',
				displayName: 'Google OAuth2 API',
				properties: [],
				__showManagedOAuthScopes: true,
			} as ICredentialType;

			loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };
			(globalConfig as any).credentials = { overwrite: { showScopes: [], skipTypes: [] } };

			const { service } = createMockService();
			(service as any).overwriteCredentialsProperties();

			expect(credential.__showManagedOAuthScopes).toBeUndefined();
		});

		it('should set __skipManagedCreation for types in the skip list', () => {
			const skipCredential = {
				name: 'googleSheetsOAuth2Api',
				displayName: 'Google Sheets OAuth2 API',
				properties: [],
			} as ICredentialType;
			const normalCredential = {
				name: 'slackOAuth2Api',
				displayName: 'Slack OAuth2 API',
				properties: [],
			} as ICredentialType;

			loadNodesAndCredentials.types = {
				credentials: [skipCredential, normalCredential],
				nodes: [],
			};
			(globalConfig as any).credentials = {
				overwrite: { skipTypes: ['googleSheetsOAuth2Api'] },
			};

			const { service } = createMockService();
			(service as any).overwriteCredentialsProperties();

			expect(skipCredential.__skipManagedCreation).toBe(true);
			expect(normalCredential.__skipManagedCreation).toBeUndefined();
		});

		it('should not set __skipManagedCreation when skip list is empty', () => {
			const credential = {
				name: 'googleSheetsOAuth2Api',
				displayName: 'Google Sheets OAuth2 API',
				properties: [],
			} as ICredentialType;

			loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };
			(globalConfig as any).credentials = { overwrite: { skipTypes: [] } };

			const { service } = createMockService();
			(service as any).overwriteCredentialsProperties();

			expect(credential.__skipManagedCreation).toBeUndefined();
		});

		it('should clear stale __skipManagedCreation when type is removed from skip list', () => {
			const credential = {
				name: 'googleSheetsOAuth2Api',
				displayName: 'Google Sheets OAuth2 API',
				properties: [],
				__skipManagedCreation: true, // Previously set
			} as ICredentialType;

			loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };
			(globalConfig as any).credentials = { overwrite: { skipTypes: [] } };

			const { service } = createMockService();
			(service as any).overwriteCredentialsProperties();

			expect(credential.__skipManagedCreation).toBeUndefined();
		});

		it('should hide the fields that only the newer app of a rollout sets', () => {
			const credential = {
				name: 'notionOAuth2Api',
				displayName: 'Notion OAuth2 API',
				properties: [],
			} as ICredentialType;
			loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };
			(globalConfig as any).credentials = { overwrite: { skipTypes: [] } };
			(credentialsOverwrites.getAll as Mock).mockReturnValue({
				notionOAuth2Api: { clientId: 'id', clientSecret: 'secret' },
			});
			(credentialsOverwrites.getNewerAppProperties as Mock).mockReturnValue([
				'clientId',
				'clientSecret',
				'scope',
			]);

			const { service } = createMockService();
			(service as any).overwriteCredentialsProperties();

			expect(credential.__overwrittenProperties).toEqual(['clientId', 'clientSecret', 'scope']);

			(credentialsOverwrites.getAll as Mock).mockReturnValue({});
			(credentialsOverwrites.getNewerAppProperties as Mock).mockReturnValue([]);
		});

		it('should not propagate __skipManagedCreation from a skip-listed parent to extending types', () => {
			// An overwrite keyed at a base type is inherited by extending types
			// (__overwrittenProperties), but the skip list is exact-name: skipping the
			// base must not disable managed creation for the extending types.
			const baseCredential = {
				name: 'microsoftOAuth2Api',
				displayName: 'Microsoft OAuth2 API',
				properties: [],
			} as ICredentialType;
			const childCredential = {
				name: 'microsoftOutlookOAuth2Api',
				displayName: 'Microsoft Outlook OAuth2 API',
				properties: [],
			} as ICredentialType;

			loadNodesAndCredentials.types = {
				credentials: [baseCredential, childCredential],
				nodes: [],
			};
			(globalConfig as any).credentials = {
				overwrite: { skipTypes: ['microsoftOAuth2Api'] },
			};
			(credentialsOverwrites.getAll as Mock).mockReturnValue({
				microsoftOAuth2Api: { clientId: 'id', clientSecret: 'secret' },
			});
			(credentialTypes.getParentTypes as Mock).mockImplementation((name: string) =>
				name === 'microsoftOutlookOAuth2Api' ? ['microsoftOAuth2Api', 'oAuth2Api'] : ['oAuth2Api'],
			);

			const { service } = createMockService();
			(service as any).overwriteCredentialsProperties();

			// both are marked overwritten (the extending type inherits the base entry)
			expect(baseCredential.__overwrittenProperties).toEqual(['clientId', 'clientSecret']);
			expect(childCredential.__overwrittenProperties).toEqual(['clientId', 'clientSecret']);
			// but only the exact skip-list entry loses managed creation
			expect(baseCredential.__skipManagedCreation).toBe(true);
			expect(childCredential.__skipManagedCreation).toBeUndefined();

			// restore shared mock defaults for subsequent tests
			(credentialsOverwrites.getAll as Mock).mockReturnValue({});
			(credentialTypes.getParentTypes as Mock).mockReturnValue([]);
		});

		describe('JWKS URI injection', () => {
			const expectedJwksUri = 'http://localhost:5678/rest/.well-known/jwks.json';

			const makeJwksUriProperty = () => ({
				displayName: 'JWKS URI',
				name: 'jwksUri',
				type: 'string' as const,
				default: '',
			});

			it('should inject the instance JWKS URI on oAuth2Api', () => {
				const credential = {
					name: 'oAuth2Api',
					displayName: 'OAuth2 API',
					properties: [makeJwksUriProperty()],
				} as unknown as ICredentialType;

				loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };

				const { service } = createMockService();
				(service as any).overwriteCredentialsProperties();

				const jwksProperty = credential.properties?.find((p) => p.name === 'jwksUri');
				expect(jwksProperty?.default).toBe(expectedJwksUri);
			});

			it('should not touch standard OAuth2-extending credentials (jwksUri not inherited)', () => {
				// Both `jweEnabled` and `jwksUri` carry `doNotInherit: true` so
				// provider-specific OAuth2 credentials (Google, Slack, GitHub, ...)
				// don't inherit them. Without a `jwksUri` property in scope, the
				// injection has nothing to mutate.
				const credential = {
					name: 'slackOAuth2Api',
					displayName: 'Slack OAuth2 API',
					properties: [],
				} as unknown as ICredentialType;

				loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };

				const { service } = createMockService();
				(service as any).overwriteCredentialsProperties();

				expect(credential.properties).toEqual([]);
			});

			it('should inject the JWKS URI on JWE-aware OAuth2 extensions that re-declare jwksUri', () => {
				// Custom credentials extending oAuth2Api can opt into the JWE flow
				// by re-declaring both `jweEnabled` and `jwksUri`. The runtime URL
				// injection must reach those credentials so the user sees the
				// instance JWKS endpoint without the credential class hardcoding
				// it (which would be impossible per-instance).
				const credential = {
					name: 'metaOAuth2Api',
					displayName: 'Meta OAuth2 API',
					properties: [makeJwksUriProperty()],
				} as unknown as ICredentialType;

				loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };
				(credentialTypes.getParentTypes as Mock).mockReturnValue(['oAuth2Api']);

				const { service } = createMockService();
				(service as any).overwriteCredentialsProperties();

				const jwksProperty = credential.properties?.find((p) => p.name === 'jwksUri');
				expect(jwksProperty?.default).toBe(expectedJwksUri);
			});

			it('should leave non-OAuth2 credentials untouched', () => {
				const credential = {
					name: 'httpBasicAuth',
					displayName: 'Basic Auth',
					properties: [
						{
							displayName: 'User',
							name: 'user',
							type: 'string' as const,
							default: '',
						},
					],
				} as unknown as ICredentialType;

				loadNodesAndCredentials.types = { credentials: [credential], nodes: [] };

				const { service } = createMockService();
				(service as any).overwriteCredentialsProperties();

				expect(credential.properties).toEqual([
					{ displayName: 'User', name: 'user', type: 'string', default: '' },
				]);
			});
		});
	});

	describe('generateTypes', () => {
		it('should write node versions file with generated identifiers', async () => {
			const testNodes = [
				{ name: 'n8n-nodes-base.single', version: 1 },
				{ name: 'n8n-nodes-base.multi', version: [1, 2] },
			];

			(loadNodesAndCredentials.collectTypes as Mock).mockResolvedValue({
				nodes: testNodes,
				credentials: [],
			});

			const { service } = createMockService();

			const writeStaticJSONSpy = vi
				.spyOn(service as any, 'writeStaticJSON')
				.mockImplementation(() => {});

			try {
				await (service as any).generateTypes();

				const nodeVersionCall = writeStaticJSONSpy.mock.calls.find(
					([name]) => name === 'node-versions',
				);

				expect(nodeVersionCall).toBeDefined();

				const [, identifiers] = nodeVersionCall as [string, string[]];

				expect(identifiers).toEqual(
					expect.arrayContaining([
						'n8n-nodes-base.single@1',
						'n8n-nodes-base.multi@1',
						'n8n-nodes-base.multi@2',
					]),
				);
				expect(identifiers).toHaveLength(3);
			} finally {
				writeStaticJSONSpy.mockRestore();
			}
		});

		describe('concurrent calls', () => {
			let cacheDir: string;

			const createNodes = (count: number) =>
				Array.from({ length: count }, (_, index) => ({
					name: `n8n-nodes-base.node${index}`,
					version: 1,
					description: 'x'.repeat(200),
				}));

			const readTypesFile = (name: string) =>
				jsonParse<unknown>(readFileSync(join(cacheDir, 'types', `${name}.json`), 'utf-8'));

			beforeEach(() => {
				cacheDir = mkdtempSync(join(tmpdir(), 'n8n-frontend-types-'));
				Object.assign(instanceSettings, { staticCacheDir: cacheDir });
			});

			afterEach(() => {
				rmSync(cacheDir, { recursive: true, force: true });
				Object.assign(instanceSettings, { staticCacheDir: '/tmp/test-cache' });
			});

			it('should leave complete types files when calls overlap', async () => {
				const largeNodes = createNodes(5000);
				const smallNodes = createNodes(1);
				const collectTypes = loadNodesAndCredentials.collectTypes as Mock;

				const { service } = createMockService();
				expect(collectTypes).not.toHaveBeenCalled();

				for (let attempt = 0; attempt < 10; attempt++) {
					collectTypes
						.mockResolvedValueOnce({ nodes: largeNodes, credentials: [] })
						.mockResolvedValueOnce({ nodes: smallNodes, credentials: [] });

					await Promise.all([service.generateTypes(), service.generateTypes()]);

					expect([largeNodes, smallNodes]).toContainEqual(readTypesFile('nodes'));
					expect(readTypesFile('credentials')).toEqual([]);
					expect(readTypesFile('node-versions')).toEqual(expect.any(Array));
				}

				expect(collectTypes).toHaveBeenCalledTimes(20);
			});
		});
	});
});
