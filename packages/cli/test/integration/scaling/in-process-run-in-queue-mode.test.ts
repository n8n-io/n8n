import { createTeamProject, createWorkflow, mockLogger, testDb } from '@n8n/backend-test-utils';
import { Publisher } from '@n8n/backend-services';
import { ExecutionsConfig, GlobalConfig } from '@n8n/config';
import type { WorkflowEntity } from '@n8n/db';
import { ExecutionRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { InstanceSettings } from 'n8n-core';
import type {
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	IWorkflowExecuteAdditionalData,
	IWorkflowExecutionDataProcess,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { createRunExecutionData, ManualExecutionCancelledError } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { ExecutionCrashService } from '@/executions/execution-crash.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionStopService } from '@/scaling/execution-stop.service';
import { InProcessRunLeases } from '@/scaling/in-process-run-leases';
import { ScalingService } from '@/scaling/scaling.service';
import { WorkflowRunner } from '@/workflow-runner';

import { createExecution } from '../shared/db/executions';
import * as utils from '../shared/utils';
import { loadNodesFromDist } from '../shared/utils/node-types-data';

const TRIGGER = 'Trigger';
const HTTP = 'HTTP Request';

/** A real HTTP Request node. Without a mock, the run would call this host. */
const httpWorkflowFixture = () => ({
	nodes: [
		{
			parameters: {},
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			id: uuid(),
			name: TRIGGER,
		},
		{
			parameters: { url: 'https://real-service.invalid/charge', options: {} },
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [200, 0] as [number, number],
			id: uuid(),
			name: HTTP,
		},
	],
	connections: { [TRIGGER]: { main: [[{ node: HTTP, type: 'main' as const, index: 0 }]] } },
	pinData: {},
});

describe('A run with in-process hooks in queue mode', () => {
	let workflow: WorkflowEntity;
	let workflowRunner: WorkflowRunner;
	let activeExecutions: ActiveExecutions;
	const queue = mock<ScalingService>();
	/** Stands in for Redis, which this test does not have. Every main shares it. */
	const redis = new Map<string, string>();
	const publisher = mock<Publisher>({
		set: async (key: string, value: string) => {
			redis.set(key, value);
		},
		get: async (key: string) => redis.get(key) ?? null,
		clear: async (key: string) => {
			redis.delete(key);
		},
	});
	/** Queue recovery as the leader runs it, with a queue that holds no jobs. */
	let recovery: ScalingService;

	beforeAll(async () => {
		await testDb.init();
		await utils.initNodeTypes(
			loadNodesFromDist(['n8n-nodes-base.manualTrigger', 'n8n-nodes-base.httpRequest']),
		);
		await utils.initBinaryDataService();

		Container.get(GlobalConfig).executions.mode = 'queue';
		Container.get(ExecutionsConfig).mode = 'queue';
		// Queue mode selects the Redis cache. This test has no Redis.
		Container.get(GlobalConfig).cache.backend = 'memory';
		Container.get(InstanceSettings).markAsLeader();
		// The queue the runner would enqueue on. No test here expects a job.
		Container.set(ScalingService, queue);
		Container.set(Publisher, publisher);

		workflowRunner = Container.get(WorkflowRunner);
		activeExecutions = Container.get(ActiveExecutions);

		recovery = new ScalingService(
			mockLogger(),
			mock(),
			mock(),
			mock(),
			Container.get(GlobalConfig),
			Container.get(ExecutionRepository),
			mock(),
			Container.get(InstanceSettings),
			mock(),
			mock(),
			Container.get(ExecutionCrashService),
			mock(),
			Container.get(InProcessRunLeases),
		);
	});

	beforeEach(async () => {
		vi.clearAllMocks();
		redis.clear();
		vi.spyOn(recovery, 'findJobsByStatus').mockResolvedValue([]);
		await testDb.truncate(['WorkflowEntity', 'ExecutionEntity', 'Project']);
		workflow = await createWorkflow(httpWorkflowFixture(), await createTeamProject('Test Project'));
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	/** The run data a workflow tool builds: the trigger is pinned and starts the run. */
	const runData = (
		executionMode: WorkflowExecuteMode,
		configureAdditionalData: IWorkflowExecutionDataProcess['configureAdditionalData'],
	): IWorkflowExecutionDataProcess => {
		const triggerNode = workflow.nodes.find((node) => node.name === TRIGGER) as INode;
		const pinData = { [TRIGGER]: [{ json: { orderId: 7 } }] };
		return {
			executionMode,
			workflowData: workflow,
			startNodes: [{ name: TRIGGER, sourceData: null }],
			pinData,
			configureAdditionalData,
			executionData: createRunExecutionData({
				startData: {},
				resultData: { pinData, runData: {} },
				executionData: {
					contextData: {},
					metadata: {},
					nodeExecutionStack: [
						{ node: triggerNode, data: { main: [pinData[TRIGGER]] }, source: null },
					],
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			}),
		};
	};

	const mockHttpNode =
		(output: INodeExecutionData[][], seen: string[] = []) =>
		(additionalData: IWorkflowExecuteAdditionalData) => {
			additionalData.evalNodeMockHandler = async (context: IExecuteFunctions) => {
				const name = context.getNode().name;
				seen.push(name);
				return name === HTTP ? output : undefined;
			};
		};

	it.each(['manual', 'integrated'] as const)(
		'runs a %s run on this main with its mocks and never enqueues it',
		async (mode) => {
			const seen: string[] = [];
			const executionId = await workflowRunner.run(
				runData(mode, mockHttpNode([[{ json: { mocked: true } }]], seen)),
			);
			const run = await activeExecutions.getPostExecutePromise(executionId);

			expect(queue.setupQueue).not.toHaveBeenCalled();
			expect(queue.addJob).not.toHaveBeenCalled();
			expect(seen).toContain(HTTP);
			expect(run?.status).toBe('success');
			expect(run?.data.resultData.runData[HTTP][0].data?.main[0]).toEqual([
				expect.objectContaining({ json: { mocked: true } }),
			]);

			const stored = await Container.get(ExecutionPersistence).findSingleExecution(executionId, {
				includeData: true,
				unflattenData: true,
			});
			expect(stored).toMatchObject({ status: 'success', mode });
			expect(stored?.data.resultData.runData[HTTP][0].error).toBeUndefined();
			expect(activeExecutions.has(executionId)).toBe(false);
		},
	);

	it('stops the run when a stop request arrives from another main', async () => {
		const reached = createDeferredPromise();
		const release = createDeferredPromise();
		const executionId = await workflowRunner.run(
			runData('manual', (additionalData) => {
				additionalData.evalNodeMockHandler = async (context: IExecuteFunctions) => {
					if (context.getNode().name !== HTTP) return undefined;
					reached.resolve();
					await release.promise;
					return [[{ json: { mocked: true } }]];
				};
			}),
		);
		const finished = activeExecutions.getPostExecutePromise(executionId);
		await reached.promise;

		// The `stop-execution` broadcast that another main sends after its own stop request.
		Container.get(ExecutionStopService).handleStopExecutionOnMain({ executionId });
		release.resolve();

		await expect(finished).rejects.toBeInstanceOf(ManualExecutionCancelledError);
		expect(queue.addJob).not.toHaveBeenCalled();

		// The run saves its outcome after the promise rejects.
		await vi.waitFor(async () => {
			const stored = await Container.get(ExecutionPersistence).findSingleExecution(executionId);
			expect(stored?.status).toBe('canceled');
		});
		// A stopped run also gives back its lease.
		await vi.waitFor(() => expect(redis.size).toBe(0));
	});

	describe('when queue recovery sweeps during the run', () => {
		it('does not mark the run as crashed', async () => {
			const crashed = vi.spyOn(Container.get(ExecutionCrashService), 'markAsCrashed');
			const nodeReached = createDeferredPromise();
			const sweepDone = createDeferredPromise();

			const executionId = await workflowRunner.run(
				runData('manual', (additionalData) => {
					additionalData.evalNodeMockHandler = async (context: IExecuteFunctions) => {
						if (context.getNode().name !== HTTP) return undefined;
						// Hold the run in `running` until the sweep is over.
						nodeReached.resolve();
						await sweepDone.promise;
						return [[{ json: { mocked: true } }]];
					};
				}),
			);

			await nodeReached.promise;
			const executionRepository = Container.get(ExecutionRepository);
			await expect(executionRepository.findOneBy({ id: executionId })).resolves.toMatchObject({
				status: 'running',
			});

			await recovery.recoverFromQueue();

			await expect(executionRepository.findOneBy({ id: executionId })).resolves.toMatchObject({
				status: 'running',
			});
			expect(crashed).not.toHaveBeenCalled();

			sweepDone.resolve();
			const run = await activeExecutions.getPostExecutePromise(executionId);

			expect(run?.status).toBe('success');
			expect(crashed).not.toHaveBeenCalled();
			// The lease ends with the run, so a later sweep treats a stuck row as dangling.
			await vi.waitFor(() => expect(redis.size).toBe(0));
		});

		it('still marks a run without a live lease as crashed, e.g. from a main that died', async () => {
			const dangling = await createExecution(
				{ status: 'running', finished: false, stoppedAt: null, mode: 'manual' },
				workflow,
			);

			await recovery.recoverFromQueue();

			await expect(
				Container.get(ExecutionRepository).findOneBy({ id: dangling.id }),
			).resolves.toMatchObject({ status: 'crashed' });
		});

		it('does not mark the run as crashed when the sweep comes as soon as the row exists', async () => {
			const crashed = vi.spyOn(Container.get(ExecutionCrashService), 'markAsCrashed');
			const addNewRun = activeExecutions.addNewRun.bind(activeExecutions);
			vi.spyOn(activeExecutions, 'addNewRun').mockImplementationOnce(async (...args) => {
				const executionId = await addNewRun(...args);
				// The row is now visible to queue recovery, and the run has not started yet.
				await recovery.recoverFromQueue();
				return executionId;
			});

			const executionId = await workflowRunner.run(
				runData('manual', mockHttpNode([[{ json: { mocked: true } }]])),
			);
			const run = await activeExecutions.getPostExecutePromise(executionId);

			expect(run?.status).toBe('success');
			expect(crashed).not.toHaveBeenCalled();
		});

		it('finds an older dangling execution behind a full batch of live runs', async () => {
			const createInProgress = async () =>
				await createExecution(
					{ status: 'running', finished: false, stoppedAt: null, mode: 'manual' },
					workflow,
				);
			const dangling = await createInProgress();
			const live = [await createInProgress(), await createInProgress()];
			const leases = Container.get(InProcessRunLeases);
			for (const { id } of live) await leases.acquire(id);
			const context = recovery['queueRecoveryContext'];
			const { batchSize } = context;
			// The two live runs fill the first batch.
			context.batchSize = 2;

			try {
				await recovery.recoverFromQueue();
			} finally {
				context.batchSize = batchSize;
				for (const { id } of live) await leases.release(id);
			}

			const executionRepository = Container.get(ExecutionRepository);
			await expect(executionRepository.findOneBy({ id: dangling.id })).resolves.toMatchObject({
				status: 'crashed',
			});
			for (const { id } of live) {
				await expect(executionRepository.findOneBy({ id })).resolves.toMatchObject({
					status: 'running',
				});
			}
		});
	});

	describe('when Redis does not save the lease', () => {
		const leaseWriteFails = () =>
			vi.spyOn(publisher, 'set').mockRejectedValueOnce(new Error('Redis rejected the write'));

		it('does not start a new run, and leaves no row for queue recovery', async () => {
			leaseWriteFails();
			const seen: string[] = [];

			await expect(
				workflowRunner.run(runData('manual', mockHttpNode([[{ json: { mocked: true } }]], seen))),
			).rejects.toThrow('Failed to save the lease of an in-process run');

			// The insert rolls back, so no row stays in `new` or `running` without a lease.
			await expect(Container.get(ExecutionRepository).count()).resolves.toBe(0);
			expect(seen).toEqual([]);
			expect(activeExecutions.getActiveExecutions()).toEqual([]);
			expect(redis.size).toBe(0);
		});

		it('fails a resumed run that it claimed, instead of leaving it running', async () => {
			const waiting = await createExecution(
				{ status: 'waiting', finished: false, stoppedAt: null, mode: 'manual' },
				workflow,
			);
			leaseWriteFails();
			const seen: string[] = [];

			await expect(
				workflowRunner.run(
					runData('manual', mockHttpNode([[{ json: { mocked: true } }]], seen)),
					undefined,
					false,
					{ executionId: waiting.id, expectedStatus: 'waiting' },
				),
			).rejects.toThrow('Failed to save the lease of an in-process run');

			await expect(
				Container.get(ExecutionRepository).findOneBy({ id: waiting.id }),
			).resolves.toMatchObject({ status: 'error' });
			expect(seen).toEqual([]);
			expect(activeExecutions.has(waiting.id)).toBe(false);
			expect(redis.size).toBe(0);
		});
	});
});
