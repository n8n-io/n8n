import type { DataSource } from '@n8n/typeorm';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { mintIdentityToken, SharedSecretIdentityVerifier } from '../../auth';
import { UnexpectedError } from '../../common';
import {
	createStores,
	TypeOrmExecutionStore,
	TypeOrmStepStore,
	type EngineStores,
} from '../../database';
import { generateId } from '../../database/generate-id';
import { noopExecutionFilesDeleter } from '../../dependencies';
import { BatchingLifecycleEventPublisher } from '../../lifecycle-events';
import {
	createInMemoryWorkQueueFactory,
	type OrchestrationMessage,
	type StepMessage,
	type WorkQueueConsumerOptions,
	type WorkQueueFactory,
} from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { RetentionSweeper } from '../../retention';
import {
	createEngineRuntime,
	ENGINE_ROLES,
	type EngineRole,
	type EngineRuntimeOptions,
} from '../create-engine-runtime';
import {
	fakeWorkQueueConsumer,
	fakeWorkQueuePublisher,
} from '../../queue/__tests__/fake-work-queue';

/** The queues that the runtime asks for, by name, and the factory that it asks. */
const fakeQueues = () => {
	const queues = {
		orchestration: {
			publisher: fakeWorkQueuePublisher<OrchestrationMessage>(),
			consumer: fakeWorkQueueConsumer<OrchestrationMessage>(),
		},
		step: {
			publisher: fakeWorkQueuePublisher<StepMessage>(),
			consumer: fakeWorkQueueConsumer<StepMessage>(),
		},
	};
	const workQueueFactory = {
		createPublisher: vi.fn((name: string) => queues[name as keyof typeof queues].publisher),
		createConsumer: vi.fn(
			(name: string, _options: WorkQueueConsumerOptions<unknown>) =>
				queues[name as keyof typeof queues].consumer,
		),
	};
	return {
		...queues,
		workQueueFactory: workQueueFactory as unknown as WorkQueueFactory & typeof workQueueFactory,
	};
};

vi.mock('../../retention', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../retention')>();
	return { ...actual, RetentionSweeper: vi.fn(actual.RetentionSweeper) };
});

/** Enough of a `DataSource` for the stores: they only hold on to a repository. */
const fakeDataSource = () => ({ getRepository: vi.fn(() => ({})) }) as unknown as DataSource;

const secret = 'a'.repeat(32);
const identityVerifier = new SharedSecretIdentityVerifier(secret);
const token = mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' });
const responseSender = noopExecutionResponseSender;

const runtime = (options: Partial<EngineRuntimeOptions> = {}) =>
	createEngineRuntime({
		dataSource: fakeDataSource(),
		admittance: new AllowAllAdmittance(),
		identityVerifier,
		responseSender,
		workQueueFactory: createInMemoryWorkQueueFactory(),
		...options,
	});

