// Import zod alias support before importing Start command
import '@/zod-alias-support';

import { uninstallGlobalProxyAgent } from '@n8n/backend-network/testing';
import { CodeSandboxModule } from '@n8n/backend-module-code-sandbox';
import { mockInstance } from '@n8n/backend-test-utils';
import {
	AuthRolesService,
	DbConnection,
	DeploymentKeyRepository,
	FoldStepRegistry,
	SettingsRepository,
	WorkflowStatisticsRepository,
} from '@n8n/db';
import { LICENSE_FEATURES, Time } from '@n8n/constants';
import type { InvalidCertReason } from '@n8n_io/license-sdk';
import { Container } from '@n8n/di';
import { InstanceSettings, BinaryDataConfig, ErrorReporter } from 'n8n-core';
import http from 'node:http';
import https from 'node:https';

import { N8N_RELEASE_DATE, N8N_VERSION } from '@/constants';

import { EncryptionBootstrapService } from '@/encryption/encryption-bootstrap.service';
import { MultiMainSetup } from '@/scaling/multi-main-setup.ee';
import { Start } from '../start';
import { WaitTracker } from '@/wait-tracker';
import { CrashLoopRecovery } from '@/crash-loop/crash-loop-recovery';
import { PubSubRegistry } from '@/scaling/pubsub/pubsub.registry';
import { DurableScheduler } from '@/scheduling/durable-scheduler';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowPublicationReconciler } from '@/workflows/publication/workflow-publication-reconciler.service';
import { LeasedTriggerWiring } from '@/workflows/triggers/leased-trigger-wiring';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AbstractServer } from '@/abstract-server';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { AuthHandlerRegistry } from '@/auth/auth-handler.registry';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { DeprecationService } from '@/deprecation/deprecation.service';
import { FeatureNotLicensedError } from '@/errors/feature-not-licensed.error';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { ActivityEventRelay } from '@/events/relays/activity.event-relay';
import { TelemetryEventRelay } from '@/events/relays/telemetry.event-relay';
import { WorkflowFailureNotificationEventRelay } from '@/events/relays/workflow-failure-notification.event-relay';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { CommunityPackagesConfig } from '@/modules/community-packages/community-packages.config';
import { CommunityPackagesService } from '@/modules/community-packages/community-packages.service';
import { OtelService } from '@/modules/otel/otel.service';
import { NodeTypes } from '@/node-types';
import { Push } from '@/push';
import { PollJobProvider } from '@/scheduling/poll-trigger-node/poll-job-provider';
import {
	JwtService,
	NodeTypesProxy,
	PostHogClient,
	PushProxy,
	RoleCacheService,
} from '@n8n/backend-services';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';
import { WorkflowStatisticsService } from '@/services/workflow-statistics.service';
import { ShutdownService } from '@/shutdown/shutdown.service';
import { TaskRunnerModule } from '@/task-runners/task-runner-module';

const aiPreferenceSettingsService = mockInstance(AiPreferenceSettingsService);
const authRolesService = mockInstance(AuthRolesService);
authRolesService.init.mockResolvedValue(undefined);

const roleCacheService = mockInstance(RoleCacheService);
roleCacheService.refreshCache.mockResolvedValue(undefined);
const leasedTriggerWiring = mockInstance(LeasedTriggerWiring);
const outboxConsumer = mockInstance(WorkflowPublicationOutboxConsumer);
outboxConsumer.init.mockResolvedValue(undefined);
const publicationReconciler = mockInstance(WorkflowPublicationReconciler);
const crashLoopRecovery = mockInstance(CrashLoopRecovery);
crashLoopRecovery.recover.mockResolvedValue(undefined);

const deploymentKeyRepository = mockInstance(DeploymentKeyRepository);
deploymentKeyRepository.findActiveIdentifier.mockResolvedValue(null);
deploymentKeyRepository.seedActiveIdentifier.mockResolvedValue(undefined);

const encryptionBootstrapService = mockInstance(EncryptionBootstrapService);
encryptionBootstrapService.run.mockResolvedValue(undefined);

const loadNodesAndCredentials = mockInstance(LoadNodesAndCredentials);
loadNodesAndCredentials.init.mockResolvedValue(undefined);
loadNodesAndCredentials.postProcessLoaders.mockResolvedValue(undefined);

const dbConnection = mockInstance(DbConnection);
dbConnection.init.mockResolvedValue(undefined);
dbConnection.migrate.mockResolvedValue(undefined);

