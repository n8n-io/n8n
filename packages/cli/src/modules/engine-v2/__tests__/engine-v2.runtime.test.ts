import type { Logger } from '@n8n/backend-common';
import { CodeSandboxModule } from '@n8n/backend-module-code-sandbox';
import type { HttpRequestClient } from '@n8n/backend-network';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type {
	CodeExecutionConfig,
	EngineConfig,
	ExecutionsConfig,
	PrometheusMetricsConfig,
} from '@n8n/config';
import { readPoolStats } from '@n8n/db';
import { UserError } from '@n8n/errors';
import {
	mintApprovalCallback,
	mintResumeToken,
	mintStepBoundResumeToken,
	SharedSecretIdentityVerifier,
	type ExecutionResponseSender,
	type WorkQueueFactory,
} from '@n8n/engine';
import type { V1StepExecutorDeps } from '@n8n/node-engine-compatibility';
import type { BinaryDataService } from 'n8n-core';
import type { DataTableProxyProvider } from 'n8n-workflow';
import { Registry } from 'prom-client';
import { mock } from 'vitest-mock-extended';

import type { CredentialTypes } from '@/credential-types';
import type { CredentialsHelper } from '@/credentials-helper';
import { EngineV2ExecutionStoppedListeners } from '@/services/engine-v2-execution-stopped-listeners.service';
import type { NodeTypesProxy } from '@n8n/backend-services';

import type { EngineAdditionalDataBuilder } from '../engine-additional-data';
import { EngineCodeSandboxGroupCloser } from '../engine-code-sandbox-group-closer';
import type { EngineControlPlaneTransport } from '../control-plane/engine-control-plane-transport';
import type { EngineCredentialsClient } from '../credentials/engine-credentials-client';
import type { EngineWorkflowResolveClient } from '../workflow-resolve/engine-workflow-resolve-client';
import type { EngineMtls } from '../engine-mtls';
import { EngineV2Runtime } from '../engine-v2.runtime';
import { RemoteCredentialsHelper } from '../credentials/remote-credentials-helper';
import { RemoteDataTableProxyProvider } from '../data-tables/remote-data-table-proxy-provider';

// Hoisted so the `vi.mock` factories below, which vitest lifts above the imports,
// can close over them.
const mocks = vi.hoisted(() => {
	const dataSource = {
		isInitialized: false,
		initialize: vi.fn(async () => {
			dataSource.isInitialized = true;
		}),
		destroy: vi.fn(async () => {
			dataSource.isInitialized = false;
		}),
	};

	/** Set to make `listen()` fail instead of coming up. */
	const listen: { error?: Error } = {};

	const server = {
		get listening() {
			return !listen.error;
		},
		/** The last listener per event, so a test can fire an event after `init()`. */
		listeners: {} as Record<string, (error?: Error) => void>,
		close: vi.fn((done?: (error?: Error) => void) => done?.()),
		once: vi.fn((event: string, listener: (error?: Error) => void) => {
			server.listeners[event] = listener;
			if (event === 'listening' && !listen.error) listener();
			if (event === 'error' && listen.error) listener(listen.error);
			return server;
		}),
	};

	const httpServer = { listen: vi.fn((_port: number, _host: string) => server) };

	const engine = {
		app: {},
		start: vi.fn(),
		stop: vi.fn(async () => {}),
	};

	const v1StepExecutor = { execute: vi.fn() };
	const stepDataLoader = vi.fn();

	type AdditionalData = {
		executionId?: string;
		credentialsHelper?: unknown;
		'data-table'?: { dataTableProxyProvider: DataTableProxyProvider };
	};

	type V1StepExecutorDeps = {
		additionalDataFactory: (context: {
			executionId: string;
			workflowId: string;
			mode: string;
			userId?: string;
			projectId?: string;
		}) => Promise<AdditionalData>;
		resolveSubWorkflow: (request: unknown) => Promise<unknown>;
	};

	return {
		dataSource,
		listen,
		server,
		httpServer,
		engine,
		v1StepExecutor,
		stepDataLoader,
		createDataSource: vi.fn((_url: string, _options?: unknown) => dataSource),
		runMigrations: vi.fn(async (_dataSource: unknown) => {}),
		createServer: vi.fn((_app: unknown) => httpServer),
		createEngineRuntime: vi.fn((_options: unknown) => engine),
		createEngineStepDataLoader: vi.fn((_executionStore: unknown, _stepStore: unknown) => {
			return stepDataLoader;
		}),
		V1StepExecutor: vi.fn(function (_deps: V1StepExecutorDeps) {
			return v1StepExecutor;
		}),
	};
});