describe('createEngineRuntime', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each<{ name: string; roles?: EngineRole[] }>([
		{ name: 'all roles (default)', roles: undefined },
		{ name: 'api only', roles: ['api'] },
	])('mounts the execution API behind authentication ($name)', async ({ roles }) => {
		const unauthenticated = await request(runtime({ roles }).app)
			.post('/api/workflow-executions')
			.send({});
		expect(unauthenticated.status).toBe(401);

		// a rejected body proves the route is mounted without reaching the store
		const response = await request(runtime({ roles }).app)
			.post('/api/workflow-executions')
			.set('Authorization', `Bearer ${token}`)
			.send({});

		expect(response.status).toBe(400);
	});

	it('does not parse an unauthenticated request body', async () => {
		const response = await request(runtime().app)
			.post('/api/workflow-executions')
			.set('Content-Type', 'application/json')
			.send('{');

		expect(response.status).toBe(401);
		expect(response.body).toEqual({ error: 'unauthenticated' });
	});

	it.each<{ name: string; roles?: EngineRole[] }>([
		{ name: 'all roles (default)', roles: undefined },
		...ENGINE_ROLES.map((role) => ({ name: `${role} only`, roles: [role] })),
	])('serves the healthcheck ($name)', async ({ roles }) => {
		const response = await request(runtime({ roles }).app).get('/healthz');

		expect(response.status).toBe(200);
		expect(response.body).toEqual({ status: 'ok' });
	});

	it.each<{ name: string; roles: EngineRole[] }>([
		{ name: 'orchestrator only', roles: ['orchestrator'] },
		{ name: 'step-worker only', roles: ['step-worker'] },
		{ name: 'orchestrator and step-worker', roles: ['orchestrator', 'step-worker'] },
	])(
		'needs no identity verifier and serves no execution API without the api role ($name)',
		async ({ roles }) => {
			// 404 and not 401: no authentication middleware is mounted either.
			const response = await request(runtime({ roles, identityVerifier: undefined }).app).post(
				'/api/workflow-executions',
			);

			expect(response.status).toBe(404);
		},
	);

	it.each<{ name: string; roles?: EngineRole[] }>([
		{ name: 'all roles (default)', roles: undefined },
		{ name: 'api only', roles: ['api'] },
	])('refuses the api role without an identity verifier ($name)', ({ roles }) => {
		expect(() => runtime({ roles, identityVerifier: undefined })).toThrow(
			'The api role needs an identity verifier',
		);
	});

	it.each([
		{ name: 'an empty role list', roles: [], error: 'The engine needs at least one role' },
		{
			name: 'an unknown role',
			roles: ['worker'],
			error: 'Unknown engine roles: worker. The valid roles are api, orchestrator, step-worker',
		},
		{
			name: 'an unknown role next to a valid one',
			roles: ['api', 'worker'],
			error: 'Unknown engine roles: worker. The valid roles are api, orchestrator, step-worker',
		},
	])('refuses $name', ({ roles, error }) => {
		// A host that parses a string can pass any value.
		expect(() => runtime({ roles: roles as EngineRole[] })).toThrow(error);
	});

	it.each<{
		name: string;
		roles?: EngineRole[];
		consumed: Array<'orchestration' | 'step'>;
	}>([
		{ name: 'all roles (default)', roles: undefined, consumed: ['orchestration', 'step'] },
		{ name: 'api only', roles: ['api'], consumed: [] },
		{ name: 'orchestrator only', roles: ['orchestrator'], consumed: ['orchestration'] },
		{ name: 'step-worker only', roles: ['step-worker'], consumed: ['step'] },
		{ name: 'a role listed twice', roles: ['step-worker', 'step-worker'], consumed: ['step'] },
	])(
		'creates, starts and stops only the consumers of its roles ($name)',
		async ({ roles, consumed }) => {
			vi.spyOn(TypeOrmStepStore.prototype, 'nextWaitDeadline').mockResolvedValue(null);
			const queues = fakeQueues();
			const engine = runtime({ roles, workQueueFactory: queues.workQueueFactory });

			engine.start();
			await engine.stop();

			expect(queues.workQueueFactory.createPublisher.mock.calls.map(([name]) => name)).toEqual([
				'orchestration',
				'step',
			]);
			expect(queues.workQueueFactory.createConsumer.mock.calls.map(([name]) => name)).toEqual(
				consumed,
			);
			for (const name of ['orchestration', 'step'] as const) {
				const times = consumed.includes(name) ? 1 : 0;
				expect(queues[name].consumer.start, name).toHaveBeenCalledTimes(times);
				expect(queues[name].consumer.stop, name).toHaveBeenCalledTimes(times);
			}
		},
	);

	it('creates each consumer at the configured concurrency and with the check for its messages', () => {
		const queues = fakeQueues();
		const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

		runtime({ workQueueFactory: queues.workQueueFactory, concurrency: { step: 3 }, logger });

		expect(queues.workQueueFactory.createConsumer.mock.calls).toEqual([
			['orchestration', { concurrency: 1, parse: expect.any(Function), logger }],
			['step', { concurrency: 3, parse: expect.any(Function), logger }],
		]);
		const [[, orchestration], [, step]] = queues.workQueueFactory.createConsumer.mock.calls;
		const enqueued = { type: 'execution:enqueued', executionId: 'exec-1' };
		const ready = { type: 'step:ready', executionId: 'exec-1', stepId: 'step-1' };
		expect(orchestration.parse(enqueued)).toEqual(enqueued);
		expect(() => orchestration.parse(ready)).toThrow();
		expect(step.parse(ready)).toEqual(ready);
		expect(() => step.parse(enqueued)).toThrow();
	});

	it.each<{ name: string; roles: EngineRole[]; sweeps: Array<'waits' | 'reconciliation'> }>([
		{ name: 'step-worker only', roles: ['step-worker'], sweeps: ['waits'] },
		// The orchestrator also sweeps waits: it schedules the deadline of a retry.
		{ name: 'orchestrator only', roles: ['orchestrator'], sweeps: ['waits', 'reconciliation'] },
		{ name: 'api only', roles: ['api'], sweeps: [] },
	])('runs only the sweepers of its roles ($name)', async ({ roles, sweeps }) => {
		const sweepers = {
			waits: vi.spyOn(TypeOrmStepStore.prototype, 'nextWaitDeadline').mockResolvedValue(null),
			reconciliation: vi
				.spyOn(TypeOrmExecutionStore.prototype, 'findStaleQueuedExecutions')
				.mockResolvedValue([]),
		};
		vi.spyOn(TypeOrmStepStore.prototype, 'resumeDueSteps').mockResolvedValue([]);
		vi.spyOn(TypeOrmStepStore.prototype, 'findStaleQueuedSteps').mockResolvedValue([]);
		vi.spyOn(TypeOrmStepStore.prototype, 'findStaleRunningSteps').mockResolvedValue([]);
		const engine = runtime({
			roles,
			workQueueFactory: fakeQueues().workQueueFactory,
			waitSweepIntervalMs: 1,
			reconciliationIntervalMs: 1,
		});
		engine.start();

		try {
			// Longer than the 1 ms interval, so a started sweeper has run at least one pass.
			await new Promise((resolve) => setTimeout(resolve, 50));
			for (const name of ['waits', 'reconciliation'] as const) {
				if (sweeps.includes(name)) {
					expect(sweepers[name], name).toHaveBeenCalled();
				} else {
					expect(sweepers[name], name).not.toHaveBeenCalled();
				}
			}
		} finally {
			await engine.stop();
		}
	});

	it('hands the engine stores to the external dependencies', () => {
		let stores: EngineStores | undefined;

		createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: (given) => {
				stores = given;
				return {};
			},
		});

		expect(stores?.executionStore).toBeDefined();
		expect(stores?.stepStore).toBeDefined();
		expect(stores?.stepJournalStore).toBeDefined();
	});

	it('builds the external dependencies exactly once', () => {
		// Three handlers share the result, so building twice would split them.
		const build = vi.fn().mockReturnValue({});

		createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: build,
		});

		expect(build).toHaveBeenCalledOnce();
	});

	it('wraps its stores once with the host instrumentation and runs on the result', async () => {
		const executionId = generateId();
		const wrapped = createStores(fakeDataSource());
		const createExecution = vi
			.spyOn(wrapped.executionStore, 'createExecution')
			.mockResolvedValue({ errorExecutionAlreadyExists: false });
		const cancelExecution = vi
			.spyOn(wrapped.executionStore, 'cancelExecution')
			.mockResolvedValue(null);
		vi.spyOn(wrapped.stepStore, 'nextWaitDeadline').mockResolvedValue(null);
		const resumeDueSteps = vi.spyOn(wrapped.stepStore, 'resumeDueSteps').mockResolvedValue([]);
		const wrapStores = vi.fn((_stores: EngineStores) => wrapped);
		const externalDependencies = vi.fn((_stores: EngineStores) => ({}));
		const engine = createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			waitSweepIntervalMs: 1,
			workQueueFactory: fakeQueues().workQueueFactory,
			externalDependencies,
			instrumentation: { wrapStores },
		});
		engine.start();

		try {
			await request(engine.app)
				.post('/api/workflow-executions')
				.set('Authorization', `Bearer ${token}`)
				.send({
					workflowId: 'wf-1',
					graph: { nodes: [{ id: 'trigger', name: 'Trigger', type: 'trigger' }], edges: [] },
					workflow: {},
					executionId,
					callerContext: { hostMode: 'trigger' },
				})
				.expect(201);
			await request(engine.app)
				.post(`/api/workflow-executions/${executionId}/cancel`)
				.set('Authorization', `Bearer ${token}`);
			await vi.waitFor(() => expect(resumeDueSteps).toHaveBeenCalled());
		} finally {
			await engine.stop();
		}

		expect(wrapStores).toHaveBeenCalledOnce();
		expect(createExecution).toHaveBeenCalledOnce();
		expect(cancelExecution).toHaveBeenCalledOnce();
		const [given] = externalDependencies.mock.calls[0];
		expect(given.executionStore).toBe(wrapped.executionStore);
		expect(given.stepStore).toBe(wrapped.stepStore);
		expect(given.executionViewStore).toBe(wrapped.executionViewStore);
		expect(given.stepJournalStore).toBe(wrapped.stepJournalStore);
	});

	it.each(ENGINE_ROLES)('wraps the stores when it runs only the %s role', (role) => {
		const wrapStores = vi.fn((stores: EngineStores) => stores);

		runtime({ roles: [role], instrumentation: { wrapStores } });

		expect(wrapStores).toHaveBeenCalledOnce();
	});

	it('stops the batching publisher it builds for a host lifecycle event callback', async () => {
		// Only the wiring is this test's business: a host callback gets a batching
		// publisher, and stopping the engine stops it.
		const flushOnStop = vi.spyOn(BatchingLifecycleEventPublisher.prototype, 'stop');
		const engine = createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: () => ({
				lifecycleEventCallback: vi.fn().mockResolvedValue(undefined),
			}),
		});
		engine.start();

		await expect(engine.stop()).resolves.toBeUndefined();
		expect(flushOnStop).toHaveBeenCalledOnce();
	});

	it('runs up to the configured number of steps at once', async () => {
		// The wait sweeper is the one way into the step queue that needs no
		// database: it announces the steps that the store says are due.
		vi.spyOn(TypeOrmStepStore.prototype, 'nextWaitDeadline').mockResolvedValue(null);
		vi.spyOn(TypeOrmStepStore.prototype, 'resumeDueSteps')
			.mockResolvedValueOnce(
				Array.from({ length: 6 }, (_, index) => ({ id: `step-${index}`, executionId: 'exec-1' })),
			)
			.mockResolvedValue([]);
		let inFlight = 0;
		let maxInFlight = 0;
		let openGate = () => {};
		const gate = new Promise<void>((resolve) => {
			openGate = resolve;
		});
		vi.spyOn(TypeOrmStepStore.prototype, 'claimStep').mockImplementation(async () => {
			inFlight += 1;
			maxInFlight = Math.max(maxInFlight, inFlight);
			await gate;
			inFlight -= 1;
			// Nothing to claim, so the handler ends here.
			return null;
		});
		const engine = createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			waitSweepIntervalMs: 1,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			concurrency: { step: 3 },
		});
		engine.start();

		try {
			await vi.waitFor(() => expect(inFlight).toBe(3));
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(maxInFlight).toBe(3);

			openGate();
			await vi.waitFor(() => {
				expect(TypeOrmStepStore.prototype.claimStep).toHaveBeenCalledTimes(6);
				expect(inFlight).toBe(0);
			});
			expect(maxInFlight).toBe(3);
		} finally {
			openGate();
			await engine.stop();
		}
	});

	it('runs on the queues the host gives it', async () => {
		const executionId = generateId();
		vi.spyOn(TypeOrmExecutionStore.prototype, 'createExecution').mockResolvedValue({
			errorExecutionAlreadyExists: false,
		});
		// Lets the wait sweeper publish to the step queue without a database.
		vi.spyOn(TypeOrmStepStore.prototype, 'nextWaitDeadline').mockResolvedValue(null);
		vi.spyOn(TypeOrmStepStore.prototype, 'resumeDueSteps')
			.mockResolvedValueOnce([{ id: 'step-1', executionId }])
			.mockResolvedValue([]);
		const { orchestration, step, workQueueFactory } = fakeQueues();
		const engine = createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			waitSweepIntervalMs: 1,
			workQueueFactory,
		});
		engine.start();

		try {
			await request(engine.app)
				.post('/api/workflow-executions')
				.set('Authorization', `Bearer ${token}`)
				.send({
					workflowId: 'wf-1',
					graph: { nodes: [{ id: 'trigger', name: 'Trigger', type: 'trigger' }], edges: [] },
					workflow: {},
					executionId,
					callerContext: { hostMode: 'trigger' },
				})
				.expect(201);
			await vi.waitFor(() =>
				expect(step.publisher.publish).toHaveBeenCalledWith({
					type: 'step:ready',
					executionId,
					stepId: 'step-1',
				}),
			);
			expect(orchestration.publisher.publish).toHaveBeenCalledExactlyOnceWith({
				type: 'execution:enqueued',
				executionId,
			});
			expect(orchestration.consumer.start).toHaveBeenCalledOnce();
			expect(step.consumer.start).toHaveBeenCalledOnce();
		} finally {
			await engine.stop();
		}

		expect(orchestration.consumer.stop).toHaveBeenCalledOnce();
		expect(step.consumer.stop).toHaveBeenCalledOnce();
	});

	it('re-announces a stale queued execution on the orchestration queue the host gives it', async () => {
		vi.spyOn(TypeOrmExecutionStore.prototype, 'findStaleQueuedExecutions')
			.mockResolvedValueOnce([{ id: 'exec-1', staleAfter: new Date() }])
			.mockResolvedValue([]);
		vi.spyOn(TypeOrmExecutionStore.prototype, 'renewQueuedExecution').mockResolvedValue(true);
		const queues = fakeQueues();
		const engine = createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			reconciliationIntervalMs: 1,
			workQueueFactory: queues.workQueueFactory,
		});
		engine.start();

		try {
			await vi.waitFor(() =>
				expect(queues.orchestration.publisher.publish).toHaveBeenCalledExactlyOnceWith({
					type: 'execution:enqueued',
					executionId: 'exec-1',
				}),
			);
		} finally {
			await engine.stop();
		}
	});

	it('builds no retention sweeper when the host sets no retention policy', () => {
		vi.mocked(RetentionSweeper).mockClear();

		runtime();

		expect(RetentionSweeper).not.toHaveBeenCalled();
	});

	it.each<{ name: string; roles?: EngineRole[] }>([
		{ name: 'all roles (default)', roles: undefined },
		{ name: 'orchestrator only', roles: ['orchestrator'] },
	])(
		'sweeps with the retention policy of the host and deletes files with its file deleter ($name)',
		async ({ roles }) => {
			const findPrunable = vi
				.spyOn(TypeOrmExecutionStore.prototype, 'findPrunableExecutions')
				.mockResolvedValueOnce([{ id: 'exec-1', workflowId: 'wf-1', finishedAt: new Date(0) }])
				.mockResolvedValue([]);
			const countCutoff = { id: 'exec-0', finishedAt: new Date(0) };
			const findCutoff = vi
				.spyOn(TypeOrmExecutionStore.prototype, 'findRetentionCountCutoff')
				.mockResolvedValue(countCutoff);
			vi.spyOn(TypeOrmExecutionStore.prototype, 'deleteEndedExecutions').mockResolvedValue(1);
			const deleteExecutionFiles = vi.fn(async () => {});
			const engine = createEngineRuntime({
				roles,
				dataSource: fakeDataSource(),
				admittance: new AllowAllAdmittance(),
				identityVerifier,
				responseSender,
				externalDependencies: () => ({ deleteExecutionFiles }),
				workQueueFactory: createInMemoryWorkQueueFactory(),
				retention: { maxAgeMs: 1_000, intervalMs: 1, maxCount: 5 },
			});
			engine.start();

			await vi.waitFor(() =>
				expect(deleteExecutionFiles).toHaveBeenCalledWith({
					workflowId: 'wf-1',
					executionId: 'exec-1',
				}),
			);
			expect(findCutoff).toHaveBeenCalledWith(5);
			expect(findPrunable).toHaveBeenCalledWith({ maxAgeMs: 1_000, limit: 100, countCutoff });
			await engine.stop();
		},
	);

	it.each<{ name: string; roles: EngineRole[] }>([
		{ name: 'api only', roles: ['api'] },
		{ name: 'step-worker only', roles: ['step-worker'] },
		{ name: 'api and step-worker', roles: ['api', 'step-worker'] },
	])('starts no retention sweeper without the orchestrator role ($name)', async ({ roles }) => {
		vi.mocked(RetentionSweeper).mockClear();
		const engine = runtime({
			roles,
			externalDependencies: () => ({ deleteExecutionFiles: noopExecutionFilesDeleter }),
			retention: { maxAgeMs: 1_000 },
		});
		const sweeper = vi.mocked(RetentionSweeper).mock.results[0].value as RetentionSweeper;
		const start = vi.spyOn(sweeper, 'start');

		engine.start();
		await engine.stop();

		expect(start).not.toHaveBeenCalled();
	});

	it.each<{
		name: string;
		roles: EngineRole[];
		retention?: { maxAgeMs: number };
		logged: unknown[];
	}>([
		{
			name: 'orchestrator, retention on',
			roles: ['orchestrator'],
			retention: { maxAgeMs: 1_000 },
			logged: [['Execution retention is on', { maxAgeMs: 1_000 }]],
		},
		{
			name: 'orchestrator, retention off',
			roles: ['orchestrator'],
			logged: [['Execution retention is off']],
		},
		{
			name: 'api and step-worker',
			roles: ['api', 'step-worker'],
			retention: { maxAgeMs: 1_000 },
			logged: [],
		},
	])(
		'logs whether retention is on only in the orchestrator role ($name)',
		({ roles, retention, logged }) => {
			const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

			runtime({
				roles,
				retention,
				logger,
				externalDependencies: () => ({ deleteExecutionFiles: noopExecutionFilesDeleter }),
			});

			expect(
				logger.info.mock.calls.filter(([message]) =>
					String(message).startsWith('Execution retention'),
				),
			).toEqual(logged);
		},
	);

	it('refuses a retention policy without a file deleter', () => {
		expect(() => runtime({ retention: { maxAgeMs: 1_000 } })).toThrow(
			'Execution retention needs a file deleter',
		);
	});

	it.each([
		{ maxAgeMs: -1 },
		{ maxAgeMs: 1e300 },
		{ maxAgeMs: 0, intervalMs: 0 },
		{ maxAgeMs: 0, intervalMs: 0.5 },
		{ maxAgeMs: 0, intervalMs: 2 ** 31 },
		{ maxAgeMs: 0, batchSize: 0 },
		{ maxAgeMs: 0, batchSize: 1.5 },
		{ maxAgeMs: 0, maxCount: -1 },
		{ maxAgeMs: 0, maxCount: 1.5 },
	])('refuses the retention policy %o', (retention) => {
		expect(() =>
			createEngineRuntime({
				dataSource: fakeDataSource(),
				admittance: new AllowAllAdmittance(),
				identityVerifier,
				responseSender,
				externalDependencies: () => ({ deleteExecutionFiles: noopExecutionFilesDeleter }),
				workQueueFactory: createInMemoryWorkQueueFactory(),
				retention,
			}),
		).toThrow(UnexpectedError);
	});

	it('accepts a retention policy that sets only a maximum age of 0', () => {
		expect(() =>
			createEngineRuntime({
				dataSource: fakeDataSource(),
				admittance: new AllowAllAdmittance(),
				identityVerifier,
				responseSender,
				externalDependencies: () => ({ deleteExecutionFiles: noopExecutionFilesDeleter }),
				workQueueFactory: createInMemoryWorkQueueFactory(),
				retention: { maxAgeMs: 0 },
			}),
		).not.toThrow();
	});

	it('waits for a retention pass in progress before it stops', async () => {
		let releasePass = () => {};
		const findPrunable = vi
			.spyOn(TypeOrmExecutionStore.prototype, 'findPrunableExecutions')
			.mockImplementation(
				async () =>
					await new Promise((resolve) => {
						releasePass = () => resolve([]);
					}),
			);
		const engine = createEngineRuntime({
			dataSource: fakeDataSource(),
			admittance: new AllowAllAdmittance(),
			identityVerifier,
			responseSender,
			externalDependencies: () => ({ deleteExecutionFiles: noopExecutionFilesDeleter }),
			workQueueFactory: createInMemoryWorkQueueFactory(),
			retention: { maxAgeMs: 1_000, intervalMs: 1 },
		});
		engine.start();
		await vi.waitFor(() => expect(findPrunable).toHaveBeenCalled());

		let stopped = false;
		const stopping = engine.stop().then(() => (stopped = true));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(stopped).toBe(false);

		releasePass();
		await stopping;
	});

	it.each([Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5, undefined as unknown as number])(
		'refuses a staleness threshold of %s',
		(queuedMs) => {
			expect(() =>
				createEngineRuntime({
					dataSource: fakeDataSource(),
					admittance: new AllowAllAdmittance(),
					identityVerifier,
					responseSender,
					workQueueFactory: createInMemoryWorkQueueFactory(),
					staleness: { queuedMs, runningStepMs: 60_000 },
				}),
			).toThrow('The staleness threshold "queuedMs" must be a positive whole number');
		},
	);

	it('refuses an error workflow wait that is set but not a positive whole number', () => {
		expect(() =>
			createEngineRuntime({
				dataSource: fakeDataSource(),
				admittance: new AllowAllAdmittance(),
				identityVerifier,
				responseSender,
				workQueueFactory: createInMemoryWorkQueueFactory(),
				staleness: { queuedMs: 1, runningStepMs: 60_000, errorWorkflowPendingMs: 0 },
			}),
		).toThrow('The staleness threshold "errorWorkflowPendingMs" must be a positive whole number');
	});

	it('accepts positive whole staleness thresholds', () => {
		expect(() =>
			createEngineRuntime({
				dataSource: fakeDataSource(),
				admittance: new AllowAllAdmittance(),
				identityVerifier,
				responseSender,
				workQueueFactory: createInMemoryWorkQueueFactory(),
				staleness: { queuedMs: 1, runningStepMs: 60_000 },
			}),
		).not.toThrow();
	});
});