mockInstance(ActiveWorkflowManager);
mockInstance(DeprecationService);
mockInstance(CredentialsOverwrites);
mockInstance(WaitTracker);
const license = mockInstance(License, {
	loadCertStr: async () => '',
	isMultiMainLicensed: () => true,
});
const multiMainSetup = mockInstance(MultiMainSetup);
multiMainSetup.registerEventHandlers.mockReturnValue(undefined);
const authHandlerRegistry = mockInstance(AuthHandlerRegistry);
authHandlerRegistry.init.mockResolvedValue(undefined);
const errorReporter = mockInstance(ErrorReporter);
errorReporter.init.mockResolvedValue(undefined);
mockInstance(NodeTypes);
const shutdownService = mockInstance(ShutdownService);
shutdownService.validate.mockReturnValue(undefined);
mockInstance(PostHogClient);
mockInstance(OtelService);
mockInstance(TelemetryEventRelay);
mockInstance(ActivityEventRelay);
mockInstance(WorkflowFailureNotificationEventRelay);
mockInstance(MessageEventBus);
mockInstance(CommunityPackagesConfig);
const communityPackagesService = mockInstance(CommunityPackagesService);
communityPackagesService.init.mockResolvedValue(undefined);
const taskRunnerModule = mockInstance(TaskRunnerModule);
taskRunnerModule.start.mockResolvedValue(undefined);
const codeSandboxModule = mockInstance(CodeSandboxModule);
const pollJobProvider = mockInstance(PollJobProvider);

const instanceSettings = Container.get(InstanceSettings);

const {
	FakeRunDataTracker,
	FakeMemoryGuardService,
	FakeMemoryGuardMetricsCollector,
	removeMemoryGuardJournal,
} = vi.hoisted(() => ({
	FakeRunDataTracker: class {},
	FakeMemoryGuardService: class {
		init = vi.fn();
	},
	FakeMemoryGuardMetricsCollector: class {
		init = vi.fn();
	},
	removeMemoryGuardJournal: vi.fn(),
}));
vi.mock('@/scheduling/system-tasks/main-system-tasks', () => ({
	mainSystemTasks: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/memory-guard/run-data-tracker', () => ({
	RunDataTracker: FakeRunDataTracker,
}));
vi.mock('@/memory-guard/memory-guard.service', () => ({
	MemoryGuardService: FakeMemoryGuardService,
}));
vi.mock('@/memory-guard/memory-guard-journal', () => ({ removeMemoryGuardJournal }));
vi.mock('@/metrics/prometheus/memory-guard-metrics.collector', () => ({
	MemoryGuardMetricsCollector: FakeMemoryGuardMetricsCollector,
}));