// Partial: the sub-workflow client's contract reads the engine's schemas at import.
vi.mock('@n8n/engine', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/engine')>()),
	AllowAllAdmittance: vi.fn(),
	SharedSecretIdentityVerifier: vi.fn(),
	createDataSource: mocks.createDataSource,
	runMigrations: mocks.runMigrations,
	createEngineRuntime: mocks.createEngineRuntime,
	mintResumeToken: vi.fn((_secret: string, executionId: string) => `token-for-${executionId}`),
	mintStepBoundResumeToken: vi.fn(() => 'step-bound-token'),
	mintApprovalCallback: vi.fn(() => 'approval-callback'),
}));

vi.mock('@n8n/node-engine-compatibility', () => ({
	createEngineStepDataLoader: mocks.createEngineStepDataLoader,
	V1StepExecutor: mocks.V1StepExecutor,
}));
vi.mock('@n8n/db', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/db')>()),
	readPoolStats: vi.fn(() => ({ active: 1, idle: 2, waiting: 3 })),
}));

describe('EngineV2Runtime', () => {
	const engineConfig = (databaseUrl: string, overrides: Partial<EngineConfig> = {}) =>
		mock<EngineConfig>({
			databaseUrl,
			host: '0.0.0.0',
			port: 3000,
			resumeSecret: '',
			databasePoolSize: 10,
			databaseConnectionTimeoutMs: 20_000,
			...overrides,
		});

	const nodeTypes = mock<NodeTypesProxy>();

	let credentialsClient: EngineCredentialsClient;
	let transport: EngineControlPlaneTransport;
	let dataTablesHttp: HttpRequestClient;
	let workflowResolveClient: EngineWorkflowResolveClient;
	const credentialsHelper = mock<CredentialsHelper>();
	const credentialTypes = mock<CredentialTypes>();
	const additionalDataBuilder = mock<EngineAdditionalDataBuilder>();
	const binaryDataService = mock<BinaryDataService>();
	let executionStoppedListeners: EngineV2ExecutionStoppedListeners;
	let codeSandboxGroupCloser: EngineCodeSandboxGroupCloser;

	// `@n8n/engine` is mocked below, so the senders and queues are stand-ins too.
	const initOptions = () => ({
		responseSender: mock<ExecutionResponseSender>(),
		lifecycleEventSender: { send: vi.fn().mockResolvedValue(undefined) },
		workQueueFactory: mock<WorkQueueFactory>(),
	});

	const newRuntime = (
		databaseUrl = 'postgres://engine',
		config: Partial<EngineConfig> = {},
		executions: Partial<ExecutionsConfig> = {},
		logger: Logger = mockLogger(),
		metrics: Partial<PrometheusMetricsConfig> = {},
	) =>
		new EngineV2Runtime(
			engineConfig(databaseUrl, config),
			mock<ExecutionsConfig>({
				pruneData: true,
				pruneDataMaxAge: 336,
				pruneDataMaxCount: 10_000,
				...executions,
			}),
			{ enabled: false, createServer: mocks.createServer } as unknown as EngineMtls,
			nodeTypes,
			logger,
			credentialsClient,
			transport,
			workflowResolveClient,
			credentialsHelper,
			credentialTypes,
			additionalDataBuilder,
			binaryDataService,
			mock<PrometheusMetricsConfig>({ prefix: 'n8n_', includeDbPoolMetrics: true, ...metrics }),
			executionStoppedListeners,
			codeSandboxGroupCloser,
		);

	const stepContext = {
		executionId: 'exec-1',
		workflowId: 'wf-1',
		mode: 'manual',
		userId: 'user-1',
		projectId: 'project-1',
	};

	/** The `additionalDataFactory` the runtime handed to the v1 step executor. */
	const additionalDataFactory = () => {
		externalDependencies({ executionStore: {}, stepStore: {} });
		return mocks.V1StepExecutor.mock.calls[0][0].additionalDataFactory;
	};

	/** The `externalDependencies` callback the runtime handed to the engine. */
	const externalDependencies = (stores: { executionStore: unknown; stepStore: unknown }) => {
		const options = mocks.createEngineRuntime.mock.calls[0][0] as {
			externalDependencies: (stores: unknown) => Record<string, unknown>;
		};
		return options.externalDependencies(stores);
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.dataSource.isInitialized = false;
		mocks.listen.error = undefined;
		credentialsClient = mock<EngineCredentialsClient>();
		dataTablesHttp = mock<HttpRequestClient>();
		transport = mock<EngineControlPlaneTransport>({ forScope: vi.fn(() => dataTablesHttp) });
		workflowResolveClient = mock<EngineWorkflowResolveClient>();
		executionStoppedListeners = new EngineV2ExecutionStoppedListeners(mockLogger());
		codeSandboxGroupCloser = mock<EngineCodeSandboxGroupCloser>();
		additionalDataBuilder.build.mockImplementation(
			(_context, helper, dataTableProxyProvider) =>
				({
					credentialsHelper: helper,
					'data-table': { dataTableProxyProvider },
				}) as unknown as ReturnType<EngineAdditionalDataBuilder['build']>,
		);
	});

	describe('init', () => {
		it('refuses to start without a data plane database', async () => {
			await expect(newRuntime('').init(initOptions())).rejects.toThrow('N8N_ENGINE_DATABASE_URL');

			expect(mocks.createDataSource).not.toHaveBeenCalled();
		});

		it('opens the data plane connection and migrates it before building the engine', async () => {
			await newRuntime().init(initOptions());

			expect(mocks.createDataSource).toHaveBeenCalledWith('postgres://engine', expect.anything());
			expect(mocks.dataSource.initialize).toHaveBeenCalled();
			expect(mocks.runMigrations).toHaveBeenCalledWith(mocks.dataSource);
			expect(mocks.createEngineRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ dataSource: mocks.dataSource }),
			);
		});

		it('logs before it migrates, because the migration waits while another engine process holds the lock', async () => {
			const scopedLogger = mock<Logger>();
			const logger = mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) });

			await newRuntime('postgres://engine', {}, {}, logger).init(initOptions());

			const logged = scopedLogger.info.mock.calls.findIndex(([message]) =>
				message.includes('migration lock'),
			);
			expect(logged).not.toBe(-1);
			expect(scopedLogger.info.mock.invocationCallOrder[logged]).toBeLessThan(
				mocks.runMigrations.mock.invocationCallOrder[0],
			);
		});

		it('sizes the database pool from the engine config', async () => {
			await newRuntime('postgres://engine', {
				databasePoolSize: 25,
				databaseConnectionTimeoutMs: 5000,
			}).init(initOptions());

			expect(mocks.createDataSource).toHaveBeenCalledWith('postgres://engine', {
				poolSize: 25,
				connectTimeoutMS: 5000,
			});
		});

		it('passes the work queue factory it is given and the concurrency of the engine config to the engine', async () => {
			const options = initOptions();

			await newRuntime('postgres://engine', {
				orchestrationConcurrency: 2,
				stepConcurrency: 3,
			}).init(options);

			expect(mocks.createEngineRuntime).toHaveBeenCalledWith(
				expect.objectContaining({
					workQueueFactory: options.workQueueFactory,
					concurrency: { orchestration: 2, step: 3 },
				}),
			);
		});

		it('passes the roles it is given to the engine', async () => {
			await newRuntime().init({ ...initOptions(), roles: ['orchestrator'] });

			expect(mocks.createEngineRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ roles: ['orchestrator'] }),
			);
		});

		it('leaves the roles to the engine default when it is given none', async () => {
			await newRuntime().init(initOptions());

			const [options] = mocks.createEngineRuntime.mock.calls[0] as [{ roles?: unknown }];
			expect(options.roles).toBeUndefined();
		});

		it.each([
			{ roles: undefined, verifies: true },
			{ roles: ['api'] as const, verifies: true },
			{ roles: ['api', 'step-worker'] as const, verifies: true },
			{ roles: ['orchestrator'] as const, verifies: false },
			{ roles: ['orchestrator', 'step-worker'] as const, verifies: false },
		])(
			'with roles $roles, gives the engine an identity verifier: $verifies',
			async ({ roles, verifies }) => {
				await newRuntime().init({ ...initOptions(), roles });

				const [options] = mocks.createEngineRuntime.mock.calls[0] as [
					{ identityVerifier?: unknown },
				];
				expect(options.identityVerifier !== undefined).toBe(verifies);
				expect(SharedSecretIdentityVerifier).toHaveBeenCalledTimes(verifies ? 1 : 0);
			},
		);

		it('maps EXECUTIONS_DATA_MAX_AGE and EXECUTIONS_DATA_PRUNE_MAX_COUNT to the retention policy', async () => {
			await newRuntime(
				'postgres://engine',
				{},
				{ pruneDataMaxAge: 24, pruneDataMaxCount: 500 },
			).init(initOptions());

			expect(mocks.createEngineRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ retention: { maxAgeMs: 86_400_000, maxCount: 500 } }),
			);
		});

		it('maps EXECUTIONS_DATA_PRUNE=false to no retention policy', async () => {
			await newRuntime('postgres://engine', {}, { pruneData: false }).init(initOptions());

			const options = mocks.createEngineRuntime.mock.calls[0][0] as { retention?: unknown };
			expect(options.retention).toBeUndefined();
		});

		it('starts the engine', async () => {
			await newRuntime().init(initOptions());

			expect(mocks.engine.start).toHaveBeenCalled();
		});

		it('injects a lifecycle event callback that publishes to the execution channel', async () => {
			const channel = initOptions();
			await newRuntime().init(channel);

			const events = [
				{
					type: 'execution:completed' as const,
					executionId: 'exec-1',
					workflowId: 'wf-1',
					at: '2026-08-24T10:00:00.000Z',
				},
			];
			const lifecycleEventCallback = externalDependencies({ executionStore: {}, stepStore: {} })
				.lifecycleEventCallback as (events: unknown[], signal: AbortSignal) => Promise<void>;
			const signal = new AbortController().signal;

			await lifecycleEventCallback(events, signal);

			expect(channel.lifecycleEventSender.send).toHaveBeenCalledExactlyOnceWith(events, signal);
		});

		it('injects no lifecycle event callback without a lifecycle event sender', async () => {
			await newRuntime().init({
				responseSender: mock<ExecutionResponseSender>(),
				workQueueFactory: mock<WorkQueueFactory>(),
			});

			expect(
				externalDependencies({ executionStore: {}, stepStore: {} }).lifecycleEventCallback,
			).toBeUndefined();
		});

		it('injects an execution stopped callback that passes the event to the listeners', async () => {
			const listener = vi.fn();
			executionStoppedListeners.add(listener);
			await newRuntime().init(initOptions());

			const event = {
				type: 'execution:waiting' as const,
				executionId: 'exec-1',
				workflowId: 'wf-1',
				at: '2026-08-24T10:00:00.000Z',
				awaitsRequest: false,
			};
			const executionStoppedCallback = externalDependencies({ executionStore: {}, stepStore: {} })
				.executionStoppedCallback as (event: unknown) => Promise<void>;

			await executionStoppedCallback(event);

			expect(listener).toHaveBeenCalledExactlyOnceWith(event);
		});

		it('starts the close of the code sandbox groups before it starts the engine', async () => {
			await newRuntime().init(initOptions());

			expect(vi.mocked(codeSandboxGroupCloser.start).mock.invocationCallOrder[0]).toBeLessThan(
				mocks.engine.start.mock.invocationCallOrder[0],
			);
		});

		it('opens no data plane connection when the close of the code sandbox groups refuses to start', async () => {
			const refusal = new UserError('Invalid code sandbox configuration.');
			vi.mocked(codeSandboxGroupCloser.start).mockRejectedValueOnce(refusal);

			await expect(newRuntime().init(initOptions())).rejects.toThrow(refusal);

			expect(mocks.createDataSource).not.toHaveBeenCalled();
		});

		it.each([
			{ name: 'only the api role', roles: ['api'] as const },
			{ name: 'only the orchestrator role', roles: ['orchestrator'] as const },
			{ name: 'every role, as in the in-process mode', roles: undefined },
		])(
			'closes the code sandbox group of an execution that stops in a process with $name',
			async ({ roles }) => {
				const groupDrains = { closeGloballyUniqueExecutionGroup: vi.fn() };
				mockInstance(CodeSandboxModule).startGroupDrains.mockReturnValue(groupDrains);
				codeSandboxGroupCloser = new EngineCodeSandboxGroupCloser(
					mock<CodeExecutionConfig>({ backend: 'sandbox' }),
					executionStoppedListeners,
				);
				await newRuntime().init({ ...initOptions(), roles });

				const executionStoppedCallback = externalDependencies({ executionStore: {}, stepStore: {} })
					.executionStoppedCallback as (event: unknown) => Promise<void>;
				await executionStoppedCallback({
					type: 'execution:completed',
					executionId: '019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12',
					workflowId: 'wf-1',
					at: '2026-08-24T10:00:00.000Z',
				});

				expect(groupDrains.closeGloballyUniqueExecutionGroup).toHaveBeenCalledExactlyOnceWith(
					'019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12',
				);
			},
		);

		it('injects a deleter that removes the binary files of one execution', async () => {
			await newRuntime().init(initOptions());

			const deleteExecutionFiles = externalDependencies({ executionStore: {}, stepStore: {} })
				.deleteExecutionFiles as (execution: {
				workflowId: string;
				executionId: string;
			}) => Promise<void>;

			await deleteExecutionFiles({ workflowId: 'wf-1', executionId: 'exec-1' });

			// One location per run, so the store removes the whole directory of the execution.
			expect(binaryDataService.deleteMany).toHaveBeenCalledExactlyOnceWith([
				{ type: 'execution', workflowId: 'wf-1', executionId: 'exec-1' },
			]);
		});

		it('injects the v1 step executor so v1-node steps can run', async () => {
			await newRuntime().init(initOptions());

			const stores = { executionStore: {}, stepStore: {} };

			expect(externalDependencies(stores).v1StepExecutor).toBe(mocks.v1StepExecutor);
			// The executor needs the CLI node types to run a v1 node, and the engine's
			// own stores to read the step data.
			expect(mocks.V1StepExecutor).toHaveBeenCalledWith(
				expect.objectContaining({ nodeTypes, loadStepData: mocks.stepDataLoader }),
			);
			expect(mocks.createEngineStepDataLoader).toHaveBeenCalledWith(
				stores.executionStore,
				stores.stepStore,
			);
		});

		it('gives the engine the resume secret and the executor its minters when a secret is set', async () => {
			const resumeSecret = 's'.repeat(32);
			await newRuntime('postgres://engine', { resumeSecret }).init(initOptions());

			expect(mocks.createEngineRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ resumeSecret }),
			);
			externalDependencies({ executionStore: {}, stepStore: {} });
			const deps = mocks.V1StepExecutor.mock.calls[0][0] as unknown as V1StepExecutorDeps;
			expect(deps.resumeToken?.({ executionId: 'exec-1' })).toBe('token-for-exec-1');
			expect(mintResumeToken).toHaveBeenCalledWith(resumeSecret, 'exec-1');
			expect(deps.stepBoundResumeToken?.({ stepId: 'step-1', binding: '/b?x=1' })).toBe(
				'step-bound-token',
			);
			expect(mintStepBoundResumeToken).toHaveBeenCalledWith(resumeSecret, 'step-1', '/b?x=1');
			expect(deps.approvalCallback?.({ stepId: 'step-1', decision: 'd' })).toBe(
				'approval-callback',
			);
			expect(mintApprovalCallback).toHaveBeenCalledWith(resumeSecret, 'step-1', 'd');
		});

		it('passes an unset secret through and gives the executor no minters', async () => {
			await newRuntime().init(initOptions());

			expect(mocks.createEngineRuntime).toHaveBeenCalledWith(
				expect.objectContaining({ resumeSecret: '' }),
			);
			externalDependencies({ executionStore: {}, stepStore: {} });
			const deps = mocks.V1StepExecutor.mock.calls[0][0] as unknown as V1StepExecutorDeps;
			expect(deps.resumeToken).toBeUndefined();
			expect(deps.stepBoundResumeToken).toBeUndefined();
			expect(deps.approvalCallback).toBeUndefined();
		});

		it('builds the v1 additional data from the step context, not from the control plane', async () => {
			await newRuntime().init(initOptions());

			await additionalDataFactory()(stepContext);

			expect(additionalDataBuilder.build).toHaveBeenCalledExactlyOnceWith(
				stepContext,
				expect.any(RemoteCredentialsHelper),
				expect.any(RemoteDataTableProxyProvider),
			);
		});

		it('gives the step a sub-workflow resolver that asks the control plane', async () => {
			await newRuntime().init(initOptions());
			externalDependencies({ executionStore: {}, stepStore: {} });
			const request = { workflowId: 'sub-execution' };
			vi.mocked(workflowResolveClient.resolve).mockResolvedValue({
				workflowId: 'sub-execution',
			} as never);

			const resolved = await mocks.V1StepExecutor.mock.calls[0][0].resolveSubWorkflow(request);

			expect(resolved).toEqual({ workflowId: 'sub-execution' });
			expect(workflowResolveClient.resolve).toHaveBeenCalledExactlyOnceWith(
				{ kind: 'sub-workflow', ...request },
				expect.any(AbortSignal),
			);
		});

		it('gives the engine an error workflow resolver that asks the control plane', async () => {
			await newRuntime().init(initOptions());
			const resolveErrorWorkflow = externalDependencies({ executionStore: {}, stepStore: {} })
				.resolveErrorWorkflow as (source: unknown) => Promise<unknown>;
			const source = { executionId: 'exec-1' };
			vi.mocked(workflowResolveClient.resolve).mockRejectedValue(new UserError('none'));

			await expect(resolveErrorWorkflow(source)).resolves.toEqual({ kind: 'none', reason: 'none' });
			expect(workflowResolveClient.resolve).toHaveBeenCalledExactlyOnceWith(
				{ kind: 'error-workflow', executionId: expect.any(String), source },
				expect.any(AbortSignal),
			);
		});

		it('gives the step a credentials helper that asks the control plane', async () => {
			await newRuntime().init(initOptions());

			const additionalData = await additionalDataFactory()(stepContext);

			expect(additionalData.credentialsHelper).toBeInstanceOf(RemoteCredentialsHelper);
		});

		it('gives the step a data table provider that asks the control plane', async () => {
			await newRuntime().init(initOptions());

			const additionalData = await additionalDataFactory()(stepContext);

			expect(additionalData['data-table']?.dataTableProxyProvider).toBeInstanceOf(
				RemoteDataTableProxyProvider,
			);
		});

		it('binds the data table provider to the execution of the step', async () => {
			await newRuntime().init(initOptions());
			vi.mocked(dataTablesHttp.request).mockResolvedValue({
				statusCode: 200,
				body: { data: [] },
				headers: {},
			});

			const additionalData = await additionalDataFactory()(stepContext);
			const table = await additionalData['data-table']!.dataTableProxyProvider.getDataTableProxy(
				mock(),
				mock({ type: 'n8n-nodes-base.dataTable' }),
				'dt-1',
			);
			await table.getColumns();

			expect(transport.forScope).toHaveBeenCalledWith('data-tables:use');
			expect(dataTablesHttp.request).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					body: expect.objectContaining({
						execution: { executionId: 'exec-1', workflowId: 'wf-1' },
						consumer: { nodeType: 'n8n-nodes-base.dataTable' },
					}),
					abortSignal: expect.any(AbortSignal),
				}),
			);
		});

		it('binds the credentials helper to the execution of the step', async () => {
			await newRuntime().init(initOptions());
			vi.mocked(credentialsClient.resolve).mockResolvedValue({});

			const { credentialsHelper: helper } = (await additionalDataFactory()(stepContext)) as {
				credentialsHelper: RemoteCredentialsHelper;
			};
			await helper.getDecrypted(
				mock(),
				{ id: 'cred-1', name: 'Acme API' },
				'httpHeaderAuth',
				'manual',
				{ node: mock({ type: 'n8n-nodes-base.httpRequest' }), data: {}, source: null },
			);

			expect(credentialsClient.resolve).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					execution: { executionId: 'exec-1', workflowId: 'wf-1', mode: 'manual' },
					context: { userId: 'user-1', projectId: 'project-1' },
				}),
				expect.any(AbortSignal),
			);
		});

		it('serves the engine API on the configured address', async () => {
			await newRuntime().init(initOptions());

			expect(mocks.createServer).toHaveBeenCalledWith(mocks.engine.app);
			expect(mocks.httpServer.listen).toHaveBeenCalledWith(3000, '0.0.0.0');
		});

		it('closes the connection when migrations fail', async () => {
			mocks.runMigrations.mockRejectedValueOnce(new Error('migration failed'));

			await expect(newRuntime().init(initOptions())).rejects.toThrow('migration failed');

			expect(mocks.dataSource.destroy).toHaveBeenCalled();
			expect(mocks.engine.stop).not.toHaveBeenCalled();
		});

		it('stops the engine when it fails to start', async () => {
			mocks.engine.start.mockImplementationOnce(() => {
				throw new Error('start failed');
			});

			await expect(newRuntime().init(initOptions())).rejects.toThrow('start failed');

			expect(mocks.engine.stop).toHaveBeenCalled();
			expect(mocks.dataSource.destroy).toHaveBeenCalled();
		});

		it('closes the unbound server, stops the engine and closes the connection when the server fails to listen', async () => {
			mocks.listen.error = new Error('listen failed');

			await expect(newRuntime().init(initOptions())).rejects.toThrow('listen failed');

			// Closing it drops its subscription to TLS reloads.
			expect(mocks.server.close).toHaveBeenCalledOnce();
			expect(mocks.engine.stop).toHaveBeenCalled();
			expect(mocks.dataSource.destroy).toHaveBeenCalled();
		});

		it('keeps the engine API server open when it reports an error after it bound', async () => {
			await newRuntime().init(initOptions());

			mocks.server.listeners.error(new Error('later error'));

			expect(mocks.server.close).not.toHaveBeenCalled();
		});

		it('surfaces the startup failure even when the rollback fails', async () => {
			mocks.listen.error = new Error('listen failed');
			mocks.engine.stop.mockRejectedValueOnce(new Error('stop failed'));

			await expect(newRuntime().init(initOptions())).rejects.toThrow('listen failed');
		});
	});

	describe('metrics', () => {
		const valueOf = async (registry: Registry, name: string) =>
			(await registry.getSingleMetric(name)?.get())?.values[0]?.value;

		it('reports the data plane pool on the registry it is given', async () => {
			const registry = new Registry();

			await newRuntime('postgres://engine', { databasePoolSize: 25 }).init({
				...initOptions(),
				metricsRegistry: registry,
			});

			expect(await valueOf(registry, 'n8n_engine_db_pool_requests_pending')).toBe(3);
			expect(await valueOf(registry, 'n8n_engine_db_pool_connections_max')).toBe(25);
			expect(readPoolStats).toHaveBeenCalledWith(mocks.dataSource);
		});

		it('reports no pool when N8N_METRICS_INCLUDE_DB_POOL_METRICS is off', async () => {
			const registry = new Registry();

			await newRuntime('postgres://engine', {}, {}, mockLogger(), {
				includeDbPoolMetrics: false,
			}).init({ ...initOptions(), metricsRegistry: registry });

			expect(registry.getSingleMetric('n8n_engine_db_pool_connections_max')).toBeUndefined();
			expect(registry.getSingleMetric('n8n_engine_queue_depth')).toBeDefined();
		});

		const engineOptions = () =>
			mocks.createEngineRuntime.mock.calls[0][0] as {
				workQueueFactory: unknown;
				instrumentation?: { wrapStores: (stores: unknown) => unknown };
			};

		it('runs the engine on queues, stores and a v1 step executor that record metrics when it has a registry', async () => {
			const registry = new Registry();
			const options = { ...initOptions(), metricsRegistry: registry };

			await newRuntime().init(options);

			expect(engineOptions().workQueueFactory).not.toBe(options.workQueueFactory);
			expect(registry.getSingleMetric('n8n_engine_queue_depth')).toBeDefined();
			const finishExecution = vi.fn().mockResolvedValue({ finishedAt: new Date() });
			const stores = engineOptions().instrumentation?.wrapStores({
				executionStore: { finishExecution },
				stepStore: {},
				executionViewStore: {},
			}) as {
				executionStore: { finishExecution: (id: string, status: string) => Promise<unknown> };
			};
			await stores.executionStore.finishExecution('e1', 'completed');
			expect(finishExecution).toHaveBeenCalledWith('e1', 'completed');
			expect(await registry.metrics()).toContain(
				'n8n_engine_executions_finished_total{status="completed"} 1',
			);
			const executor = externalDependencies({ executionStore: {}, stepStore: {} })
				.v1StepExecutor as { execute: (request: unknown) => Promise<unknown> };
			expect(executor).not.toBe(mocks.v1StepExecutor);
			await executor.execute('request');
			expect(mocks.v1StepExecutor.execute).toHaveBeenCalledWith('request');
			const { loadStepData } = mocks.V1StepExecutor.mock.calls[0][0] as unknown as {
				loadStepData: (context: unknown) => Promise<unknown>;
			};
			expect(loadStepData).not.toBe(mocks.stepDataLoader);
			await loadStepData('context');
			expect(mocks.stepDataLoader).toHaveBeenCalledWith('context');
		});

		it('runs the engine on what it builds, unwrapped, without a registry', async () => {
			const options = initOptions();

			await newRuntime().init(options);

			expect(engineOptions().workQueueFactory).toBe(options.workQueueFactory);
			expect(engineOptions().instrumentation).toBeUndefined();
			expect(externalDependencies({ executionStore: {}, stepStore: {} }).v1StepExecutor).toBe(
				mocks.v1StepExecutor,
			);
		});

		it('registers the pool again when init runs after a rollback', async () => {
			const registry = new Registry();
			const runtime = newRuntime();
			mocks.listen.error = new Error('listen failed');
			await expect(runtime.init({ ...initOptions(), metricsRegistry: registry })).rejects.toThrow(
				'listen failed',
			);
			mocks.listen.error = undefined;

			await runtime.init({ ...initOptions(), metricsRegistry: registry });

			expect(await valueOf(registry, 'n8n_engine_db_pool_connections_max')).toBe(10);
		});
	});

	describe('shutdown', () => {
		it('closes the server, stops the engine and closes the connection', async () => {
			const runtime = newRuntime();
			await runtime.init(initOptions());

			await runtime.shutdown();

			expect(mocks.server.close).toHaveBeenCalled();
			expect(mocks.engine.stop).toHaveBeenCalled();
			expect(mocks.dataSource.destroy).toHaveBeenCalled();
		});

		it('stops the engine and closes the connection when the server fails to close', async () => {
			const runtime = newRuntime();
			await runtime.init(initOptions());
			mocks.server.close.mockImplementationOnce((done) => done?.(new Error('close failed')));

			const error = await runtime
				.shutdown()
				.catch((shutdownError: AggregateError) => shutdownError);

			expect(error).toBeInstanceOf(AggregateError);
			expect((error as AggregateError).errors).toEqual([new Error('close failed')]);
			expect(mocks.engine.stop).toHaveBeenCalled();
			expect(mocks.dataSource.destroy).toHaveBeenCalled();
		});

		it('closes the connection when the engine fails to stop', async () => {
			const runtime = newRuntime();
			await runtime.init(initOptions());
			mocks.engine.stop.mockRejectedValueOnce(new Error('stop failed'));

			await expect(runtime.shutdown()).rejects.toThrow(AggregateError);

			expect(mocks.dataSource.destroy).toHaveBeenCalled();
		});

		it('aborts the credential requests of running steps', async () => {
			const runtime = newRuntime();
			await runtime.init(initOptions());
			vi.mocked(credentialsClient.resolve).mockResolvedValue({});
			const { credentialsHelper: helper } = (await additionalDataFactory()(stepContext)) as {
				credentialsHelper: RemoteCredentialsHelper;
			};
			await helper.getDecrypted(
				mock(),
				{ id: 'cred-1', name: 'Acme API' },
				'httpHeaderAuth',
				'manual',
				{ node: mock({ type: 'n8n-nodes-base.httpRequest' }), data: {}, source: null },
			);
			const [, signal] = vi.mocked(credentialsClient.resolve).mock.calls[0];

			await runtime.shutdown();

			expect(signal.aborted).toBe(true);
		});

		it('is a no-op when init never ran', async () => {
			await expect(newRuntime().shutdown()).resolves.toBeUndefined();

			expect(mocks.dataSource.destroy).not.toHaveBeenCalled();
		});

		it('releases a resource again when its first release failed', async () => {
			const runtime = newRuntime();
			await runtime.init(initOptions());
			mocks.server.close.mockImplementationOnce((done) => done?.(new Error('close failed')));

			await expect(runtime.shutdown()).rejects.toThrow(AggregateError);
			await expect(runtime.shutdown()).resolves.toBeUndefined();

			expect(mocks.server.close).toHaveBeenCalledTimes(2);
			// The engine and the connection released on the first pass, so they are
			// not touched again.
			expect(mocks.engine.stop).toHaveBeenCalledTimes(1);
			expect(mocks.dataSource.destroy).toHaveBeenCalledTimes(1);
		});

		it('is safe to call twice', async () => {
			const runtime = newRuntime();
			await runtime.init(initOptions());

			await runtime.shutdown();
			await expect(runtime.shutdown()).resolves.toBeUndefined();

			expect(mocks.dataSource.destroy).toHaveBeenCalledTimes(1);
		});
	});
});
