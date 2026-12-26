import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import { mockInstance } from '@n8n/backend-test-utils';
import { AzureBlobConfig, ObjectStoreConfig } from '@n8n/blob-storage';
import { ObjectStoreService } from '@n8n/blob-storage/object-store';
import { EngineConfig, PrometheusMetricsConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { CommandMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { WorkQueuePublisherClient } from '@n8n/engine';
import { BinaryDataConfig, BinaryDataService, ErrorReporter } from 'n8n-core';
import { Expression } from 'n8n-workflow';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';
import promClient from 'prom-client';

import * as CrashJournal from '@/crash-journal';
import { EncryptionBootstrapService } from '@/encryption/encryption-bootstrap.service';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { ActivityEventRelay } from '@/events/relays/activity.event-relay';
import { TelemetryEventRelay } from '@/events/relays/telemetry.event-relay';
import { WorkflowFailureNotificationEventRelay } from '@/events/relays/workflow-failure-notification.event-relay';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { startEngineMetricsServer } from '@/modules/engine-v2/engine-metrics-server';
import { EngineMtls } from '@/modules/engine-v2/engine-mtls';
import { parseEngineRoles } from '@/modules/engine-v2/engine-roles';
import { EngineV2Runtime } from '@/modules/engine-v2/engine-v2.runtime';
import { ExecutionChannelSender } from '@/modules/engine-v2/execution-channel/execution-channel-sender';
import { LifecycleEventChannelSender } from '@/modules/engine-v2/execution-channel/lifecycle-event-sender';
import {
	FINISHED_EXECUTION_LIST_MAX_LENGTH,
	type RedisScriptClient,
} from '@/modules/engine-v2/execution-channel/redis-execution-channel';
import type { RedisChannelPublisher } from '@/modules/engine-v2/execution-channel/redis-execution-channel-publisher';
import { createInstanceRedisWorkQueueFactory } from '@/modules/engine-v2/work-queue/redis-work-queue-factory';
import { NodeTypes } from '@/node-types';
import { OtelService } from '@/modules/otel/otel.service';
import { RedisClientService, PostHogClient } from '@n8n/backend-services';
import { ShutdownService } from '@/shutdown/shutdown.service';
import { TaskRunnerModule } from '@/task-runners/task-runner-module';

import { Engine } from '../engine';

vi.mock('@/crash-journal');
vi.mock('@/modules/engine-v2/work-queue/redis-work-queue-factory', { spy: true });
const metricsServer = vi.hoisted(() => ({
	close: vi.fn((done?: (error?: Error) => void) => done?.()),
	closeAllConnections: vi.fn(),
}));
vi.mock('@/modules/engine-v2/engine-metrics-server', () => ({
	startEngineMetricsServer: vi.fn(async () => metricsServer),
}));

const dbConnection = mockInstance(DbConnection);
const encryptionBootstrap = mockInstance(EncryptionBootstrapService);
const loadNodesAndCredentials = mockInstance(LoadNodesAndCredentials);
loadNodesAndCredentials.init.mockResolvedValue(undefined);
loadNodesAndCredentials.postProcessLoaders.mockResolvedValue(undefined);
const runtime = mockInstance(EngineV2Runtime);
const metricsConfig = mockInstance(PrometheusMetricsConfig);
const taskRunnerModule = mockInstance(TaskRunnerModule);
const binaryDataConfig = mockInstance(BinaryDataConfig, { mode: 'filesystem' });
const binaryDataService = mockInstance(BinaryDataService);
const objectStoreService = mockInstance(ObjectStoreService);
// Mocked so the tests do not depend on the storage env of the machine.
const objectStoreConfig = mockInstance(ObjectStoreConfig, { bucket: { name: '', region: '' } });
const azureBlobConfig = mockInstance(AzureBlobConfig, { containerName: '' });
const publisher = mock<RedisChannelPublisher & WorkQueuePublisherClient & RedisScriptClient>();
// The runtime is mocked, so no work queue consumer starts and opens a connection.
const redisClientService = mockInstance(RedisClientService, {
	toValidPrefix: (prefix: string) => prefix,
	createClient: vi.fn(() => publisher) as unknown as RedisClientService['createClient'],
});

// Services the base `init()` reaches, as in worker.test.ts.
const errorReporter = mockInstance(ErrorReporter);
mockInstance(NodeTypes);
mockInstance(ShutdownService);
mockInstance(MessageEventBus);
mockInstance(PostHogClient);
mockInstance(OtelService);
mockInstance(TelemetryEventRelay);
mockInstance(ActivityEventRelay);
mockInstance(WorkflowFailureNotificationEventRelay);

/** The real boot check, over files this test does not need to write. */
const useTls = (enabled: boolean) => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const mtls = new EngineMtls(Container.get(EngineConfig), mock<OutboundHttp>(), logger);
	vi.spyOn(mtls, 'enabled', 'get').mockReturnValue(enabled);
	Container.set(EngineMtls, mtls);
	return mtls;
};

describe('Engine', () => {
	const originalEnv = process.env;
	let engineConfig: EngineConfig;

	beforeEach(() => {
		vi.clearAllMocks();
		binaryDataConfig.mode = 'filesystem';
		objectStoreConfig.bucket.name = '';
		azureBlobConfig.containerName = '';
		// The package test script sets `DB_TYPE`, which the command refuses. Start
		// from an env with no control plane database and no encryption key.
		process.env = Object.fromEntries(
			Object.entries(originalEnv).filter(
				([key]) =>
					!key.startsWith('DB_') &&
					key !== 'N8N_ENCRYPTION_KEY' &&
					key !== 'N8N_ENCRYPTION_KEY_FILE',
			),
		);
		engineConfig = mockInstance(EngineConfig, {
			authSecret: 'a'.repeat(32),
			controlPlaneBaseUrl: 'http://n8n-main:3001',
			tlsInsecureAllowPlainHttp: true,
			orchestrationConcurrency: 1,
			stepConcurrency: 1,
			roles: '',
		});
		useTls(false);
		Object.assign(metricsConfig, { enable: false, prefix: 'n8n_', includeDefaultMetrics: true });
	});

	afterEach(() => {
		process.env = originalEnv;
	});

	const createEngine = (
		flags: { roles?: string } = {},
		{ diagnosticsEnabled = true }: { diagnosticsEnabled?: boolean } = {},
	) => {
		const engine = new Engine();
		// @ts-expect-error - Overriding readonly property for testing
		engine.flags = flags;
		// @ts-expect-error - Overriding readonly property for testing
		engine.globalConfig = {
			executions: { mode: 'regular' },
			multiMainSetup: { enabled: false },
			endpoints: {
				metrics: { enable: false },
				health: '/health',
				webhook: 'webhook',
				rest: 'rest',
			},
			database: { type: 'sqlite' },
			sentry: { backendDsn: '' },
			cache: { backend: 'memory' },
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			outboundProxy: { mode: 'main-only' },
			expressionEngine: { engine: 'legacy', poolSize: 1, maxCodeCacheSize: 1024 },
			generic: { gracefulShutdownTimeout: 30 },
			diagnostics: { enabled: diagnosticsEnabled },
		};
		return engine;
	};

	describe('init', () => {
		it('refuses to boot with control plane database access', async () => {
			process.env.DB_POSTGRESDB_HOST = 'postgres';

			await expect(createEngine().init()).rejects.toThrow('DB_POSTGRESDB_HOST');
			expect(loadNodesAndCredentials.init).not.toHaveBeenCalled();
		});

		it('refuses to boot with the control plane encryption key', async () => {
			process.env.N8N_ENCRYPTION_KEY = 'secret';

			await expect(createEngine().init()).rejects.toThrow('N8N_ENCRYPTION_KEY');
			expect(loadNodesAndCredentials.init).not.toHaveBeenCalled();
		});

		it('refuses to boot with a control plane encryption key file', async () => {
			process.env.N8N_ENCRYPTION_KEY_FILE = '/tmp/key';

			await expect(createEngine().init()).rejects.toThrow('N8N_ENCRYPTION_KEY_FILE');
			expect(loadNodesAndCredentials.init).not.toHaveBeenCalled();
		});

		it('reports a refusal through the crash path, which the base init has not wired yet', async () => {
			process.env.DB_POSTGRESDB_HOST = 'postgres';
			const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
			vi.useFakeTimers();
			try {
				const engine = createEngine();
				const error = await engine.init().catch((e: unknown) => e);

				const caught = engine.catch(error as Error);
				await vi.runAllTimersAsync();
				await caught;

				expect(errorReporter.error).toHaveBeenCalledWith(expect.any(Error), { level: 'fatal' });
				expect(exit).toHaveBeenCalledWith(1);
			} finally {
				vi.useRealTimers();
				exit.mockRestore();
			}
		});

		it.each([
			{ flag: undefined, role: 'api' },
			{ flag: 'api', role: 'api' },
			{ flag: 'step-worker', role: 'step-worker' },
			{ flag: 'orchestrator,step-worker', role: 'step-worker' },
		])(
			'refuses to boot --roles=$flag without the shared secret, naming the $role role',
			async ({ flag, role }) => {
				engineConfig.authSecret = '';

				await expect(createEngine({ roles: flag }).init()).rejects.toThrow(
					`The ${role} role needs N8N_ENGINE_AUTH_SECRET`,
				);
			},
		);

		it.each([undefined, 'step-worker', 'api,step-worker'])(
			'refuses to boot --roles=%s without the control plane address',
			async (flag) => {
				engineConfig.controlPlaneBaseUrl = '';

				await expect(createEngine({ roles: flag }).init()).rejects.toThrow(
					'The step-worker role needs N8N_ENGINE_CONTROL_PLANE_BASE_URL',
				);
			},
		);

		it.each([
			{ flag: 'orchestrator', withSecret: false },
			{ flag: 'api', withSecret: true },
			{ flag: 'api,orchestrator', withSecret: true },
		])(
			'boots --roles=$flag without the control plane address (shared secret set: $withSecret)',
			async ({ flag, withSecret }) => {
				if (!withSecret) engineConfig.authSecret = '';
				engineConfig.controlPlaneBaseUrl = '';

				await createEngine({ roles: flag }).init();

				expect(runtime.init).toHaveBeenCalled();
			},
		);

		it.each(['api', 'orchestrator', 'step-worker'])(
			'refuses to boot --roles=%s over plain HTTP without the opt-out',
			async (flag) => {
				engineConfig.tlsInsecureAllowPlainHttp = false;

				await expect(createEngine({ roles: flag }).init()).rejects.toThrow(
					'N8N_ENGINE_TLS_INSECURE_ALLOW_PLAIN_HTTP',
				);
			},
		);

		it('refuses an http control plane address when TLS is on', async () => {
			useTls(true);

			await expect(createEngine().init()).rejects.toThrow(
				'N8N_ENGINE_CONTROL_PLANE_BASE_URL must start with https://',
			);
		});

		it('ignores an http control plane address when TLS is on and no role dials it', async () => {
			useTls(true);

			await createEngine({ roles: 'api,orchestrator' }).init();

			expect(runtime.init).toHaveBeenCalled();
		});

		it('never opens, migrates or reads the control plane database', async () => {
			await createEngine().init();

			expect(dbConnection.init).not.toHaveBeenCalled();
			expect(dbConnection.migrate).not.toHaveBeenCalled();
			expect(encryptionBootstrap.run).not.toHaveBeenCalled();
		});

		it('starts no crash journal', async () => {
			await createEngine().init();

			expect(CrashJournal.init).not.toHaveBeenCalled();
		});

		describe('roles', () => {
			let initExpressionEngine: MockInstance<typeof Expression.initExpressionEngine>;

			beforeEach(() => {
				initExpressionEngine = vi.spyOn(Expression, 'initExpressionEngine').mockResolvedValue();
			});

			afterEach(() => {
				initExpressionEngine.mockRestore();
			});

			it('runs the roles that N8N_ENGINE_ROLES names', async () => {
				engineConfig.roles = 'orchestrator';

				await createEngine().init();

				expect(runtime.init).toHaveBeenCalledWith(
					expect.objectContaining({ roles: ['orchestrator'] }),
				);
			});

			it.each([undefined, 'step-worker', 'api,step-worker'])(
				'loads the nodes and starts the expression engine and the code execution backend with --roles=%s',
				async (flag) => {
					await createEngine({ roles: flag }).init();

					expect(loadNodesAndCredentials.init).toHaveBeenCalled();
					expect(loadNodesAndCredentials.postProcessLoaders).toHaveBeenCalled();
					expect(initExpressionEngine).toHaveBeenCalled();
					expect(taskRunnerModule.start).toHaveBeenCalled();
				},
			);

			it.each(['api', 'orchestrator', 'api,orchestrator'])(
				'loads no nodes and starts neither the expression engine nor the code execution backend with --roles=%s',
				async (flag) => {
					await createEngine({ roles: flag }).init();

					expect(loadNodesAndCredentials.init).not.toHaveBeenCalled();
					expect(loadNodesAndCredentials.postProcessLoaders).not.toHaveBeenCalled();
					expect(initExpressionEngine).not.toHaveBeenCalled();
					expect(taskRunnerModule.start).not.toHaveBeenCalled();
				},
			);

			it('refuses to boot with an unknown role in N8N_ENGINE_ROLES before it starts anything', async () => {
				engineConfig.roles = 'worker';

				await expect(createEngine().init()).rejects.toThrow(
					'Unknown engine role in N8N_ENGINE_ROLES: worker',
				);
				expect(loadNodesAndCredentials.init).not.toHaveBeenCalled();
				expect(redisClientService.createClient).not.toHaveBeenCalled();
				expect(taskRunnerModule.start).not.toHaveBeenCalled();
				expect(runtime.init).not.toHaveBeenCalled();
			});

			it('names every engine role and the environment variable in the help text of --roles', () => {
				const flagsSchema = Container.get(CommandMetadata).get('engine')?.flagsSchema;
				const allRoles = parseEngineRoles(undefined);

				expect(flagsSchema?.shape.roles.description).toContain(allRoles.join(', '));
				expect(flagsSchema?.shape.roles.description).toContain('N8N_ENGINE_ROLES');
			});
		});

		it('sends execution responses and lifecycle events over Redis', async () => {
			await createEngine().init();

			expect(redisClientService.createClient).toHaveBeenCalledWith({ type: 'publisher(n8n)' });
			expect(runtime.init).toHaveBeenCalledWith({
				responseSender: expect.any(ExecutionChannelSender),
				lifecycleEventSender: expect.any(LifecycleEventChannelSender),
				workQueueFactory: expect.anything(),
				roles: expect.anything(),
				onExecutionFinished: expect.any(Function),
			});
		});

		it('adds each finished execution to the list of the whole instance, for a main to count', async () => {
			publisher.eval.mockResolvedValue(1);
			await createEngine().init();
			const onExecutionFinished = vi
				.mocked(runtime.init)
				.mock.calls.at(-1)?.[0].onExecutionFinished;
			const finished = { workflowId: 'wf-1', mode: 'manual', status: 'failed' } as const;

			onExecutionFinished?.(finished);

			expect(publisher.eval).toHaveBeenCalledExactlyOnceWith(
				expect.stringContaining('LPUSH'),
				1,
				expect.stringMatching(/:engine-v2-finished-executions$/),
				JSON.stringify(finished),
				FINISHED_EXECUTION_LIST_MAX_LENGTH,
			);
			expect(publisher.publish).not.toHaveBeenCalled();
		});

		it('does not report finished executions when diagnostics are off', async () => {
			await createEngine({}, { diagnosticsEnabled: false }).init();

			expect(vi.mocked(runtime.init).mock.calls.at(-1)?.[0].onExecutionFinished).toBeUndefined();
		});

		it('publishes work queue messages on the execution channel connection', async () => {
			publisher.lpush.mockResolvedValue(1);
			await createEngine().init();
			const workQueueFactory = vi.mocked(runtime.init).mock.calls.at(-1)?.[0].workQueueFactory;

			await workQueueFactory
				?.createPublisher('orchestration')
				.publish({ type: 'step:settled', executionId: 'exec-1', stepId: 'step-1' });

			expect(createInstanceRedisWorkQueueFactory).toHaveBeenCalledExactlyOnceWith(publisher);
			expect(redisClientService.createClient).toHaveBeenCalledTimes(1);
			expect(redisClientService.createClient).toHaveBeenCalledWith({ type: 'publisher(n8n)' });
			expect(publisher.lpush).toHaveBeenCalledWith(
				expect.stringMatching(/:engine-v2-queue:orchestration$/),
				expect.any(String),
			);
		});

		it('publishes lifecycle events over Redis on the channel of their execution', async () => {
			publisher.publish.mockResolvedValue(1);
			await createEngine().init();
			const lifecycleEventSender = vi
				.mocked(runtime.init)
				.mock.calls.at(-1)?.[0].lifecycleEventSender;

			await lifecycleEventSender?.send(
				[
					{
						type: 'execution:completed',
						executionId: 'exec-1',
						workflowId: 'wf-1',
						at: '2026-10-29T10:00:00.000Z',
					},
				],
				new AbortController().signal,
			);

			expect(publisher.publish).toHaveBeenCalledWith(
				expect.stringMatching(/:engine-v2-lifecycle:exec-1$/),
				expect.any(String),
			);
		});

		it('starts the data plane after the base init and finishes loading the nodes', async () => {
			await createEngine().init();

			expect(runtime.init).toHaveBeenCalled();
			expect(vi.mocked(runtime.init).mock.invocationCallOrder[0]).toBeGreaterThan(
				vi.mocked(loadNodesAndCredentials.init).mock.invocationCallOrder[0],
			);
			expect(loadNodesAndCredentials.postProcessLoaders).toHaveBeenCalled();
		});

		describe('binary data store', () => {
			it('initialises the store without reading the signing secret from the control plane', async () => {
				await createEngine().init();

				expect(binaryDataService.init).toHaveBeenCalledTimes(1);
				expect(binaryDataConfig.initialize).not.toHaveBeenCalled();
			});

			it('refuses database mode at start, before the data plane runs', async () => {
				binaryDataConfig.mode = 'database';

				await expect(createEngine().init()).rejects.toThrow('N8N_DEFAULT_BINARY_DATA_MODE');
				expect(binaryDataService.init).not.toHaveBeenCalled();
				expect(runtime.init).not.toHaveBeenCalled();
			});

			it('refuses s3 mode without a bucket name', async () => {
				binaryDataConfig.mode = 's3';

				await expect(createEngine().init()).rejects.toThrow('N8N_EXTERNAL_STORAGE_S3_BUCKET_NAME');
				expect(binaryDataService.init).not.toHaveBeenCalled();
				expect(runtime.init).not.toHaveBeenCalled();
			});

			it('refuses azure mode without a container name', async () => {
				binaryDataConfig.mode = 'azure';

				await expect(createEngine().init()).rejects.toThrow(
					'N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME',
				);
				expect(binaryDataService.init).not.toHaveBeenCalled();
				expect(runtime.init).not.toHaveBeenCalled();
			});

			it('initialises the store before the data plane starts', async () => {
				await createEngine().init();

				expect(vi.mocked(runtime.init).mock.invocationCallOrder[0]).toBeGreaterThan(
					vi.mocked(binaryDataService.init).mock.invocationCallOrder[0],
				);
			});

			it('starts without an S3 bucket in filesystem mode', async () => {
				await createEngine().init();

				expect(objectStoreService.init).not.toHaveBeenCalled();
				expect(binaryDataService.setManager).not.toHaveBeenCalled();
			});
		});
	});

	describe('metrics', () => {
		// The command registers the Node.js default metrics on the global registry.
		afterEach(() => {
			promClient.register.clear();
		});

		const registryGivenToRuntime = () =>
			vi.mocked(runtime.init).mock.calls.at(-1)?.[0].metricsRegistry;

		it('starts no metrics server and gives the engine no registry when N8N_METRICS is off', async () => {
			await createEngine().init();

			expect(startEngineMetricsServer).not.toHaveBeenCalled();
			expect(registryGivenToRuntime()).toBeUndefined();
		});

		it('serves the global registry, which it also gives the engine, on N8N_ENGINE_HOST and N8N_ENGINE_METRICS_PORT', async () => {
			metricsConfig.enable = true;
			Object.assign(engineConfig, { host: '::', metricsPort: 9999 });

			await createEngine().init();

			const registry = registryGivenToRuntime();
			expect(registry).toBe(promClient.register);
			expect(startEngineMetricsServer).toHaveBeenCalledExactlyOnceWith(registry, {
				host: '::',
				port: 9999,
				logger: expect.anything(),
			});
		});

		it('refuses to boot, naming N8N_ENGINE_METRICS_PORT, when the metrics port is taken', async () => {
			metricsConfig.enable = true;
			const listenError = new Error('listen EADDRINUSE: address already in use');
			vi.mocked(startEngineMetricsServer).mockRejectedValueOnce(listenError);

			await expect(createEngine().init()).rejects.toMatchObject({
				message: expect.stringContaining('N8N_ENGINE_METRICS_PORT'),
				cause: listenError,
			});
			expect(runtime.init).not.toHaveBeenCalled();
		});

		it('registers the Node.js default metrics under N8N_METRICS_PREFIX', async () => {
			Object.assign(metricsConfig, { enable: true, prefix: 'custom_' });

			await createEngine().init();

			expect(
				registryGivenToRuntime()?.getSingleMetric('custom_nodejs_eventloop_lag_seconds'),
			).toBeDefined();
		});

		it('leaves the Node.js default metrics out when N8N_METRICS_INCLUDE_DEFAULT_METRICS is off', async () => {
			Object.assign(metricsConfig, { enable: true, includeDefaultMetrics: false });

			await createEngine().init();

			expect(
				promClient.register.getSingleMetric('n8n_nodejs_eventloop_lag_seconds'),
			).toBeUndefined();
		});

		it('closes the metrics server when the data plane stops', async () => {
			metricsConfig.enable = true;
			const engine = createEngine();
			await engine.init();
			const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
			try {
				// @ts-expect-error - Accessing protected method for testing
				await engine.stopProcess();

				expect(metricsServer.close).toHaveBeenCalledTimes(1);
				expect(metricsServer.closeAllConnections).toHaveBeenCalledTimes(1);
				expect(exit).toHaveBeenCalledExactlyOnceWith();
			} finally {
				exit.mockRestore();
			}
		});
	});

	describe('stopProcess', () => {
		it('shuts the data plane down before exiting, without touching the crash journal', async () => {
			const engine = createEngine();
			await engine.init();
			const dispose = vi.spyOn(Expression, 'disposeExpressionEngine');
			const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
			try {
				// @ts-expect-error - Accessing protected method for testing
				await engine.stopProcess();

				expect(runtime.shutdown).toHaveBeenCalled();
				expect(publisher.disconnect).toHaveBeenCalledTimes(1);
				expect(vi.mocked(runtime.shutdown).mock.invocationCallOrder[0]).toBeLessThan(
					publisher.disconnect.mock.invocationCallOrder[0],
				);
				expect(exit).toHaveBeenCalledExactlyOnceWith();
				expect(vi.mocked(runtime.shutdown).mock.invocationCallOrder[0]).toBeLessThan(
					exit.mock.invocationCallOrder[0],
				);
				expect(CrashJournal.cleanup).not.toHaveBeenCalled();
				expect(dbConnection.close).not.toHaveBeenCalled();
				// In-flight steps still evaluate expressions until the engine has stopped.
				expect(vi.mocked(runtime.shutdown).mock.invocationCallOrder[0]).toBeLessThan(
					dispose.mock.invocationCallOrder[0],
				);
			} finally {
				dispose.mockRestore();
				exit.mockRestore();
			}
		});

		it('disconnects the work queue consumer connections after the engine stopped and before the publisher', async () => {
			const engine = createEngine();
			await engine.init();
			const consumerConnection = { brpop: vi.fn(), disconnect: vi.fn() };
			vi.mocked(redisClientService.createClient).mockReturnValueOnce(consumerConnection as never);
			vi.mocked(runtime.init)
				.mock.calls.at(-1)?.[0]
				.workQueueFactory.createConsumer('step', {
					concurrency: 1,
					parse: (value) => value,
					logger: mock<Logger>(),
				});
			const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
			try {
				// @ts-expect-error - Accessing protected method for testing
				await engine.stopProcess();

				expect(consumerConnection.disconnect).toHaveBeenCalledOnce();
				const [engineStopped] = vi.mocked(runtime.shutdown).mock.invocationCallOrder;
				const [consumerClosed] = consumerConnection.disconnect.mock.invocationCallOrder;
				const [publisherClosed] = publisher.disconnect.mock.invocationCallOrder;
				expect(engineStopped).toBeLessThan(consumerClosed);
				expect(consumerClosed).toBeLessThan(publisherClosed);
			} finally {
				exit.mockRestore();
			}
		});

		it('waits for pending finished execution reports before the Redis connection closes', async () => {
			let completePush!: () => void;
			publisher.eval.mockReturnValue(new Promise((resolve) => (completePush = () => resolve(1))));
			const engine = createEngine();
			await engine.init();
			vi.mocked(runtime.init)
				.mock.calls.at(-1)?.[0]
				.onExecutionFinished?.({ workflowId: 'wf-1', mode: 'manual', status: 'completed' });
			const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
			try {
				// @ts-expect-error - Accessing protected method for testing
				const stopping = engine.stopProcess();
				// Lets every release step that does not wait for the push run.
				await new Promise((resolve) => setImmediate(resolve));
				expect(runtime.shutdown).toHaveBeenCalled();
				expect(publisher.disconnect).not.toHaveBeenCalled();

				completePush();
				await stopping;

				expect(publisher.disconnect).toHaveBeenCalledTimes(1);
			} finally {
				exit.mockRestore();
			}
		});

		it('closes the Redis publisher and reports every error when the data plane fails to shut down', async () => {
			const engine = createEngine();
			await engine.init();
			const shutdownError = new Error('shutdown failed');
			runtime.shutdown.mockRejectedValueOnce(shutdownError);
			const disconnectError = new Error('disconnect failed');
			publisher.disconnect.mockImplementationOnce(() => {
				throw disconnectError;
			});
			// @ts-expect-error - Accessing protected method for testing
			const exitWithCrash = vi.spyOn(engine, 'exitWithCrash').mockResolvedValue(undefined);
			const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
			try {
				// @ts-expect-error - Accessing protected method for testing
				await engine.stopProcess();

				expect(publisher.disconnect).toHaveBeenCalledTimes(1);
				expect(exitWithCrash).toHaveBeenCalledWith(
					'There was an error shutting down the engine.',
					expect.objectContaining({ errors: [shutdownError, disconnectError] }),
				);
			} finally {
				exit.mockRestore();
			}
		});

		it('reports a single release error through the crash path', async () => {
			const engine = createEngine();
			await engine.init();
			const shutdownError = new Error('shutdown failed');
			runtime.shutdown.mockRejectedValueOnce(shutdownError);
			// @ts-expect-error - Accessing protected method for testing
			const exitWithCrash = vi.spyOn(engine, 'exitWithCrash').mockResolvedValue(undefined);
			const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
			try {
				// @ts-expect-error - Accessing protected method for testing
				await engine.stopProcess();

				expect(exitWithCrash).toHaveBeenCalledWith(
					'There was an error shutting down the engine.',
					expect.objectContaining({ errors: [shutdownError] }),
				);
			} finally {
				exit.mockRestore();
			}
		});
	});
});
