import { Container } from '@n8n/di';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MockInstance } from 'vitest';

import type { DatabaseConfig } from '../src/index';
import {
	AgentsConfig,
	DEFAULT_CONTENT_SECURITY_POLICY,
	GlobalConfig,
	SSRF_DEFAULT_BLOCKED_IP_RANGES,
} from '../src/index';

const { readFileSyncMock } = vi.hoisted(() => ({
	readFileSyncMock: vi.fn(),
}));

vi.mock('node:fs', () => ({
	readFileSync: readFileSyncMock,
}));

// `restoreMocks` restores spies before each test, so this is re-established in beforeEach.
let consoleWarnMock: MockInstance;

// Ignore the sanitize function from the GlobalConfig nested types
type ConfigShape<T> = T extends ReadonlyArray<infer U>
	? Array<ConfigShape<U>>
	: T extends object
		? {
				[K in keyof T as K extends 'sanitize'
					? never
					: T[K] extends (...args: unknown[]) => unknown
						? never
						: K]: ConfigShape<T[K]>;
			}
		: T;

type GlobalConfigShape = ConfigShape<GlobalConfig>;

describe('GlobalConfig', () => {
	beforeEach(() => {
		Container.reset();
		vi.clearAllMocks();
		consoleWarnMock = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	const originalEnv = process.env;
	afterEach(() => {
		process.env = originalEnv;
	});

	const defaultConfig = {
		path: '/',
		host: 'localhost',
		port: 5678,
		listen_address: '::',
		protocol: 'http',
		auth: {
			cookie: {
				samesite: 'lax',
				secure: true,
			},
			oauthBrowserBinding: false,
			oauthCimdEnabled: false,
			oauthClientMetadataUrl: '',
		},
		localization: {
			defaultLocale: 'en',
			localesDir: '',
		},
		hideUsagePage: false,
		deployment: {
			type: 'default',
			artifact: '',
		},
		mfa: {
			enabled: true,
		},
		hiringBanner: {
			enabled: true,
		},
		personalization: {
			enabled: true,
		},
		proxy_hops: 0,
		ssl_key: '',
		ssl_cert: '',
		canvasOnly: {
			enabled: false,
			personalSpaceScopeDenyList: [],
		},
		editorBaseUrl: '',
		webhookUrl: '',
		agentWebhookUrl: '',
		dataTable: {
			maxSize: 200 * 1024 * 1024,
			sizeCheckCacheDuration: 5 * 1000,
			cleanupIntervalMs: 60 * 1000,
			fileMaxAgeMs: 2 * 60 * 1000,
			uploadDir: path.join(tmpdir(), 'n8nDataTableUploads'),
		},
		database: {
			logging: {
				enabled: false,
				maxQueryExecutionTime: 0,
				options: 'error',
			},
			postgresdb: {
				database: 'n8n',
				host: 'localhost',
				password: '',
				poolSize: 2,
				port: 5432,
				schema: 'public',
				connectionTimeoutMs: 20_000,
				destroyTimeoutMs: 10_000,
				idleTimeoutMs: 30_000,
				statementTimeoutMs: 5 * 60 * 1000,
				sessionSettingsMode: 'per-query',
				maxConnectionLifetimeMs: 60 * 60 * 1000,
				keepAlive: true,
				keepAliveInitialDelayMs: 10_000,
				ssl: {
					ca: '',
					cert: '',
					enabled: false,
					key: '',
					rejectUnauthorized: true,
				},
				user: 'postgres',
			},
			sqlite: {
				database: 'database.sqlite',
				executeVacuumOnStartup: false,
				poolSize: 3,
			},
			tablePrefix: '',
			type: 'sqlite',
			pingIntervalSeconds: 2,
			pingTimeoutMs: 5_000,
			pingMaxFailuresBeforeRecovery: 3,
			minRecoveryBackoffMs: 1_000,
			maxRecoveryBackoffMs: 30_000,
			connectionAcquisitionTimeoutMs: 30_000,
			startupConnectMaxRetries: 5,
		} as DatabaseConfig,
		credentials: {
			defaultName: 'My credentials',
			overwrite: {
				data: '{}',
				endpoint: '',
				endpointAuthToken: '',
				persistence: false,
				showScopes: [],
				skipTypes: [],
			},
		},
		userManagement: {
			inviteLinksEmailOnly: false,
			jwtSecret: '',
			jwtSessionDurationHours: 168,
			jwtRefreshTimeoutHours: 0,
			password: {
				minLength: 8,
			},
			emails: {
				mode: 'smtp',
				smtp: {
					host: '',
					port: 465,
					secure: true,
					sender: '',
					startTLS: true,
					auth: {
						pass: '',
						user: '',
						privateKey: '',
						serviceClient: '',
					},
				},
				template: {
					'credentials-shared': '',
					'user-invited': '',
					'password-reset-requested': '',
					'workflow-deactivated': '',
					'workflow-failure': '',
					'workflow-shared': '',
					'project-shared': '',
					'api-key-revoked': '',
					'mcp-client-revoked': '',
					'email-change-requested': '',
					'email-change-completed': '',
					'agent-budget-alert': '',
					'migration-findings': '',
				},
			},
		},
		eventBus: {
			checkUnsentInterval: 0,
			crashRecoveryMode: 'extensive',
			logWriter: {
				keepLogCount: 3,
				logBaseName: 'n8nEventLog',
				logFullPath: '',
				maxFileSizeInKB: 10240,
				maxMessagesPerParse: 10_000,
				maxTotalMessagesPerFile: 500_000,
			},
		},
		externalHooks: {
			separator: ':',
			files: [],
		},
		featureFlags: {
			override: {},
		},
		activityLog: {
			enabled: true,
			retentionDays: 0,
			maxEntries: 1_000,
		},
		nodes: {
			errorTriggerType: 'n8n-nodes-base.errorTrigger',
			include: [],
			exclude: ['n8n-nodes-base.executeCommand', 'n8n-nodes-base.localFileTrigger'],
			overrideSoftExclude: [],
			deprecatedNodeVersions: [],
			pythonEnabled: true,
			mergeSqlSandboxMemoryLimitMb: 64,
			blockDeprecated: true,
		},
		publicApi: {
			disabled: false,
			path: 'api',
			swaggerUiDisabled: false,
			rateLimit: {
				enabled: false,
				globalReadLimit: 1200,
				globalReadWindowSeconds: 60,
				globalWriteLimit: 600,
				globalWriteWindowSeconds: 60,
				endpointReadLimit: 1000,
				endpointReadWindowSeconds: 60,
				endpointWriteLimit: 500,
				endpointWriteWindowSeconds: 60,
			},
		},
		templates: {
			enabled: true,
			host: 'https://api.n8n.io/api/',
		},
		versionNotifications: {
			enabled: true,
			endpoint: 'https://api.n8n.io/api/versions/',
			whatsNewEnabled: true,
			whatsNewEndpoint: 'https://api.n8n.io/api/whats-new',
			infoUrl: 'https://docs.n8n.io/hosting/installation/updating/',
		},
		dynamicBanners: {
			endpoint: 'https://api.n8n.io/api/banners',
			enabled: true,
		},
		workflows: {
			defaultName: 'My workflow',
			callerPolicyDefaultOption: 'workflowsFromSameOwner',
			activationBatchSize: 1,
			indexingBatchSize: 10,
			useWorkflowPublicationService: true,
			publicationOutboxPollIntervalMs: 15_000,
			publicationOutboxLeaseSeconds: 120,
			workflowPublicationConcurrency: 5,
			publicationOutboxCompletedRetentionHours: 1,
			publicationOutboxFailedRetentionHours: 168,
			publicationOutboxCleanupIntervalSeconds: 1200,
			publicationOutboxCleanupBatchSize: 1000,
			publicationReconcileIntervalSeconds: 10,
			callableMaxConcurrentRuns: 20,
			autosaveDisabled: false,
			groupsWithTriggersEnabled: false,
			groupsWithManyBoundariesEnabled: false,
			leasedTriggerNodeTypes: [],
			allowCustomIds: false,
		},
		endpoints: {
			metrics: {
				enable: false,
				prefix: 'n8n_',
				includeWorkflowIdLabel: false,
				includeWorkflowNameLabel: false,
				includeDefaultMetrics: true,
				includeMessageEventBusMetrics: false,
				includeNodeTypeLabel: false,
				includeCacheMetrics: false,
				includeApiEndpoints: false,
				includeApiPathLabel: false,
				includeApiMethodLabel: false,
				includeCredentialTypeLabel: false,
				includeApiStatusCodeLabel: false,
				includeQueueMetrics: false,
				includeWorkflowExecutionDuration: true,
				queueMetricsInterval: 20,
				includeSchedulerMetrics: false,
				schedulerMetricsInterval: 20,
				includePollTriggerMetrics: false,
				includeSystemTaskMetrics: false,
				includeAgentMetrics: false,
				activeWorkflowCountInterval: 60,
				includeWorkflowStatistics: false,
				workflowStatisticsInterval: 300,
				includeExecutionDataMetrics: false,
				includeSsrfMetrics: false,
				includeEncryptionMetrics: false,
				includeDnsCacheMetrics: false,
				includeWebhookMetrics: false,
				includeFormMetrics: false,
				includeWorkflowInfoMetrics: false,
				workflowInfoMetricInterval: 60,
				includeDbPoolMetrics: false,
				includeWorkflowPublicationMetrics: false,
				includeMcpPostSaveMetrics: false,
				workflowPublicationMetricInterval: 60,
				includeExecutionLedgerMetrics: false,
				includeExecutionLimitsMetrics: false,
				includeLeaseMetrics: false,
			},
			additionalNonUIRoutes: '',
			agentWebhook: 'agent-webhook',
			disableProductionWebhooksOnMainProcess: false,
			disableUi: false,
			form: 'form',
			formTest: 'form-test',
			formWaiting: 'form-waiting',
			mcp: 'mcp',
			mcpAppsEnabled: true,
			mcpBuilderEnabled: true,
			mcpMaxRegisteredClients: 5000,
			mcpTest: 'mcp-test',
			payloadSizeMax: 16,
			formDataFileSizeMax: 200,
			rest: 'rest',
			webhook: 'webhook',
			webhookTest: 'webhook-test',
			webhookWaiting: 'webhook-waiting',
			health: '/healthz',
			frontendHealthCheckTimeoutMs: 5000,
		},
		cache: {
			backend: 'auto',
			memory: {
				maxSize: 3145728,
				ttl: 3600000,
			},
			redis: {
				prefix: 'cache',
				ttl: 3600000,
			},
		},
		chatTrigger: {
			disablePublicChat: false,
		},
		compressionNode: {
			maxDecompressedSize: 256 * 1024 * 1024,
			maxZipEntries: 1000,
		},
		mcpClient: {
			cacheTtl: 300000,
			cacheMaxSize: 500,
		},
		mcpServer: {
			sessionIdleTtl: 900000,
			sessionSweepInterval: 300000,
		},
		chatHub: {
			executionContextTtl: 3600,
			maxBufferedChunks: 1000,
			streamStateTtl: 300,
		},
		instanceAi: {
			workflowSuggestionsEnabled: true,
			assistantAgentEnabled: true,
			model: 'anthropic/claude-sonnet-5-5',
			modelUrl: '',
			modelRequestLabels: false,
			modelApiKey: '',
			modelHeaders: '',
			modelApiFormat: 'auto',
			vertexProjectId: '',
			vertexLocation: '',
			vertexServiceAccountJson: '',
			bedrockRegion: '',
			bedrockAccessKeyId: '',
			bedrockSecretAccessKey: '',
			bedrockSessionToken: '',
			bedrockRoleArn: '',
			bedrockExternalId: '',
			bedrockRoleSessionName: 'n8n-session',
			bedrockEndpoint: '',
			foundryTenantId: '',
			foundryClientId: '',
			foundryClientSecret: '',
			mcpServers: '',
			mcpAccessEnabled: true,
			permissions: '',
			browserUseEnabled: true,
			observerMessageTokens: 30_000,
			utilityModel: '',
			approvalJudgeModel: '',
			midRunObservation: true,
			sandboxEnabled: false,
			sandboxEgressEnabled: true,
			sandboxProvider: 'n8n-sandbox',
			sandboxImage: 'daytonaio/sandbox:0.11.0',
			sandboxSnapshot: '',
			daytonaApiUrl: '',
			daytonaApiKey: '',
			n8nSandboxServiceUrl: '',
			n8nSandboxServiceApiKey: '',
			sandboxTimeout: 300000,
			sandboxEphemeral: false,
			sandboxSharedVolumeEnabled: false,
			sandboxSharedVolumeAutoProvisioning: false,
			sandboxSharedVolumeAutoProvisioningLocation: '',
			evalInstance: false,
			sandboxAutoStopMinutes: 15,
			sandboxAutoArchiveMinutes: 60,
			sandboxAutoDeleteMinutes: 10_080,
			daytonaTokenRefreshSkewMs: 300_000,
			builderSandboxTtlMs: 900_000,
			braveSearchApiKey: '',
			searxngUrl: '',
			defaultTrustedDomainsEnabled: true,
			trustedDomains: [],
			threadTtlDays: 30,
			usageMaxAgeDays: 365,
			pruneInterval: 3_600_000,
			snapshotRetention: 86_400_000,
			checkpointGcRetention: 604_800_000,
			confirmationTimeout: 86_400_000,
			runDebugEnabled: false,
			thinkingEnabled: true,
			maxOutputTokens: 0,
			promptVersion: '',
			nodeUsageEnabled: false,
			maxConcurrentRuns: -1,
			maxConcurrentRunsPerUser: -1,
			maxConcurrentSubAgents: -1,
			unpublishedWorkflowsReminderIntervalMinutes: 4320,
			observationMaxWindowTokens: 200_000,
			observationLogPlacement: 'message',
			observationFailurePolicy: 'retry',
			observerMaxBatches: 5,
			reflectionMode: 'background',
			historyRecall: true,
		},
		queue: {
			health: {
				active: false,
				port: 5678,
				address: '::',
			},
			bull: {
				redis: {
					db: 0,
					host: 'localhost',
					password: '',
					port: 6379,
					timeoutThreshold: 10_000,
					username: '',
					clusterNodes: '',
					tls: false,
					tlsConfig: {
						serverName: '',
						rejectUnauthorized: true,
					},
					dualStack: false,
					slotsRefreshInterval: 5_000,
					slotsRefreshTimeout: 1_000,
					dnsResolveStrategy: 'LOOKUP',
					keepAlive: false,
					keepAliveDelay: 5000,
					keepAliveInterval: 5000,
					reconnectOnFailover: true,
				},
				gracefulShutdownTimeout: 30,
				prefix: 'bull',
				settings: {
					lockDuration: 60_000,
					lockRenewTime: 10_000,
					stalledInterval: 30_000,
				},
			},
			workerPool: {
				enabled: false,
				name: '',
			},
			suspendExecutionsOnShutdown: false,
		},
		taskRunners: {
			mode: 'internal',
			path: '/runners',
			authToken: '',
			listenAddress: '127.0.0.1',
			maxPayload: 1024 * 1024 * 1024,
			port: 5679,
			maxOldSpaceSize: '',
			maxConcurrency: 10,
			taskTimeout: 60,
			taskRequestTimeout: 60,
			taskAcceptTimeout: 2,
			heartbeatInterval: 30,
			grantTokenTtl: 30,
			insecureMode: false,
		},
		codeExecution: {
			backend: 'task-runners',
			sandbox: {
				url: '',
				apiKey: '',
				scope: 'execution',
				taskTimeoutSeconds: 60,
				volumePublisherApiKey: '',
				jsRuntimeVolumeUrl: '',
			},
		},
		sentry: {
			backendDsn: '',
			frontendDsn: '',
			environment: '',
			deploymentName: '',
			profilingEnabled: false,
			tracesSampleRate: 0,
			tracesSlowSpanThresholdMs: 1000,
			webhookTracesSampleRate: 0.05,
			eventLoopBlockDetectionEnabled: false,
			eventLoopBlockThreshold: 500,
			eventLoopBlockMaxEventsPerHour: 5,
		},
		logging: {
			level: 'info',
			format: 'text',
			outputs: ['console'],
			file: {
				fileCountMax: 100,
				fileSizeMax: 16,
				location: 'logs/n8n.log',
			},
			scopes: [],
			cron: {
				activeInterval: 0,
			},
		},
		multiMainSetup: {
			enabled: false,
			ttl: 10,
			interval: 3,
		},
		scheduler: {
			enabled: true,
			materializationWindowSeconds: 60,
			materializationIntervalSeconds: 10,
			materializationTimeoutSeconds: 60,
			executorIntervalSeconds: 5,
			executorTimeoutSeconds: 60,
			claimBatchSize: 100,
			reaperIntervalSeconds: 30,
			reaperBatchSize: 100,
			reaperTimeoutSeconds: 60,
			leaseDurationSeconds: 60,
			retentionSeconds: 86400,
			failedRetentionSeconds: 604800,
			retentionIntervalSeconds: 3600,
			retentionTimeoutSeconds: 300,
			jitterRatio: 0.1,
			maxConcurrentPasses: 10,
			triggerNodeMode: 'new',
			enabledForPollTriggers: true,
			pollTimeoutSeconds: 45,
			maxAttempts: 5,
			taskTimeoutSeconds: 300,
			misfireGraceSeconds: 60,
			durableCursorsEnabled: true,
			enabledForAgentTasks: true,
			ownerReconciliationEnabled: true,
			ownerReconciliationIntervalSeconds: 900,
			ownerReconciliationTimeoutSeconds: 300,
			ownerReconciliationBatchSize: 500,
			ownerQuarantineGraceSeconds: 86400,
			ownerSettleSeconds: 300,
		},
		leases: {
			leaseSeconds: 20,
			renewSeconds: 5,
			renewJitterRatio: 0.1,
			marginSeconds: 5,
			claimPollMs: 2000,
			claimPollJitterRatio: 0.2,
			claimBatch: 25,
			heldLeaseCheckTimeoutMs: 4500,
			backoffBaseSeconds: 5,
			backoffMaxSeconds: 300,
			runtimeBackoffSeconds: 5,
			handoverSeconds: 30,
			disarmGraceSeconds: 10,
			shutdownGraceSeconds: 10,
			syncLockSeconds: 30,
			fullPassSeconds: 300,
		},
		evaluation: {
			collectionsEnabled: false,
			configEvalsEnabled: false,
			agentEvalsEnabled: false,
			forceAgentWorthTesting: false,
			agentEvalsRunTimeoutMinutes: 60,
		},
		generic: {
			timezone: 'America/New_York',
			releaseChannel: 'dev',
			gracefulShutdownTimeout: 30,
		},
		license: {
			serverUrl: 'https://license.n8n.io/v1',
			autoRenewalEnabled: true,
			detachFloatingOnShutdown: true,
			activationKey: '',
			tenantId: 1,
			cert: '',
		},
		security: {
			restrictFileAccessTo: '~/.n8n-files',
			blockFileAccessToN8nFiles: true,
			blockFilePatterns: '(?:^|/)\\.git(?:/|$)',
			daysAbandonedWorkflow: 90,
			contentSecurityPolicy: DEFAULT_CONTENT_SECURITY_POLICY,
			contentSecurityPolicyReportOnly: undefined,
			crossOriginOpenerPolicy: 'same-origin-allow-popups',
			disableWebhookHtmlSandboxing: false,
			disableFormHtmlSandboxing: false,
			disableBareRepos: true,
			awsSystemCredentialsAccess: false,
			awsSystemCredentialsSdkSources: 'all',
			azureStorageCustomEndpoints: false,
			enableGitNodeHooks: false,
			enableGitNodeAllConfigKeys: false,
			postMessageAllowedOrigins: '',
		},
		executions: {
			mode: 'regular',
			timeout: -1,
			maxTimeout: 3600,
			pruneData: true,
			pruneDataMaxAge: 336,
			pruneDataMaxCount: 10_000,
			pruneDataHardDeleteBuffer: 1,
			pruneDataIntervals: {
				hardDelete: 15,
				softDelete: 60,
			},
			concurrency: {
				productionLimit: -1,
				evaluationLimit: -1,
			},
			queueRecovery: {
				interval: 180,
				batchSize: 100,
			},
			queueRetention: {
				keepLastCompleted: 0,
				keepLastFailed: 0,
			},
			recovery: {
				maxLastExecutions: 3,
				workflowDeactivationEnabled: false,
				maxResumeAttempts: 2,
			},
			saveDataOnError: 'all',
			saveDataOnSuccess: 'all',
			saveExecutionProgress: false,
			saveDataManualExecutions: true,
			maxDisplaySize: 100 * 1024 * 1024,
			webhookResponseRelaySizeMaxMiB: 64,
			webhookResponseRelayOffloadEnabled: false,
		},
		memoryGuard: {
			enabled: false,
			holdLevel: 0.8,
			resumeLevel: 0.75,
			stopLevel: 0.85,
			criticalLevel: 0.95,
			stopsToUnpublish: 3,
		},
		diagnostics: {
			enabled: true,
			frontendConfig: '1zPn9bgWPzlQc0p8Gj1uiK6DOTn;https://telemetry.n8n.io',
			backendConfig: '1zPn7YoGC3ZXE9zLeTKLuQCB4F6;https://telemetry.n8n.io',
			posthogConfig: {
				apiKey: 'phc_kMstNfAgBcBkWSh6KdsgN09heqqNe5VNmalHP1Ni9Q4',
				apiHost: 'https://ph.n8n.io',
			},
		},
		aiAssistant: {
			baseUrl: '',
		},
		aiGateway: {
			enabled: true,
		},
		aiBuilder: {
			apiKey: '',
		},
		collaboration: {
			crdt: 'off',
		},
		workflowHistory: {
			pruneTime: -1,
		},
		sso: {
			justInTimeProvisioning: true,
			redirectLoginToSso: true,
			saml: {
				loginEnabled: false,
				loginLabel: '',
			},
			oidc: {
				loginEnabled: false,
			},
			ldap: {
				loginEnabled: false,
				loginLabel: '',
			},
			provisioning: {
				scopesProvisionInstanceRole: false,
				scopesProvisionProjectRoles: false,
				scopesName: 'n8n',
				scopesInstanceRoleClaimName: 'n8n_instance_role',
				scopesProjectsRolesClaimName: 'n8n_projects',
				scopesUseExpressionMapping: false,
			},
		},
		ssrfProtection: {
			enabled: false,
			blockedIpRanges: [...SSRF_DEFAULT_BLOCKED_IP_RANGES],
			allowedIpRanges: [],
			allowedHostnames: [],
			blockedHostnames: [],
			dnsCacheMaxSize: 1024 * 1024,
		},
		httpRequest: {
			enforceGlobalUserAgent: false,
			globalUserAgentValue: '',
			responseBodyReadTimeout: 300000,
		},
		outboundProxy: {
			mode: 'all',
		},
		redis: {
			prefix: 'n8n',
		},
		externalFrontendHooksUrls: '',
		// @ts-expect-error structuredClone ignores properties defined as a getter
		ai: {
			enabled: false,
			timeout: 3600000,
			allowSendingParameterValues: true,
			maxAgentPassthroughBinarySizeBytes: 50 * 1024 * 1024,
		},
		workflowHistoryCompaction: {
			batchDelayMs: 1_000,
			batchSize: 100,
			optimizingMinimumAgeHours: 0.25,
			optimizingTimeWindowHours: 2,
			trimmingMinimumAgeDays: 6,
			trimmingTimeWindowDays: 2,
		},
		expressionEngine: {
			engine: 'vm',
			frontendEngine: 'quickjs',
			poolSize: 1,
			maxCodeCacheSize: 1024,
			bridgeTimeout: 5000,
			bridgeMemoryLimit: 128,
			observabilityEnabled: true,
			tracesEnabled: false,
			slowEvaluationThresholdMs: 50,
			tracesSampleRate: 0.0,
			allowWebhookIsolateSkip: true,
			lazyAcquire: true,
			compileCache: true,
			nativeEvaluation: true,
			nativeEvaluationVerifySample: 0,
		},
		instanceSettingsLoader: {
			ownerManagedByEnv: false,
			ownerEmail: '',
			ownerFirstName: 'Instance',
			ownerLastName: 'Owner',
			ownerPasswordHash: '',
			ssoManagedByEnv: false,
			oidcClientId: '',
			oidcClientSecret: '',
			oidcDiscoveryEndpoint: '',
			oidcLoginEnabled: false,
			oidcPrompt: 'select_account',
			oidcAcrValues: '',
			oidcAdditionalScopes: '',
			oidcRpInitiatedLogoutEnabled: false,
			ssoUserRoleProvisioning: 'disabled',
			securityPolicyManagedByEnv: false,
			mfaEnforcedEnabled: false,
			personalSpacePublishingEnabled: true,
			personalSpaceSharingEnabled: true,
			workflowReviewsEnabled: false,
			workflowReviewsAlwaysRequired: false,
			dataRedactionEnforcementScope: 'none',
			samlMetadata: '',
			samlMetadataUrl: '',
			samlLoginEnabled: false,
			logStreamingManagedByEnv: false,
			logStreamingDestinations: '',
			mcpManagedByEnv: false,
			mcpAccessEnabled: false,
			skillSyncManagedByEnv: false,
			skillSyncEnabled: false,
			knowledgeCollectionsManagedByEnv: false,
			preferencesManagedByEnv: false,
			preferencesEnabled: false,
			communityPackagesManagedByEnv: false,
			communityPackages: '',
		},
		agents: {
			planToolsEnabled: false,
			checkpointTtlSeconds: 345600,
			tracingEnabled: true,
			tracingRecordInputs: true,
			tracingRecordOutputs: true,
			tracingRecordAssistant: false,
			allowReportingTraces: false,
			modules: [],
			humanReviewEnabled: false,
			backgroundTasksEnabled: false,
			serviceAccountsEnabled: false,
			sandboxEnabled: false,
			sharedPersonalCredentialsEnabled: false,
			sandboxFilesEnabled: false,
			sandboxImage: 'daytonaio/sandbox:0.11.0',
			sandboxSnapshot: 'daytonaio/sandbox:0.8.0',
			sandboxTimeout: 300000,
			sandboxEphemeral: false,
			sandboxEgressPolicy: 'opt-in',
			maxGeneratedFileSizeMb: 50,
			maxGeneratedFileCount: 100,
			maxGeneratedTotalMb: 500,
			maxTotalMb: 1536,
			maxImportMb: 200,
			channelReconcileIntervalSeconds: 60,
			webhookChannelRateLimit: 300,
			whatsAppAllowTemporaryToken: false,
			runOnWorkers: false,
			workerConcurrency: 30,
			mainMaxTurns: 20,
			turnTimeoutSeconds: 0,
		},
	} satisfies GlobalConfigShape;

	it('should use all default values when no env variables are defined', () => {
		process.env = {};
		const config = Container.get(GlobalConfig);
		// Makes sure the objects are structurally equal while respecting getters,
		// which `toEqual` and `toBe` does not do.
		expect(defaultConfig).toMatchObject(config);
		expect(config).toMatchObject(defaultConfig);
		expect(readFileSyncMock).not.toHaveBeenCalled();
	});

	it('should parse N8N_AGENTS_TRACING_ENABLED from env variables', () => {
		process.env = {
			N8N_AGENTS_TRACING_ENABLED: 'false',
		};
		const config = Container.get(GlobalConfig);

		expect(config.agents.tracingEnabled).toBe(false);
	});

	it('should parse N8N_POLLER_DURABLE_CURSORS_ENABLED from env variables', () => {
		process.env = {
			N8N_POLLER_DURABLE_CURSORS_ENABLED: 'false',
		};
		const config = Container.get(GlobalConfig);

		expect(config.scheduler.durableCursorsEnabled).toBe(false);
	});

	it('should parse N8N_AGENTS_TRACING_RECORD_INPUTS from env variables', () => {
		process.env = {
			N8N_AGENTS_TRACING_RECORD_INPUTS: 'false',
		};
		const config = Container.get(GlobalConfig);

		expect(config.agents.tracingRecordInputs).toBe(false);
	});

	it('should parse N8N_AGENTS_TRACING_RECORD_OUTPUTS from env variables', () => {
		process.env = {
			N8N_AGENTS_TRACING_RECORD_OUTPUTS: 'false',
		};
		const config = Container.get(GlobalConfig);

		expect(config.agents.tracingRecordOutputs).toBe(false);
	});

	it('should parse N8N_AGENTS_TRACING_RECORD_ASSISTANT from env variables', () => {
		process.env = {
			N8N_AGENTS_TRACING_RECORD_ASSISTANT: 'true',
		};
		const config = Container.get(GlobalConfig);

		expect(config.agents.tracingRecordAssistant).toBe(true);
	});

	it('should parse N8N_AGENTS_ALLOW_REPORTING_TRACES from env variables', () => {
		process.env = {
			N8N_AGENTS_ALLOW_REPORTING_TRACES: 'true',
		};
		const config = Container.get(GlobalConfig);

		expect(config.agents.allowReportingTraces).toBe(true);
	});

	it('should parse N8N_AGENTS_AI_SANDBOX_SNAPSHOT from env variables', () => {
		process.env = {
			N8N_AGENTS_AI_SANDBOX_SNAPSHOT: 'n8n/agent-knowledge:1.2.3',
		};
		const config = Container.get(GlobalConfig);

		expect(config.agents.sandboxSnapshot).toBe('n8n/agent-knowledge:1.2.3');
	});

	it.each([
		['true', true],
		['false', false],
	])('should parse workflow suggestions enabled=%s', (value, expected) => {
		process.env = { N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED: value };

		expect(Container.get(GlobalConfig).instanceAi.workflowSuggestionsEnabled).toBe(expected);
	});

	it.each(['native', 'brave', 'searxng', 'disabled'])(
		'reads the Assistant search provider %s',
		(provider) => {
			process.env = { N8N_INSTANCE_AI_SEARCH_PROVIDER: provider };
			expect(Container.get(GlobalConfig).instanceAi.searchProvider).toBe(provider);
		},
	);

	it.each([
		['chat', 'chat', 0],
		['chat-completions', 'auto', 1],
	])('should read the Assistant model API format %s as %s', (value, expected, warnings) => {
		process.env = { N8N_INSTANCE_AI_MODEL_API_FORMAT: value };

		expect(Container.get(GlobalConfig).instanceAi.modelApiFormat).toBe(expected);
		expect(consoleWarnMock).toHaveBeenCalledTimes(warnings);
	});

	it.each([
		{ value: 'true', expected: true },
		{ value: 'false', expected: false },
		{ value: undefined, expected: undefined },
	])('reads N8N_MCP_SKILLS_ENABLED=$value without a plan default', ({ value, expected }) => {
		process.env = { N8N_MCP_MANAGED_BY_ENV: 'true', N8N_MCP_SKILLS_ENABLED: value };

		expect(Container.get(GlobalConfig).instanceSettingsLoader.mcpSkillsEnabled).toBe(expected);
	});

	it('should parse N8N_MANAGED_OAUTH_SHOW_SCOPES from env variables', () => {
		process.env = {
			N8N_MANAGED_OAUTH_SHOW_SCOPES: 'googleOAuth2Api,microsoftOAuth2Api',
		};
		const config = Container.get(GlobalConfig);

		expect(config.credentials.overwrite.showScopes).toEqual([
			'googleOAuth2Api',
			'microsoftOAuth2Api',
		]);
	});

	it('should use values from env variables when defined', () => {
		process.env = {
			DB_POSTGRESDB_HOST: 'some-host',
			DB_POSTGRESDB_USER: 'n8n',
			DB_POSTGRESDB_IDLE_CONNECTION_TIMEOUT: '10000',
			DB_TABLE_PREFIX: 'test_',
			DB_PING_INTERVAL_SECONDS: '2',
			NODES_INCLUDE: '["n8n-nodes-base.hackerNews"]',
			DB_LOGGING_MAX_EXECUTION_TIME: '0',
			N8N_METRICS: 'TRUE',
			N8N_TEMPLATES_ENABLED: '0',
			N8N_DYNAMIC_BANNERS_ENDPOINT: 'https://localhost:5678/api/banners',
			N8N_DYNAMIC_BANNERS_ENABLED: 'false',
			N8N_PASSWORD_MIN_LENGTH: '12',
			N8N_ENFORCE_GLOBAL_USER_AGENT: 'true',
			N8N_GLOBAL_USER_AGENT_VALUE: 'AcmeCorp/1.0',
			N8N_AGENTS_AI_SANDBOX_EPHEMERAL: 'true',
			N8N_AGENTS_AI_SANDBOX_SNAPSHOT: 'n8n/agent-knowledge:1.2.3',
			N8N_WORKFLOW_REVIEWS_ENABLED: 'true',
			N8N_WORKFLOW_REVIEWS_ALWAYS_REQUIRED: 'true',
		};
		const config = Container.get(GlobalConfig);

		// structuredClone omits prototype getters.
		const { humanReviewEnabled: _humanReviewEnabled, ...agentDefaults } = defaultConfig.agents;
		expect(structuredClone(config)).toEqual({
			...defaultConfig,
			database: {
				logging: defaultConfig.database.logging,
				postgresdb: {
					...defaultConfig.database.postgresdb,
					host: 'some-host',
					user: 'n8n',
					idleTimeoutMs: 10_000,
				},
				sqlite: defaultConfig.database.sqlite,
				tablePrefix: 'test_',
				type: 'sqlite',
				pingIntervalSeconds: 2,
				pingTimeoutMs: 5_000,
				pingMaxFailuresBeforeRecovery: 3,
				minRecoveryBackoffMs: 1_000,
				maxRecoveryBackoffMs: 30_000,
				connectionAcquisitionTimeoutMs: 30_000,
				startupConnectMaxRetries: 5,
			},
			endpoints: {
				...defaultConfig.endpoints,
				metrics: {
					...defaultConfig.endpoints.metrics,
					enable: true,
				},
			},
			nodes: {
				...defaultConfig.nodes,
				include: ['n8n-nodes-base.hackerNews'],
			},
			templates: {
				...defaultConfig.templates,
				enabled: false,
			},
			dynamicBanners: {
				endpoint: 'https://localhost:5678/api/banners',
				enabled: false,
			},
			userManagement: {
				...defaultConfig.userManagement,
				password: {
					minLength: 12,
				},
			},
			httpRequest: {
				enforceGlobalUserAgent: true,
				globalUserAgentValue: 'AcmeCorp/1.0',
				responseBodyReadTimeout: 300000,
			},
			agents: {
				...agentDefaults,
				sandboxEphemeral: true,
				sandboxSnapshot: 'n8n/agent-knowledge:1.2.3',
			},
			instanceSettingsLoader: {
				...defaultConfig.instanceSettingsLoader,
				workflowReviewsEnabled: true,
				workflowReviewsAlwaysRequired: true,
			},
		});
		expect(readFileSyncMock).not.toHaveBeenCalled();
	});

	it('should read values from files using _FILE env variables', () => {
		const passwordFile = '/path/to/postgres/password';
		process.env = {
			DB_POSTGRESDB_PASSWORD_FILE: passwordFile,
		};
		readFileSyncMock.mockReturnValueOnce('password-from-file');

		const config = Container.get(GlobalConfig);
		const expected = {
			...defaultConfig,
			database: {
				...defaultConfig.database,
				postgresdb: {
					...defaultConfig.database.postgresdb,
					password: 'password-from-file',
				},
			},
		};
		// Makes sure the objects are structurally equal while respecting getters,
		// which `toEqual` and `toBe` does not do.
		expect(config).toMatchObject(expected);
		expect(expected).toMatchObject(config);
		expect(readFileSyncMock).toHaveBeenCalled();
	});

	it('should warn when _FILE env variable value contains whitespace', () => {
		const passwordFile = '/path/to/postgres/password';
		process.env = {
			DB_POSTGRESDB_PASSWORD_FILE: passwordFile,
		};
		readFileSyncMock.mockReturnValueOnce('password-from-file\n');

		const config = Container.get(GlobalConfig);
		expect(config.database.postgresdb.password).toBe('password-from-file');
		expect(consoleWarnMock).toHaveBeenCalledWith(
			expect.stringContaining(
				'DB_POSTGRESDB_PASSWORD_FILE contained leading or trailing whitespace',
			),
		);
	});

	it('should handle invalid numbers', () => {
		process.env = {
			DB_LOGGING_MAX_EXECUTION_TIME: 'abcd',
		};
		const config = Container.get(GlobalConfig);
		expect(config.database.logging.maxQueryExecutionTime).toEqual(0);
		expect(consoleWarnMock).toHaveBeenCalledWith(
			'Invalid number value for DB_LOGGING_MAX_EXECUTION_TIME: abcd',
		);
	});

	describe('memory guard config', () => {
		it('should read the levels and the stops to unpublish from env variables', () => {
			process.env = {
				N8N_MEMORY_GUARD_RESUME_LEVEL: '0.6',
				N8N_MEMORY_GUARD_HOLD_LEVEL: '0.7',
				N8N_MEMORY_GUARD_STOP_LEVEL: '0.8',
				N8N_MEMORY_GUARD_CRITICAL_LEVEL: '0.9',
				N8N_MEMORY_GUARD_STOPS_TO_UNPUBLISH: '0',
			};
			const { memoryGuard } = Container.get(GlobalConfig);
			expect(memoryGuard).toMatchObject({
				resumeLevel: 0.6,
				holdLevel: 0.7,
				stopLevel: 0.8,
				criticalLevel: 0.9,
				stopsToUnpublish: 0,
			});
		});

		it('should fall back to the default levels when the levels do not increase', () => {
			process.env = { N8N_MEMORY_GUARD_HOLD_LEVEL: '0.9' };
			const { memoryGuard } = Container.get(GlobalConfig);
			expect(memoryGuard).toMatchObject({
				resumeLevel: 0.75,
				holdLevel: 0.8,
				stopLevel: 0.85,
				criticalLevel: 0.95,
			});
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('Memory guard levels must increase'),
			);
		});

		it('should reject a level above 1 and fall back to its default', () => {
			process.env = { N8N_MEMORY_GUARD_CRITICAL_LEVEL: '95' };
			const { memoryGuard } = Container.get(GlobalConfig);
			expect(memoryGuard.criticalLevel).toBe(0.95);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_MEMORY_GUARD_CRITICAL_LEVEL'),
			);
		});
	});

	describe('database recovery config validation', () => {
		it('should reject DB_PING_MAX_FAILURES_BEFORE_RECOVERY below 1 and fall back to the default', () => {
			process.env = { DB_PING_MAX_FAILURES_BEFORE_RECOVERY: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.database.pingMaxFailuresBeforeRecovery).toBe(3);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('DB_PING_MAX_FAILURES_BEFORE_RECOVERY'),
			);
		});

		it('should reject an empty DB_PING_MAX_FAILURES_BEFORE_RECOVERY (coerces to 0, not NaN)', () => {
			process.env = { DB_PING_MAX_FAILURES_BEFORE_RECOVERY: '' };
			const config = Container.get(GlobalConfig);
			expect(config.database.pingMaxFailuresBeforeRecovery).toBe(3);
		});

		it('should reject DB_RECOVERY_BACKOFF_MIN_MS of 0 and fall back to the default', () => {
			process.env = { DB_RECOVERY_BACKOFF_MIN_MS: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.database.minRecoveryBackoffMs).toBe(1000);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('DB_RECOVERY_BACKOFF_MIN_MS'),
			);
		});

		it('should reject a negative DB_RECOVERY_BACKOFF_MAX_MS and fall back to the default', () => {
			process.env = { DB_RECOVERY_BACKOFF_MAX_MS: '-5' };
			const config = Container.get(GlobalConfig);
			expect(config.database.maxRecoveryBackoffMs).toBe(30000);
		});

		it('should accept 0 for DB_CONNECTION_ACQUISITION_TIMEOUT_MS (wait indefinitely)', () => {
			process.env = { DB_CONNECTION_ACQUISITION_TIMEOUT_MS: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.database.connectionAcquisitionTimeoutMs).toBe(0);
		});

		it('should reject a negative DB_CONNECTION_ACQUISITION_TIMEOUT_MS and fall back to the default', () => {
			process.env = { DB_CONNECTION_ACQUISITION_TIMEOUT_MS: '-1' };
			const config = Container.get(GlobalConfig);
			expect(config.database.connectionAcquisitionTimeoutMs).toBe(30000);
		});

		it('should accept valid recovery overrides', () => {
			process.env = {
				DB_PING_MAX_FAILURES_BEFORE_RECOVERY: '5',
				DB_RECOVERY_BACKOFF_MIN_MS: '500',
				DB_RECOVERY_BACKOFF_MAX_MS: '60000',
				DB_CONNECTION_ACQUISITION_TIMEOUT_MS: '10000',
			};
			const config = Container.get(GlobalConfig);
			expect(config.database.pingMaxFailuresBeforeRecovery).toBe(5);
			expect(config.database.minRecoveryBackoffMs).toBe(500);
			expect(config.database.maxRecoveryBackoffMs).toBe(60000);
			expect(config.database.connectionAcquisitionTimeoutMs).toBe(10000);
		});
	});

	describe('public API rate limit config', () => {
		it('should read the rate limit settings from env variables', () => {
			process.env = {
				N8N_PUBLIC_API_RATE_LIMIT_ENABLED: 'true',
				N8N_PUBLIC_API_RATE_LIMIT_GLOBAL_READ_LIMIT: '100',
				N8N_PUBLIC_API_RATE_LIMIT_GLOBAL_READ_WINDOW_SECONDS: '10',
				N8N_PUBLIC_API_RATE_LIMIT_GLOBAL_WRITE_LIMIT: '50',
				N8N_PUBLIC_API_RATE_LIMIT_GLOBAL_WRITE_WINDOW_SECONDS: '20',
				N8N_PUBLIC_API_RATE_LIMIT_ENDPOINT_READ_LIMIT: '30',
				N8N_PUBLIC_API_RATE_LIMIT_ENDPOINT_READ_WINDOW_SECONDS: '30',
				N8N_PUBLIC_API_RATE_LIMIT_ENDPOINT_WRITE_LIMIT: '10',
				N8N_PUBLIC_API_RATE_LIMIT_ENDPOINT_WRITE_WINDOW_SECONDS: '40',
			};
			const config = Container.get(GlobalConfig);
			expect(config.publicApi.rateLimit).toEqual({
				enabled: true,
				globalReadLimit: 100,
				globalReadWindowSeconds: 10,
				globalWriteLimit: 50,
				globalWriteWindowSeconds: 20,
				endpointReadLimit: 30,
				endpointReadWindowSeconds: 30,
				endpointWriteLimit: 10,
				endpointWriteWindowSeconds: 40,
			});
		});

		it('should accept a limit of 0', () => {
			process.env = { N8N_PUBLIC_API_RATE_LIMIT_ENDPOINT_READ_LIMIT: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.publicApi.rateLimit.endpointReadLimit).toBe(0);
		});

		it.each(['-1', '1.5', 'abc'])(
			'should reject a limit of %s and fall back to the default',
			(value) => {
				process.env = { N8N_PUBLIC_API_RATE_LIMIT_GLOBAL_WRITE_LIMIT: value };
				const config = Container.get(GlobalConfig);
				expect(config.publicApi.rateLimit.globalWriteLimit).toBe(600);
				expect(consoleWarnMock).toHaveBeenCalledWith(
					expect.stringContaining('N8N_PUBLIC_API_RATE_LIMIT_GLOBAL_WRITE_LIMIT'),
				);
			},
		);

		it.each(['0', '-1', '1.5'])(
			'should reject a window of %s and fall back to the default',
			(value) => {
				process.env = { N8N_PUBLIC_API_RATE_LIMIT_ENDPOINT_WRITE_WINDOW_SECONDS: value };
				const config = Container.get(GlobalConfig);
				expect(config.publicApi.rateLimit.endpointWriteWindowSeconds).toBe(60);
				expect(consoleWarnMock).toHaveBeenCalledWith(
					expect.stringContaining('N8N_PUBLIC_API_RATE_LIMIT_ENDPOINT_WRITE_WINDOW_SECONDS'),
				);
			},
		);
	});

	describe('data table cleanup interval config validation', () => {
		it('should accept a positive N8N_DATA_TABLES_CLEANUP_INTERVAL_MS', () => {
			process.env = { N8N_DATA_TABLES_CLEANUP_INTERVAL_MS: '30000' };
			const config = Container.get(GlobalConfig);
			expect(config.dataTable.cleanupIntervalMs).toBe(30000);
		});

		it.each(['0', '-5', '1500.5'])(
			'should reject a data table cleanup interval of %s and fall back to the default',
			(value) => {
				process.env = { N8N_DATA_TABLES_CLEANUP_INTERVAL_MS: value };
				const config = Container.get(GlobalConfig);
				expect(config.dataTable.cleanupIntervalMs).toBe(60000);
				expect(consoleWarnMock).toHaveBeenCalledWith(
					expect.stringContaining('N8N_DATA_TABLES_CLEANUP_INTERVAL_MS'),
				);
			},
		);
	});

	describe('workflow publication outbox cleanup config validation', () => {
		it('should reject a cleanup interval of 0 and fall back to the default', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_INTERVAL_SECONDS: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.publicationOutboxCleanupIntervalSeconds).toBe(1200);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_INTERVAL_SECONDS'),
			);
		});

		it('should accept a positive cleanup interval', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_INTERVAL_SECONDS: '60' };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.publicationOutboxCleanupIntervalSeconds).toBe(60);
		});

		it('should reject a cleanup batch size of 0 and fall back to the default', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_BATCH_SIZE: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.publicationOutboxCleanupBatchSize).toBe(1000);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_BATCH_SIZE'),
			);
		});

		it('should accept a positive cleanup batch size', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_OUTBOX_CLEANUP_BATCH_SIZE: '50' };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.publicationOutboxCleanupBatchSize).toBe(50);
		});

		it('should reject a consumer concurrency of 0 and fall back to the default', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_CONCURRENCY: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.workflowPublicationConcurrency).toBe(5);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_PUBLICATION_CONCURRENCY'),
			);
		});

		it('should accept a positive consumer concurrency', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_CONCURRENCY: '3' };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.workflowPublicationConcurrency).toBe(3);
		});

		it('should reject an outbox lease above one day and fall back to the default', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_OUTBOX_LEASE_SECONDS: `${100 * 24 * 60 * 60}` };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.publicationOutboxLeaseSeconds).toBe(120);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_PUBLICATION_OUTBOX_LEASE_SECONDS'),
			);
		});

		it('should reject an outbox lease of 0 and fall back to the default', () => {
			process.env = { N8N_WORKFLOW_PUBLICATION_OUTBOX_LEASE_SECONDS: '0' };
			const config = Container.get(GlobalConfig);
			expect(config.workflows.publicationOutboxLeaseSeconds).toBe(120);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_PUBLICATION_OUTBOX_LEASE_SECONDS'),
			);
		});
	});

	describe('lease claim settings', () => {
		const settings = [
			['N8N_LEASES_CLAIM_POLL_MS', 'claimPollMs', 2000, 1_000_000_000],
			['N8N_LEASES_CLAIM_BATCH', 'claimBatch', 25, 1000],
			['N8N_LEASES_BACKOFF_BASE_SECONDS', 'backoffBaseSeconds', 5, 2_147_483],
			['N8N_LEASES_BACKOFF_MAX_SECONDS', 'backoffMaxSeconds', 300, 2_147_483],
			['N8N_LEASES_RUNTIME_BACKOFF_SECONDS', 'runtimeBackoffSeconds', 5, 2_147_483],
			['N8N_LEASES_HANDOVER_SECONDS', 'handoverSeconds', 30, 2_147_483],
			['N8N_LEASES_DISARM_GRACE_SECONDS', 'disarmGraceSeconds', 10, 2_147_483],
			['N8N_LEASES_SHUTDOWN_GRACE_SECONDS', 'shutdownGraceSeconds', 10, 2_147_483],
			['N8N_LEASES_SYNC_LOCK_SECONDS', 'syncLockSeconds', 30, 2_147_483],
			['N8N_LEASES_FULL_PASS_SECONDS', 'fullPassSeconds', 300, 2_147_483],
		] as const;

		describe.each(settings)('%s', (envName, key, defaultValue, bound) => {
			it('should default to the documented value', () => {
				process.env = {};
				expect(Container.get(GlobalConfig).leases[key]).toBe(defaultValue);
			});

			it('should accept the upper bound', () => {
				process.env = { [envName]: String(bound) };
				expect(Container.get(GlobalConfig).leases[key]).toBe(bound);
			});

			it.each(['0', '-1', '1.5', 'abc', String(bound + 1)])(
				'should reject %s and fall back to the default',
				(value) => {
					process.env = { [envName]: value };
					expect(Container.get(GlobalConfig).leases[key]).toBe(defaultValue);
					expect(consoleWarnMock).toHaveBeenCalledWith(expect.stringContaining(envName));
				},
			);
		});

		describe.each([
			['N8N_LEASES_RENEW_JITTER_RATIO', 'renewJitterRatio', 0.1],
			['N8N_LEASES_CLAIM_POLL_JITTER_RATIO', 'claimPollJitterRatio', 0.2],
		] as const)('%s', (envName, key, defaultValue) => {
			it('should default to the documented value', () => {
				process.env = {};
				expect(Container.get(GlobalConfig).leases[key]).toBe(defaultValue);
			});

			it.each([
				['0', 0],
				['0.5', 0.5],
				['0.99', 0.99],
			])('should accept %s', (value, expected) => {
				process.env = { [envName]: value };
				expect(Container.get(GlobalConfig).leases[key]).toBe(expected);
			});

			it.each(['-0.1', '1', '1.5', 'abc'])(
				'should reject %s and fall back to the default',
				(value) => {
					process.env = { [envName]: value };
					expect(Container.get(GlobalConfig).leases[key]).toBe(defaultValue);
					expect(consoleWarnMock).toHaveBeenCalledWith(expect.stringContaining(envName));
				},
			);
		});
	});

	describe('N8N_LEASES_HELD_CHECK_TIMEOUT_MS', () => {
		it.each([
			[{}, 4500],
			[{ N8N_LEASES_RENEW_SECONDS: '4' }, 3600],
			[{ N8N_LEASES_RENEW_SECONDS: '4', N8N_LEASES_RENEW_JITTER_RATIO: '0' }, 4000],
			[{ N8N_LEASES_RENEW_SECONDS: '4', N8N_LEASES_HELD_CHECK_TIMEOUT_MS: '0' }, 3600],
		])('should default to the shortest renewal wait with %o', (env, expected) => {
			process.env = env;
			expect(Container.get(GlobalConfig).leases.heldLeaseCheckTimeoutMs).toBe(expected);
		});

		it('should keep an explicit value', () => {
			process.env = { N8N_LEASES_RENEW_SECONDS: '4', N8N_LEASES_HELD_CHECK_TIMEOUT_MS: '1000' };
			expect(Container.get(GlobalConfig).leases.heldLeaseCheckTimeoutMs).toBe(1000);
		});
	});

	it('should clamp password min length to valid range', () => {
		process.env = { N8N_PASSWORD_MIN_LENGTH: '100' };
		const config = Container.get(GlobalConfig);
		expect(config.userManagement.password.minLength).toEqual(64);
	});

	it('should floor password min length at 8', () => {
		process.env = { N8N_PASSWORD_MIN_LENGTH: '2' };
		const config = Container.get(GlobalConfig);
		expect(config.userManagement.password.minLength).toEqual(8);
	});

	describe('string unions', () => {
		it('on invalid value, should warn and fall back to default value', () => {
			process.env = {
				N8N_RUNNERS_MODE: 'non-existing-mode',
				DB_TYPE: 'postgresdb',
			};

			const globalConfig = Container.get(GlobalConfig);
			expect(globalConfig.taskRunners.mode).toEqual('internal');
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining(
					'Invalid value for N8N_RUNNERS_MODE - Invalid option: expected one of "internal"|"external". Falling back to default value.',
				),
			);

			expect(globalConfig.database.type).toEqual('postgresdb');
		});

		it('should validate crossOriginOpenerPolicy enum values', () => {
			process.env = {
				N8N_CROSS_ORIGIN_OPENER_POLICY: 'same-origin',
			};

			const globalConfig = Container.get(GlobalConfig);
			expect(globalConfig.security.crossOriginOpenerPolicy).toEqual('same-origin');
		});

		it('should warn and fall back to default for invalid crossOriginOpenerPolicy', () => {
			process.env = {
				N8N_CROSS_ORIGIN_OPENER_POLICY: 'invalid-policy',
			};

			const globalConfig = Container.get(GlobalConfig);
			expect(globalConfig.security.crossOriginOpenerPolicy).toEqual('same-origin-allow-popups');
		});
	});

	describe('leased trigger node types', () => {
		const parse = (value: string) => {
			process.env = { N8N_WORKFLOW_LEASED_TRIGGER_NODE_TYPES: value };
			return Container.get(GlobalConfig).workflows.leasedTriggerNodeTypes;
		};

		it('should parse comma-separated entries and ignore whitespace and empty entries', () => {
			expect(parse(' a@1 , ,b @ 1.1,')).toEqual([
				{ nodeType: 'a', minVersion: 1 },
				{ nodeType: 'b', minVersion: 1.1 },
			]);
		});

		it('should split a scoped type at the last @', () => {
			expect(parse('@scope/pkg.node@2')).toEqual([{ nodeType: '@scope/pkg.node', minVersion: 2 }]);
		});

		it('should return an empty list for a blank value', () => {
			expect(parse('  , ')).toEqual([]);
		});

		it.each([
			['an empty version', 'a@'],
			['an infinite version', 'a@Infinity'],
			['a non-numeric version', 'a@x'],
			['a zero version', 'a@0'],
			['a duplicate type with different spacing', 'a@1, a @2'],
			['an empty type', '@1'],
		])('should warn and fall back to an empty list for %s', (_, value) => {
			expect(parse(value)).toEqual([]);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_WORKFLOW_LEASED_TRIGGER_NODE_TYPES'),
			);
		});
	});

	describe('deprecated node versions', () => {
		const parse = (value: string) => {
			process.env = { N8N_DEPRECATED_NODE_VERSIONS: value };
			return Container.get(GlobalConfig).nodes.deprecatedNodeVersions;
		};

		it('should parse a JSON array of strings', () => {
			expect(parse('["n8n-nodes-base.httpRequest@1", "n8n-nodes-base.set@2"]')).toEqual([
				'n8n-nodes-base.httpRequest@1',
				'n8n-nodes-base.set@2',
			]);
		});

		it('should return an empty list for an empty value, with no warning', () => {
			expect(parse('')).toEqual([]);
			expect(consoleWarnMock).not.toHaveBeenCalled();
		});

		it('should keep the list when an element is not a string', () => {
			expect(parse('["n8n-nodes-base.httpRequest@1", 4.1, {"a": 1}]')).toEqual([
				'n8n-nodes-base.httpRequest@1',
				'4.1',
				'{"a":1}',
			]);
			expect(consoleWarnMock).not.toHaveBeenCalled();
		});

		it.each([
			['a value that is not JSON', '[n8n-nodes-base.httpRequest@1]'],
			['a JSON object', '{"n8n-nodes-base.httpRequest": 1}'],
		])('should warn and fall back to an empty list for %s', (_, value) => {
			expect(parse(value)).toEqual([]);
			expect(consoleWarnMock).toHaveBeenCalledWith(
				expect.stringContaining('N8N_DEPRECATED_NODE_VERSIONS'),
			);
		});
	});

	it('falls back to the default for a negative or infinite agent file cap', () => {
		process.env = {
			N8N_AGENTS_FILES_MAX_TOTAL_MB: '-1',
			N8N_AGENTS_FILES_MAX_IMPORT_MB: 'Infinity',
			N8N_AGENTS_FILES_MAX_GENERATED_COUNT: '20',
		};

		const config = Container.get(AgentsConfig);
		expect(config.maxTotalMb).toEqual(1536);
		expect(config.maxImportMb).toEqual(200);
		expect(config.maxGeneratedFileCount).toEqual(20);
	});

	it.each([
		{ value: '64000', expected: 64_000 },
		{ value: '1500.5', expected: 0 },
		{ value: '-1', expected: 0 },
	])('reads the Assistant output token limit $value as $expected', ({ value, expected }) => {
		process.env = { N8N_INSTANCE_AI_MAX_OUTPUT_TOKENS: value };

		expect(Container.get(GlobalConfig).instanceAi.maxOutputTokens).toEqual(expected);
	});

	describe('health endpoint transformation', () => {
		it('should add leading slash if not present', () => {
			process.env = {
				N8N_ENDPOINT_HEALTH: 'healthz',
			};

			const config = Container.get(GlobalConfig);
			expect(config.endpoints.health).toEqual('/healthz');
		});

		it('should keep leading slash if already present', () => {
			process.env = {
				N8N_ENDPOINT_HEALTH: '/custom-health',
			};

			const config = Container.get(GlobalConfig);
			expect(config.endpoints.health).toEqual('/custom-health');
		});

		it('should add leading slash to paths with multiple segments', () => {
			process.env = {
				N8N_ENDPOINT_HEALTH: 'api/v1/health',
			};

			const config = Container.get(GlobalConfig);
			expect(config.endpoints.health).toEqual('/api/v1/health');
		});
	});
});