describe('Start - AuthRolesService initialization', () => {
	let start: Start;

	const setupInstanceSettings = (
		instanceType: 'main' | 'worker' | 'webhook',
		isMultiMain: boolean,
		isLeader: boolean,
	) => {
		// @ts-expect-error - Read-only property, but needed for testing
		instanceSettings.instanceType = instanceType;
		Object.defineProperty(instanceSettings, 'isMultiMain', {
			get: vi.fn(() => isMultiMain),
			configurable: true,
		});
		Object.defineProperty(instanceSettings, 'isLeader', {
			get: vi.fn(() => isLeader),
			configurable: true,
		});
	};

	beforeEach(() => {
		vi.clearAllMocks();
		Container.reset();

		// Re-register all mocks
		Container.set(AuthRolesService, authRolesService);
		Container.set(AiPreferenceSettingsService, aiPreferenceSettingsService);
		Container.set(RoleCacheService, roleCacheService);
		Container.set(LoadNodesAndCredentials, loadNodesAndCredentials);
		Container.set(DbConnection, dbConnection);
		Container.set(InstanceSettings, instanceSettings);
		Container.set(License, license);
		Container.set(ErrorReporter, errorReporter);
		Container.set(NodeTypes, mockInstance(NodeTypes));
		Container.set(ShutdownService, shutdownService);
		Container.set(ActiveWorkflowManager, mockInstance(ActiveWorkflowManager));
		Container.set(DeprecationService, mockInstance(DeprecationService));
		Container.set(CredentialsOverwrites, mockInstance(CredentialsOverwrites));
		Container.set(WaitTracker, mockInstance(WaitTracker));
		Container.set(MultiMainSetup, multiMainSetup);
		Container.set(AuthHandlerRegistry, authHandlerRegistry);
		Container.set(LeasedTriggerWiring, leasedTriggerWiring);
		Container.set(WorkflowPublicationOutboxConsumer, outboxConsumer);
		Container.set(WorkflowPublicationReconciler, publicationReconciler);
		Container.set(CrashLoopRecovery, crashLoopRecovery);
		Container.set(PubSubRegistry, mockInstance(PubSubRegistry));
		Container.set(DurableScheduler, mockInstance(DurableScheduler));
		Container.set(
			SettingsRepository,
			mockInstance(SettingsRepository, { findBy: vi.fn().mockResolvedValue([]) }),
		);
		Container.set(PostHogClient, mockInstance(PostHogClient));
		Container.set(OtelService, mockInstance(OtelService));
		Container.set(TelemetryEventRelay, mockInstance(TelemetryEventRelay));
		Container.set(ActivityEventRelay, mockInstance(ActivityEventRelay));
		Container.set(
			WorkflowFailureNotificationEventRelay,
			mockInstance(WorkflowFailureNotificationEventRelay),
		);
		Container.set(MessageEventBus, mockInstance(MessageEventBus));
		Container.set(Push, mockInstance(Push));
		Container.set(CommunityPackagesConfig, mockInstance(CommunityPackagesConfig));
		Container.set(CommunityPackagesService, communityPackagesService);
		Container.set(TaskRunnerModule, taskRunnerModule);
		Container.set(CodeSandboxModule, codeSandboxModule);
		Container.set(DeploymentKeyRepository, deploymentKeyRepository);
		Container.set(EncryptionBootstrapService, encryptionBootstrapService);
		Container.set(
			JwtService,
			mockInstance(JwtService, { initialize: vi.fn().mockResolvedValue(undefined) }),
		);
		Container.set(
			BinaryDataConfig,
			mockInstance(BinaryDataConfig, { initialize: vi.fn().mockResolvedValue(undefined) }),
		);
		Container.set(PollJobProvider, pollJobProvider);
		Container.set(WorkflowStatisticsRepository, mockInstance(WorkflowStatisticsRepository));
		Container.set(WorkflowStatisticsService, mockInstance(WorkflowStatisticsService));

		start = new Start();
		// @ts-expect-error - Accessing protected property for testing
		start.globalConfig = {
			executions: { mode: 'regular' },
			multiMainSetup: { enabled: false },
			endpoints: { disableUi: true, metrics: { enable: false }, health: '/health' },
			database: { type: 'sqlite' },
			security: { disablePrototypeHardening: false },
			sentry: {
				backendDsn: '',
				environment: 'test',
				deploymentName: 'test',
				profilingEnabled: false,
				tracesSampleRate: 0,
				eventLoopBlockThreshold: 0,
			},
			cache: { backend: 'memory' },
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			outboundProxy: { mode: 'all' },
			expressionEngine: { engine: 'legacy', poolSize: 1, maxCodeCacheSize: 1024 },
			workflows: { useWorkflowPublicationService: false },
			memoryGuard: { enabled: false },
		};
		// @ts-expect-error - Accessing protected method for testing
		start.initCrashJournal = vi.fn().mockResolvedValue(undefined);
		start.initLicense = vi.fn().mockResolvedValue(undefined);
		start.initOrchestration = vi.fn().mockResolvedValue(undefined);
		start.initBinaryDataService = vi.fn().mockResolvedValue(undefined);
		// @ts-expect-error - Accessing protected method for testing
		start.initDataDeduplicationService = vi.fn().mockResolvedValue(undefined);
		start.initExternalHooks = vi.fn().mockResolvedValue(undefined);
		// @ts-expect-error - Accessing private method for testing
		start.initInstanceSettingsLoader = vi.fn().mockResolvedValue(undefined);
		start.cleanupTestRunner = vi.fn().mockResolvedValue(undefined);
		// @ts-expect-error - Accessing private method for testing
		start.generateStaticAssets = vi.fn().mockResolvedValue(undefined);
		// @ts-expect-error - Accessing protected property for testing
		start.moduleRegistry = { initModules: vi.fn().mockResolvedValue(undefined) };
		// @ts-expect-error - Accessing protected property for testing
		start.executionContextHookRegistry = { init: vi.fn().mockResolvedValue(undefined) };
		// @ts-expect-error - Accessing protected property for testing
		start.license = license;
		// @ts-expect-error - Accessing protected property for testing
		start.server = mock<AbstractServer>({ init: vi.fn().mockResolvedValue(undefined) });
	});

	describe('init - conditional initialization based on instance type and leader status', () => {
		it('should initialize AuthRolesService when instanceType is main and not multi-main', async () => {
			setupInstanceSettings('main', false, false);

			await start.init();

			expect(authRolesService.init).toHaveBeenCalledTimes(1);
			expect(pollJobProvider.init).toHaveBeenCalledTimes(1);
			// The role cache is rebuilt after the role sync committed, never before it.
			expect(roleCacheService.refreshCache).toHaveBeenCalledTimes(1);
			expect(roleCacheService.refreshCache.mock.invocationCallOrder[0]).toBeGreaterThan(
				authRolesService.init.mock.invocationCallOrder[0],
			);
		});

		it('should register the push service on the push proxy before the modules initialize', async () => {
			setupInstanceSettings('main', false, false);
			const push = Container.get(Push);
			const pushProxy = mockInstance(PushProxy);
			const initModules = vi.fn().mockResolvedValue(undefined);
			// @ts-expect-error - Accessing protected property for testing
			start.moduleRegistry = { initModules };

			await start.init();

			expect(pushProxy.registerProvider).toHaveBeenCalledWith(push);
			expect(pushProxy.registerProvider.mock.invocationCallOrder[0]).toBeLessThan(
				initModules.mock.invocationCallOrder[0],
			);
		});

		it('should register the workflow statistics fold step before the modules initialize', async () => {
			setupInstanceSettings('main', false, false);
			const initModules = vi.fn().mockImplementation(async () => {
				const names = Container.get(FoldStepRegistry)
					.getAll()
					.map(({ name }) => name);
				expect(names).toContain('workflow_statistics');
			});
			// @ts-expect-error - Accessing protected property for testing
			start.moduleRegistry = { initModules };

			await start.init();

			expect(initModules).toHaveBeenCalledTimes(1);
			expect(
				Container.get(FoldStepRegistry)
					.getAll()
					.map(({ name }) => name),
			).toEqual(['workflow_statistics']);
		});

		it('should register node types on the node types proxy before the modules initialize', async () => {
			setupInstanceSettings('main', false, false);
			const nodeTypes = Container.get(NodeTypes);
			const nodeTypesProxy = mockInstance(NodeTypesProxy);
			const initModules = vi.fn().mockResolvedValue(undefined);
			// @ts-expect-error - Accessing protected property for testing
			start.moduleRegistry = { initModules };

			await start.init();

			expect(nodeTypesProxy.registerProvider).toHaveBeenCalledWith(nodeTypes);
			expect(nodeTypesProxy.registerProvider.mock.invocationCallOrder[0]).toBeGreaterThan(
				loadNodesAndCredentials.init.mock.invocationCallOrder[0],
			);
			expect(nodeTypesProxy.registerProvider.mock.invocationCallOrder[0]).toBeLessThan(
				initModules.mock.invocationCallOrder[0],
			);
		});

		it('should initialize AuthRolesService when instanceType is main, multi-main enabled, and is leader', async () => {
			setupInstanceSettings('main', true, true);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = {
				executions: { mode: 'queue' },
				multiMainSetup: { enabled: true },
				license: { autoRenewalEnabled: true },
				endpoints: { disableUi: true, metrics: { enable: false }, health: '/health' },
				database: { type: 'sqlite' },
				security: { disablePrototypeHardening: false },
				sentry: {
					backendDsn: '',
					environment: 'test',
					deploymentName: 'test',
					profilingEnabled: false,
					tracesSampleRate: 0,
					eventLoopBlockThreshold: 0,
				},
				cache: { backend: 'memory' },
				taskRunners: {},
				codeExecution: { backend: 'task-runners' },
				outboundProxy: { mode: 'all' },
				expressionEngine: { engine: 'legacy', poolSize: 1, maxCodeCacheSize: 1024 },
				workflows: { useWorkflowPublicationService: false },
				memoryGuard: { enabled: false },
			};

			await start.init();

			expect(authRolesService.init).toHaveBeenCalledTimes(1);
		});

		it('should NOT initialize AuthRolesService when instanceType is not main', async () => {
			setupInstanceSettings('worker', false, false);

			await start.init();

			expect(authRolesService.init).not.toHaveBeenCalled();
			expect(roleCacheService.refreshCache).not.toHaveBeenCalled();
		});

		it('should initialize AuthRolesService when instanceType is main, multi-main enabled, but NOT leader (advisory lock serializes)', async () => {
			setupInstanceSettings('main', true, false);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = {
				executions: { mode: 'queue' },
				multiMainSetup: { enabled: true },
				license: { autoRenewalEnabled: true },
				endpoints: { disableUi: true, metrics: { enable: false }, health: '/health' },
				database: { type: 'sqlite' },
				security: { disablePrototypeHardening: false },
				sentry: {
					backendDsn: '',
					environment: 'test',
					deploymentName: 'test',
					profilingEnabled: false,
					tracesSampleRate: 0,
					eventLoopBlockThreshold: 0,
				},
				cache: { backend: 'memory' },
				taskRunners: {},
				codeExecution: { backend: 'task-runners' },
				outboundProxy: { mode: 'all' },
				expressionEngine: { engine: 'legacy', poolSize: 1, maxCodeCacheSize: 1024 },
				workflows: { useWorkflowPublicationService: false },
				memoryGuard: { enabled: false },
			};

			await start.init();

			expect(authRolesService.init).toHaveBeenCalledTimes(1);
		});
	});

	describe('run - leased trigger wiring', () => {
		beforeEach(() => {
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = {
				...start['globalConfig'],
				executions: { mode: 'queue' },
				database: { type: 'postgresdb' },
				workflows: { useWorkflowPublicationService: true, leasedTriggerNodeTypes: [] },
			};
			// @ts-expect-error - Accessing protected property for testing
			start.flags = {};
			// @ts-expect-error - Accessing protected method for testing
			start.initSystemTasks = vi.fn().mockResolvedValue(undefined);
			// @ts-expect-error - Accessing private method for testing
			start.getEditorUrl = vi.fn().mockReturnValue('http://localhost:5678');
			// @ts-expect-error - Accessing protected method for testing
			start.log = vi.fn();
		});

		it('should set the lease registrar before the server starts and register the lease kind after crash-loop recovery', async () => {
			const isActive = vi.fn().mockReturnValue(true);
			// @ts-expect-error - Accessing protected property for testing
			start.moduleRegistry = { initModules: vi.fn().mockResolvedValue(undefined), isActive };

			await start.run();

			expect(isActive).toHaveBeenCalledWith('durable-leases');
			expect(leasedTriggerWiring.useLeaseRegistrar).toHaveBeenCalledTimes(1);
			// @ts-expect-error - Accessing protected property for testing
			const serverStart = vi.mocked(start.server.start);
			expect(leasedTriggerWiring.useLeaseRegistrar.mock.invocationCallOrder[0]).toBeLessThan(
				serverStart.mock.invocationCallOrder[0],
			);
			expect(leasedTriggerWiring.registerLeaseKind).toHaveBeenCalledTimes(1);
			expect(leasedTriggerWiring.registerLeaseKind.mock.invocationCallOrder[0]).toBeGreaterThan(
				crashLoopRecovery.recover.mock.invocationCallOrder[0],
			);
		});

		it('should not wire the leased triggers when the durable-leases module is inactive', async () => {
			const isActive = vi.fn().mockReturnValue(false);
			// @ts-expect-error - Accessing protected property for testing
			start.moduleRegistry = { initModules: vi.fn().mockResolvedValue(undefined), isActive };

			await start.run();

			expect(isActive).toHaveBeenCalledWith('durable-leases');
			expect(leasedTriggerWiring.useLeaseRegistrar).not.toHaveBeenCalled();
			expect(leasedTriggerWiring.registerLeaseKind).not.toHaveBeenCalled();
			expect(outboxConsumer.init).toHaveBeenCalledTimes(1);
		});

		it.each([
			{
				listed: 'a leased type',
				leasedTriggerNodeTypes: [{ nodeType: 'custom.trigger', minVersion: 1 }],
				warnings: 1,
			},
			{ listed: 'no leased type', leasedTriggerNodeTypes: [], warnings: 0 },
		])(
			'should log $warnings inactive module warning with $listed listed',
			async ({ leasedTriggerNodeTypes, warnings }) => {
				// @ts-expect-error - Accessing protected property for testing
				start.globalConfig.workflows.leasedTriggerNodeTypes = leasedTriggerNodeTypes;
				// @ts-expect-error - Accessing protected property for testing
				start.moduleRegistry = {
					initModules: vi.fn().mockResolvedValue(undefined),
					isActive: vi.fn().mockReturnValue(false),
				};
				// @ts-expect-error - Accessing protected property for testing
				const warn = vi.spyOn(start.logger, 'warn');

				await start.run();

				const moduleWarnings = warn.mock.calls.filter(([message]) =>
					String(message).startsWith('N8N_WORKFLOW_LEASED_TRIGGER_NODE_TYPES is set'),
				);
				expect(moduleWarnings).toHaveLength(warnings);
			},
		);
	});

	describe.each(['task-runners', 'sandbox'] as const)('init - %s code execution', (backend) => {
		beforeEach(() => {
			setupInstanceSettings('main', false, false);
			start['globalConfig'].codeExecution.backend = backend;
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it.each([undefined, 'false', 'true'])(
			'should skip code execution on queue mains when the legacy offload flag is %s',
			async (offloadFlag) => {
				start['globalConfig'].executions.mode = 'queue';
				vi.stubEnv('OFFLOAD_MANUAL_EXECUTIONS_TO_WORKERS', offloadFlag);

				await start.init();

				expect(taskRunnerModule.start).not.toHaveBeenCalled();
				expect(codeSandboxModule.start).not.toHaveBeenCalled();
			},
		);

		it('should start only the selected code backend in regular mode', async () => {
			await start.init();

			expect(taskRunnerModule.start).toHaveBeenCalledTimes(backend === 'task-runners' ? 1 : 0);
			expect(codeSandboxModule.start).toHaveBeenCalledTimes(backend === 'sandbox' ? 1 : 0);
		});
	});

	describe('init - instance settings loader initialization', () => {
		it('should initialize instance settings loader when instanceType is main', async () => {
			setupInstanceSettings('main', false, false);

			await start.init();

			// @ts-expect-error - Accessing private method for testing
			expect(start.initInstanceSettingsLoader).toHaveBeenCalledTimes(1);
			expect(aiPreferenceSettingsService.init).toHaveBeenCalledTimes(1);
		});

		it('should NOT initialize instance settings loader when instanceType is not main', async () => {
			setupInstanceSettings('worker', false, false);

			await start.init();

			// @ts-expect-error - Accessing private method for testing
			expect(start.initInstanceSettingsLoader).not.toHaveBeenCalled();
			expect(aiPreferenceSettingsService.init).not.toHaveBeenCalled();
		});
	});

	describe('init - multi-main follower license retry', () => {
		const multiMainConfig = {
			executions: { mode: 'queue' as const },
			multiMainSetup: { enabled: true },
			license: { autoRenewalEnabled: true },
			endpoints: { disableUi: true, metrics: { enable: false }, health: '/health' },
			database: { type: 'sqlite' },
			security: { disablePrototypeHardening: false },
			sentry: {
				backendDsn: '',
				environment: 'test',
				deploymentName: 'test',
				profilingEnabled: false,
				tracesSampleRate: 0,
				eventLoopBlockThreshold: 0,
			},
			cache: { backend: 'memory' },
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			outboundProxy: { mode: 'all' },
			expressionEngine: { engine: 'legacy' as const, poolSize: 1, maxCodeCacheSize: 1024 },
			workflows: { useWorkflowPublicationService: false },
			memoryGuard: { enabled: false },
		};

		const setupMultiMainInstance = (isLeader: boolean) => {
			// @ts-expect-error - Read-only property, but needed for testing
			instanceSettings.instanceType = 'main';
			Reflect.deleteProperty(instanceSettings, 'isMultiMain');
			instanceSettings.setMultiMainEnabled(false);
			instanceSettings.setMultiMainLicensed(false);
			Object.defineProperty(instanceSettings, 'isLeader', {
				get: vi.fn(() => isLeader),
				configurable: true,
			});
		};

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
			// Restore original mock so other tests aren't affected
			license.isMultiMainLicensed = (() => true) as unknown as typeof license.isMultiMainLicensed;
			license.isCertOnlyExpired.mockReset();
			license.getLastRenewalErrorKind.mockReset();
			license.hasFeatureInCert.mockReset();
			license.getExpiryDate.mockReset();
			license.getInvalidReasons.mockReset();
		});

		it('should retry and succeed when follower finds license cert on retry', async () => {
			setupInstanceSettings('main', true, false);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = multiMainConfig;

			// First call returns false (no cert yet), second call returns true (leader wrote cert)
			license.isMultiMainLicensed = vi
				.fn()
				.mockReturnValueOnce(false)
				.mockReturnValue(true) as unknown as typeof license.isMultiMainLicensed;

			const initPromise = start.init();

			// Advance past the first retry delay (2s)
			await vi.advanceTimersByTimeAsync(2_000);

			await initPromise;

			expect(license.reload).toHaveBeenCalledTimes(1);
		});

		it('should throw FeatureNotLicensedError when follower exhausts all retries', async () => {
			setupInstanceSettings('main', true, false);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = multiMainConfig;

			license.isMultiMainLicensed = vi
				.fn()
				.mockReturnValue(false) as unknown as typeof license.isMultiMainLicensed;

			const initPromise = start.init().catch((error) => {
				expect(error).toBeInstanceOf(FeatureNotLicensedError);
				return 'rejected';
			});

			// Advance past all retry delays: 2s + 4s + 8s + 16s + 32s = 62s
			await vi.advanceTimersByTimeAsync(62_000);

			const result = await initPromise;
			expect(result).toBe('rejected');
			// 5 retries = 5 reload calls
			expect(license.reload).toHaveBeenCalledTimes(5);
		});

		it('should not retry when leader fails the license check', async () => {
			setupInstanceSettings('main', true, true);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = multiMainConfig;

			license.isMultiMainLicensed = vi
				.fn()
				.mockReturnValue(false) as unknown as typeof license.isMultiMainLicensed;

			await expect(start.init()).rejects.toThrow(FeatureNotLicensedError);

			// Followers only retry via reload; leaders should fail immediately
			expect(license.reload).not.toHaveBeenCalled();
		});

		it('should start leader in multi-main and log one error with expiry date when cert is only expired and entitlement is active', async () => {
			setupMultiMainInstance(true);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = multiMainConfig;
			const expiryDate = new Date('2026-12-01T00:00:00.000Z');
			// @ts-expect-error - Accessing protected property for testing
			const errorSpy = vi.spyOn(start.logger, 'error');

			license.isMultiMainLicensed = vi
				.fn()
				.mockReturnValue(false) as unknown as typeof license.isMultiMainLicensed;
			license.isCertOnlyExpired.mockReturnValue(true);
			license.hasFeatureInCert.mockImplementation(
				(feature) => feature === LICENSE_FEATURES.MULTIPLE_MAIN_INSTANCES,
			);
			license.getExpiryDate.mockReturnValue(expiryDate);

			await start.init();

			expect(instanceSettings.isMultiMain).toBe(true);
			expect(multiMainSetup.registerEventHandlers).toHaveBeenCalledTimes(1);
			expect(license.reload).not.toHaveBeenCalled();
			expect(errorSpy).toHaveBeenCalledTimes(1);
			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('2026-12-01T00:00:00.000Z'));
		});

		it('should start follower in multi-main without reloading when cert is only expired and entitlement is active', async () => {
			setupMultiMainInstance(false);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig = multiMainConfig;
			const expiryDate = new Date('2026-12-01T00:00:00.000Z');
			// @ts-expect-error - Accessing protected property for testing
			const errorSpy = vi.spyOn(start.logger, 'error');

			license.isMultiMainLicensed = vi
				.fn()
				.mockReturnValue(false) as unknown as typeof license.isMultiMainLicensed;
			license.isCertOnlyExpired.mockReturnValue(true);
			license.hasFeatureInCert.mockImplementation(
				(feature) => feature === LICENSE_FEATURES.MULTIPLE_MAIN_INSTANCES,
			);
			license.getExpiryDate.mockReturnValue(expiryDate);

			await start.init();

			expect(instanceSettings.isMultiMain).toBe(true);
			expect(license.reload).not.toHaveBeenCalled();
			expect(errorSpy).toHaveBeenCalledTimes(1);
			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('2026-12-01T00:00:00.000Z'));
		});

		it.each<{
			scenario: string;
			onlyExpired: boolean;
			hasMultiMain: boolean;
			refused?: boolean;
			invalidReasons: InvalidCertReason[];
		}>([
			{
				scenario: 'expired cert after a renewal refusal',
				onlyExpired: true,
				hasMultiMain: true,
				refused: true,
				invalidReasons: ['expired'],
			},
			{
				scenario: 'expired cert with wrong fingerprint',
				onlyExpired: false,
				hasMultiMain: true,
				invalidReasons: ['expired', 'fingerprint'],
			},
			{
				scenario: 'ended contract on expired cert',
				onlyExpired: true,
				hasMultiMain: false,
				invalidReasons: ['expired'],
			},
			{
				scenario: 'no cert',
				onlyExpired: false,
				hasMultiMain: false,
				invalidReasons: ['missing'],
			},
			{
				scenario: 'valid cert without multi-main',
				onlyExpired: false,
				hasMultiMain: false,
				invalidReasons: [],
			},
		])(
			'should throw FeatureNotLicensedError with invalidReasons for $scenario',
			async ({ onlyExpired, hasMultiMain, refused, invalidReasons }) => {
				setupMultiMainInstance(true);
				// @ts-expect-error - Accessing protected property for testing
				start.globalConfig = multiMainConfig;

				license.isMultiMainLicensed = vi
					.fn()
					.mockReturnValue(false) as unknown as typeof license.isMultiMainLicensed;
				license.isCertOnlyExpired.mockReturnValue(onlyExpired);
				license.getLastRenewalErrorKind.mockReturnValue(refused ? 'refused' : null);
				license.hasFeatureInCert.mockReturnValue(hasMultiMain);
				license.getInvalidReasons.mockReturnValue(invalidReasons);

				const error = await start.init().catch((err: unknown) => err);

				expect(error).toBeInstanceOf(FeatureNotLicensedError);
				expect((error as FeatureNotLicensedError).extra).toMatchObject({
					cert: {
						invalidReasons,
					},
				});
			},
		);
	});

	describe('init - memory guard', () => {
		// The tracker module stays cached after its first import, so check that it is
		// resolved, not that it is imported.
		let containerGet: MockInstance<typeof Container.get>;

		beforeEach(() => {
			setupInstanceSettings('main', false, false);
			Container.set(FakeRunDataTracker, new FakeRunDataTracker());
			containerGet = vi.spyOn(Container, 'get');
		});

		afterEach(() => {
			containerGet.mockRestore();
		});

		it('should start the run data tracker and the guard when the guard is enabled in regular mode', async () => {
			const guard = new FakeMemoryGuardService();
			Container.set(FakeMemoryGuardService, guard);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig.memoryGuard = { enabled: true };

			await start.init();

			expect(containerGet).toHaveBeenCalledWith(FakeRunDataTracker);
			expect(guard.init).toHaveBeenCalled();
			expect(removeMemoryGuardJournal).not.toHaveBeenCalled();
		});

		it('should start the guard metrics before the guard when metrics are enabled', async () => {
			const guard = new FakeMemoryGuardService();
			const metrics = new FakeMemoryGuardMetricsCollector();
			Container.set(FakeMemoryGuardService, guard);
			Container.set(FakeMemoryGuardMetricsCollector, metrics);
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig.memoryGuard = { enabled: true };
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig.endpoints.metrics.enable = true;

			await start.init();

			expect(metrics.init).toHaveBeenCalled();
			expect(metrics.init.mock.invocationCallOrder[0]).toBeLessThan(
				guard.init.mock.invocationCallOrder[0],
			);
		});

		it('should not start the run data tracker when the guard is disabled', async () => {
			await start.init();

			expect(containerGet).not.toHaveBeenCalledWith(FakeRunDataTracker);
			expect(removeMemoryGuardJournal).toHaveBeenCalled();
		});

		it('should not start the run data tracker in queue mode, and should warn', async () => {
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig.memoryGuard = { enabled: true };
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig.executions = { mode: 'queue' };
			// @ts-expect-error - Accessing protected property for testing
			const warn = vi.spyOn(start.logger, 'warn');

			await start.init();

			expect(containerGet).not.toHaveBeenCalledWith(FakeRunDataTracker);
			expect(warn).toHaveBeenCalledWith('Memory guard supports only regular mode, so it stays off');
			expect(removeMemoryGuardJournal).toHaveBeenCalled();
		});
	});

	describe('init - env-proxy global agents', () => {
		afterEach(() => {
			uninstallGlobalProxyAgent();
			vi.unstubAllEnvs();
		});

		it('should install env-proxy global agents before any outbound request', async () => {
			setupInstanceSettings('main', false, false);
			vi.stubEnv('HTTPS_PROXY', 'http://proxy.host.invalid:3128');

			await start.init();

			expect(http.globalAgent.constructor.name).toBe('EnvProxyHttpAgent');
			expect(https.globalAgent.constructor.name).toBe('EnvProxyHttpsAgent');
		});

		it('should install env-proxy global agents in main-only mode, as start runs the main server', async () => {
			setupInstanceSettings('main', false, false);
			vi.stubEnv('HTTPS_PROXY', 'http://proxy.host.invalid:3128');
			// @ts-expect-error - Accessing protected property for testing
			start.globalConfig.outboundProxy = { mode: 'main-only' };

			await start.init();

			expect(http.globalAgent.constructor.name).toBe('EnvProxyHttpAgent');
			expect(https.globalAgent.constructor.name).toBe('EnvProxyHttpsAgent');
		});

		it('should keep plain global agents when no proxy env var is set', async () => {
			setupInstanceSettings('main', false, false);
			for (const envVar of [
				'HTTP_PROXY',
				'http_proxy',
				'HTTPS_PROXY',
				'https_proxy',
				'ALL_PROXY',
				'all_proxy',
			]) {
				vi.stubEnv(envVar, undefined);
			}

			await start.init();

			expect(http.globalAgent.constructor.name).toBe('Agent');
			expect(https.globalAgent.constructor.name).toBe('Agent');
		});
	});

	describe('generateConfigTags', () => {
		const SIX_WEEKS_IN_MS = 6 * 7 * Time.days.toMilliseconds;

		const decodeSentryMetaTag = (html: string): Record<string, unknown> => {
			const match = html.match(/<meta name="n8n:config:sentry" content="([^"]+)">/);
			if (!match) {
				throw new Error('Expected n8n:config:sentry meta tag');
			}
			return JSON.parse(Buffer.from(match[1], 'base64').toString('utf8')) as Record<
				string,
				unknown
			>;
		};

		beforeEach(() => {
			vi.useFakeTimers();
			start['globalConfig'].endpoints.rest = 'rest';
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllEnvs();
		});

		it('reads environment and deploymentName from globalConfig.sentry instead of process.env and includes frontendDsn for active releases', () => {
			vi.setSystemTime(new Date(N8N_RELEASE_DATE.getTime() + SIX_WEEKS_IN_MS - 1_000));
			vi.stubEnv('ENVIRONMENT', 'env-ignored');
			vi.stubEnv('DEPLOYMENT_NAME', 'env-deployment-ignored');
			Object.assign(start['globalConfig'].sentry, {
				frontendDsn: 'https://frontend@sentry.example.com/1',
				environment: 'production',
				deploymentName: 'cloud-acct-1',
			});

			const tags = start.generateConfigTags();

			expect(decodeSentryMetaTag(tags)).toEqual({
				dsn: 'https://frontend@sentry.example.com/1',
				releaseExpiresAt: N8N_RELEASE_DATE.getTime() + SIX_WEEKS_IN_MS,
				environment: 'production',
				serverName: 'cloud-acct-1',
				release: `n8n@${N8N_VERSION}`,
			});
		});

		it('falls back to development environment and omits serverName when globalConfig.sentry values are empty', () => {
			vi.setSystemTime(new Date(N8N_RELEASE_DATE.getTime() + 1_000));
			vi.stubEnv('ENVIRONMENT', 'env-ignored');
			vi.stubEnv('DEPLOYMENT_NAME', 'env-deployment-ignored');
			Object.assign(start['globalConfig'].sentry, {
				frontendDsn: 'https://frontend@sentry.example.com/1',
				environment: '',
				deploymentName: '',
			});

			const tags = start.generateConfigTags();

			expect(decodeSentryMetaTag(tags)).toEqual({
				dsn: 'https://frontend@sentry.example.com/1',
				releaseExpiresAt: N8N_RELEASE_DATE.getTime() + SIX_WEEKS_IN_MS,
				environment: 'development',
				release: `n8n@${N8N_VERSION}`,
			});
		});

		it.each([0, 1_000])(
			'omits frontendDsn when N8N_RELEASE_DATE is at or past the 6-week expiration (+%i ms)',
			(offsetMs) => {
				vi.setSystemTime(new Date(N8N_RELEASE_DATE.getTime() + SIX_WEEKS_IN_MS + offsetMs));
				Object.assign(start['globalConfig'].sentry, {
					frontendDsn: 'https://frontend@sentry.example.com/1',
					environment: 'production',
					deploymentName: 'cloud-acct-1',
				});

				const tags = start.generateConfigTags();
				const sentryConfig = decodeSentryMetaTag(tags);

				expect(sentryConfig).toEqual({
					environment: 'production',
					serverName: 'cloud-acct-1',
					release: `n8n@${N8N_VERSION}`,
				});
				expect(sentryConfig).not.toHaveProperty('dsn');
				expect(sentryConfig).not.toHaveProperty('releaseExpiresAt');
			},
		);
	});
});

test('start needs the expression engine', () => {
	expect(new Start().needsExpressionEngine).toBe(true);
});
