import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { mintIdentityToken, SharedSecretIdentityVerifier } from '../../auth';
import {
	createDataSource,
	createStores,
	WorkflowExecution,
	WorkflowStepExecution,
	WorkflowStepRound,
} from '../../database';
import { generateId } from '../../database/generate-id';
import type { IStepExecutor, StepExecutionRequest, StepExecutionResult } from '../../dependencies';
import type { WorkflowGraph } from '../../graph';
import {
	LifecycleEventPublisherFactory,
	noopLifecycleEventPublisher,
} from '../../lifecycle-events';
import type {
	LifecycleEventCallback,
	LifecycleEvent,
	LifecycleEventSubscription,
} from '../../lifecycle-events';
import {
	createInMemoryWorkQueueFactory,
	InMemoryWorkQueue,
	type OrchestrationMessage,
	type StepMessage,
} from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime } from '../../runtime';
import type { ActionsDeclaration, SeededSteps, TriggerOutputs } from '../execution.types';
import { RoundRecordedHandler } from '../round-recorded-handler';
import type { StartExecutionResult, StartExecutionService } from '../start-execution.service';
import { StepReadyHandler } from '../step-ready-handler';

const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'Webhook', type: 'trigger' },
		{ id: 'node-a', name: 'A', type: 'v1-node' },
	],
	edges: [{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 }],
};

const secret = 'a'.repeat(32);

/** A deadline wait that the sweep fires soon, but well after the suspension has finished. */
function soonWait() {
	return {
		resumeAt: new Date(Date.now() + 500).toISOString(),
		outputsAtDeadline: [[{ json: { passed: 'through' } }]],
	};
}

const executionWaits = (events: LifecycleEvent[]) =>
	events.filter(({ type }) => type === 'execution:waiting');

type Concurrency = { step: number; orchestration: number };

/** Cases with parallel branches or sub-executions run at both limits. */
const concurrencies: Concurrency[] = [
	{ step: 1, orchestration: 1 },
	{ step: 4, orchestration: 4 },
];

const authHeader = () => ({
	authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
});

describe('step execution (integration)', () => {
	let container: StartedPostgreSqlContainer;
	let dataSource: DataSource;

	beforeAll(async () => {
		container = await new PostgreSqlContainer(postgresVersions.primary).start();
		dataSource = createDataSource(container.getConnectionUri());
		await dataSource.initialize();
		await dataSource.runMigrations();
	}, 120_000);

	afterAll(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
		if (container) await container.stop();
	});

	/**
	 * Runs a workflow through a real engine runtime. Resolves once the
	 * execution's outcome is recorded, which is after every step's own outcome is
	 * durable.
	 */
	async function runWorkflow(
		executor: IStepExecutor,
		triggerOutputs: TriggerOutputs,
		{
			workflowId = 'wf-1',
			graph: workflowGraph = graph,
			seededSteps,
			lifecycleEventCallback,
			waitSweepIntervalMs,
			concurrency,
			resolveOn = 'finish',
			finishCount = 1,
			acknowledgeCount = 1,
			lifecycleEventSubscription = { kind: 'all' },
		}: {
			/** `null` leaves the subscription out of the start request. */
			lifecycleEventSubscription?: LifecycleEventSubscription | null;
			workflowId?: string;
			graph?: WorkflowGraph;
			seededSteps?: SeededSteps;
			lifecycleEventCallback?: LifecycleEventCallback;
			waitSweepIntervalMs?: number;
			concurrency?: Concurrency;
			/**
			 * Which write means the engine has gone quiet. An execution that
			 * suspends and stays suspended never finishes, so those cases wait on
			 * the suspension instead — but a wait the sweep goes on to fire has to
			 * wait for the finish, or the runtime stops before the sweep runs.
			 */
			resolveOn?: 'finish' | 'suspend' | 'acknowledge';
			/** How many executions must finish first: a sub-execution finishes before its parent. */
			finishCount?: number;
			/**
			 * How many settled steps the orchestrator must have handled first, for
			 * `acknowledge`. A step that waits on a round never settles here.
			 */
			acknowledgeCount?: number;
		} = {},
	) {
		let done!: () => void;
		const finished = new Promise<void>((resolve) => (done = resolve));
		// stop() flushes, so every event is delivered by the time this returns.
		const events: LifecycleEvent[] = [];

		const runtime = createEngineRuntime({
			dataSource,
			admittance: new AllowAllAdmittance(),
			identityVerifier: new SharedSecretIdentityVerifier(secret),
			responseSender: noopExecutionResponseSender,
			waitSweepIntervalMs,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			concurrency,
			// The spies below sit on the wrappers, so a handler that bypasses them never resolves the run.
			instrumentation: {
				wrapStores: (stores) => ({
					executionStore: Object.create(stores.executionStore),
					stepStore: Object.create(stores.stepStore),
					executionViewStore: Object.create(stores.executionViewStore),
					stepJournalStore: stores.stepJournalStore,
				}),
			},
			// also how the test reaches the stores the runtime owns
			externalDependencies: ({ executionStore, stepStore }) => {
				const finishExecution = executionStore.finishExecution.bind(executionStore);
				let finished = 0;
				vi.spyOn(executionStore, 'finishExecution').mockImplementation(async (id, status) => {
					const recorded = await finishExecution(id, status);
					if (resolveOn === 'finish' && recorded && ++finished === finishCount) done();
					return recorded;
				});
				const suspendStep = stepStore.suspendStep.bind(stepStore);
				vi.spyOn(stepStore, 'suspendStep').mockImplementation(async (id, attempt, wait) => {
					const recorded = await suspendStep(id, attempt, wait);
					if (resolveOn === 'suspend') done();
					return recorded;
				});
				const acknowledgeSettledStep = stepStore.acknowledgeSettledStep.bind(stepStore);
				let acknowledged = 0;
				vi.spyOn(stepStore, 'acknowledgeSettledStep').mockImplementation(async (id) => {
					await acknowledgeSettledStep(id);
					if (resolveOn === 'acknowledge' && ++acknowledged === acknowledgeCount) done();
				});
				return {
					v1StepExecutor: executor,
					lifecycleEventCallback: async (batch, signal) => {
						events.push(...batch);
						await lifecycleEventCallback?.(batch, signal);
					},
				};
			},
		});
		runtime.start();

		const response = await request(runtime.app)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send({
				workflowId,
				graph: workflowGraph,
				workflow: {},
				triggerOutputs,
				seededSteps,
				executionId: generateId(),
				callerContext: { hostMode: 'trigger' },
				lifecycleEventSubscription: lifecycleEventSubscription ?? undefined,
			})
			.expect(201);
		const { executionId } = response.body as StartExecutionResult;
		await finished;

		await runtime.stop();

		const execution = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: executionId } });
		const steps = await dataSource
			.getRepository(WorkflowStepExecution)
			.find({ where: { executionId } });
		return { executionId, execution, steps, events };
	}

	it('runs a queued step and persists its outputs', async () => {
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				return { outputs: [[{ json: { greeting: 'hi' } }]] };
			},
		};

		const { executionId, execution, steps, events } = await runWorkflow(executor, [
			{ body: { name: 'ada' } },
		]);
		const step = steps.find(({ nodeId }) => nodeId === 'node-a');

		// Covers both emit points, their order, and delivery.
		expect(events.map(({ type }) => type)).toEqual([
			'execution:started',
			'step:started',
			'step:completed',
			'execution:completed',
		]);
		expect(events[0]).toEqual({
			type: 'execution:started',
			executionId,
			workflowId: 'wf-1',
			mode: 'production',
			hostMode: 'trigger',
			at: expect.any(String) as string,
		});
		// The ids are the ones a consumer would re-query the data plane with.
		expect(events[2]).toEqual({
			type: 'step:completed',
			executionId,
			stepId: step?.id,
			nodeId: 'node-a',
			nodeName: 'A',
			iteration: 0,
			outputs: [[{ json: { greeting: 'hi' } }]],
			at: expect.any(String) as string,
		});

		expect(execution.status).toBe('completed');
		expect(execution.finishedAt).toBeInstanceOf(Date);
		expect(step?.status).toBe('completed');
		expect(step?.outputs).toEqual([[{ json: { greeting: 'hi' } }]]);
		expect(step?.error).toBeNull();

		// the trigger payload reaches the executor as the step's input slot 0
		expect(requests).toHaveLength(1);
		expect(requests[0].inputs).toEqual([{ body: { name: 'ada' } }]);
		expect(requests[0].node.id).toBe('node-a');
		expect(requests[0].context).toEqual({
			executionId,
			stepId: step?.id,
			workflowId: 'wf-1',
			mode: 'production',
			iteration: 0,
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'none' },
		});
	});

	it.each([
		['leaves the subscription out', null],
		['subscribes to none', { kind: 'none' as const }],
	])('announces nothing when the caller %s', async (_name, lifecycleEventSubscription) => {
		const executor: IStepExecutor = {
			execute: async () => {
				await Promise.resolve();
				return { outputs: [[{ json: { greeting: 'hi' } }]] };
			},
		};

		const { execution, events } = await runWorkflow(executor, [{}], { lifecycleEventSubscription });

		expect(execution.status).toBe('completed');
		expect(events).toEqual([]);
	});

	it('records the error when a step throws', async () => {
		const executor: IStepExecutor = {
			execute: async () => {
				await Promise.resolve();
				throw new TypeError('credentials missing');
			},
		};

		const { execution, steps, events } = await runWorkflow(executor, [{}]);
		const step = steps.find(({ nodeId }) => nodeId === 'node-a');

		expect(events.map(({ type }) => type)).toEqual([
			'execution:started',
			'step:started',
			'step:failed',
			'execution:failed',
		]);

		// the failure is terminal for the execution too
		expect(execution.status).toBe('failed');
		expect(execution.finishedAt).toBeInstanceOf(Date);
		expect(step?.status).toBe('failed');
		expect(step?.error).toEqual({
			name: 'TypeError',
			message: 'credentials missing',
			// the stack survives the round trip through jsonb
			stack: expect.stringContaining('TypeError: credentials missing') as string,
		});
		expect(step?.outputs).toBeNull();
	});

	it('suspends a step that declares a wait, and reports the execution as waiting', async () => {
		const waitGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-b', outputIndex: 0, inputIndex: 0 },
			],
		};
		// far future, so no sweep in a later case can fire this leftover row
		const wait = {
			resumeAt: '2099-01-01T00:00:00.000Z',
			outputsAtDeadline: [[{ json: { passed: 'through' } }]],
		};
		const executor: IStepExecutor = {
			execute: async () => {
				await Promise.resolve();
				return { wait };
			},
		};

		const { executionId, execution, steps, events } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-wait',
			graph: waitGraph,
			resolveOn: 'suspend',
		});

		// nothing settled the step, so the execution has no outcome to record
		expect(execution.status).toBe('waiting');
		expect(execution.finishedAt).toBeNull();
		expect(events.map(({ type }) => type)).toEqual([
			'execution:started',
			'step:started',
			'step:waiting',
			'execution:waiting',
		]);
		expect(events[3]).toEqual({
			type: 'execution:waiting',
			executionId,
			workflowId: 'wf-wait',
			at: execution.updatedAt.toISOString(),
			awaitsRequest: false,
			lastDeadline: wait.resumeAt,
		});

		const waiting = steps.find(({ nodeId }) => nodeId === 'node-a');
		expect(waiting?.status).toBe('waiting');
		expect(waiting?.waitDeclaration).toEqual(wait);
		expect(waiting?.waitTill).toEqual(new Date(wait.resumeAt));
		expect(waiting?.outputs).toBeNull();
	});

	it('fires a due wait, resumes the step and runs the execution to the end', async () => {
		const waitGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-b', outputIndex: 0, inputIndex: 0 },
			],
		};
		const wait = soonWait();
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				return request.node.id === 'node-a'
					? { wait }
					: { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { execution, steps, events } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-wait-fires',
			graph: waitGraph,
			waitSweepIntervalMs: 20,
		});

		expect(execution.status).toBe('completed');
		// The subscription is read from the row, so it still applies after the resume.
		expect(events.map(({ type }) => type)).toEqual([
			'execution:started',
			'step:started',
			'step:waiting',
			'execution:waiting',
			'step:started',
			'step:completed',
			'step:started',
			'step:completed',
			'execution:completed',
		]);
		expect(execution.finishedAt).toBeInstanceOf(Date);

		const nodeA = steps.find(({ nodeId }) => nodeId === 'node-a');
		expect(nodeA?.status).toBe('completed');
		expect(nodeA?.resumeCause).toEqual({ kind: 'deadline' });
		// the declaration's captured outputs are what the step emitted
		expect(nodeA?.outputs).toEqual(wait.outputsAtDeadline);

		// node-a ran once, to declare the wait — the deadline resume did not run it
		// again, and its captured outputs became node-b's input
		expect(requests.map(({ node }) => node.id)).toEqual(['node-a', 'node-b']);
		expect(requests[1].inputs).toEqual([[{ json: { passed: 'through' } }]]);
		expect(steps.find(({ nodeId }) => nodeId === 'node-b')?.status).toBe('completed');
	});

	it('announces each new wait of an execution that waits, resumes and waits again', async () => {
		const chainGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-b', outputIndex: 0, inputIndex: 0 },
			],
		};
		const executor: IStepExecutor = {
			execute: async (request) => {
				if (request.node.id === 'node-b') {
					// A resume leaves the status `waiting`. The settlement of A makes it `running`.
					await vi.waitFor(async () => {
						const execution = await dataSource
							.getRepository(WorkflowExecution)
							.findOneOrFail({ where: { id: request.context.executionId } });
						expect(execution.status).toBe('running');
					});
				}
				return { wait: soonWait() };
			},
		};

		const { events } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-wait-twice',
			graph: chainGraph,
			waitSweepIntervalMs: 20,
		});

		expect(events.map(({ type }) => type)).toEqual([
			'execution:started',
			'step:started',
			'step:waiting',
			'execution:waiting',
			'step:started',
			'step:completed',
			'step:started',
			'step:waiting',
			'execution:waiting',
			'step:started',
			'step:completed',
			'execution:completed',
		]);
	});

	it.each(concurrencies)(
		'announces the wait when a parallel branch settles after the other branch suspended (concurrency $step)',
		announcesWaitFromSettlement,
	);
	async function announcesWaitFromSettlement(concurrency: Concurrency) {
		const forkGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'trigger', to: 'node-b', outputIndex: 0, inputIndex: 0 },
			],
		};
		const executor: IStepExecutor = {
			execute: async (request) => {
				await Promise.resolve();
				if (request.node.id === 'node-a') return { wait: soonWait() };
				await vi.waitFor(async () => {
					const nodeA = await dataSource.getRepository(WorkflowStepExecution).findOne({
						where: { executionId: request.context.executionId, nodeId: 'node-a' },
					});
					expect(nodeA?.status).toBe('waiting');
				});
				return { outputs: [[{ json: { ran: 'node-b' } }]] };
			},
		};

		const { events } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-wait-fork',
			concurrency,
			graph: forkGraph,
			waitSweepIntervalMs: 20,
		});

		// B ran while A suspended, so only the settlement of B leaves nothing that can run.
		const types = events.map(({ type }) => type);
		expect(executionWaits(events)).toHaveLength(1);
		expect(types.indexOf('execution:waiting')).toBe(types.indexOf('step:completed') + 1);
		expect(types.at(-1)).toBe('execution:completed');
	}

	it.each(concurrencies)(
		'cancels a waiting step when a sibling branch fails (concurrency $step)',
		cancelsWaitingStepWhenSiblingFails,
	);
	async function cancelsWaitingStepWhenSiblingFails(concurrency: Concurrency) {
		// The trigger fans out. A suspends, then B throws, which fails the whole
		// execution. A must not survive as a live row: nothing would ever resume a
		// request-only wait, and the sweep would run a deadline wait inside a
		// failed execution.
		const forkGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'trigger', to: 'node-b', outputIndex: 0, inputIndex: 0 },
			],
		};
		// far future, so no sweep in another case can fire this row if the
		// cancellation regresses
		const wait = {
			resumeAt: '2099-01-01T00:00:00.000Z',
			outputsAtDeadline: [[{ json: { passed: 'through' } }]],
		};
		const executor: IStepExecutor = {
			execute: async (request) => {
				await Promise.resolve();
				if (request.node.id === 'node-a') return { wait };
				await vi.waitFor(
					async () => {
						const nodeA = await dataSource.getRepository(WorkflowStepExecution).findOne({
							where: { executionId: request.context.executionId, nodeId: 'node-a' },
						});
						expect(nodeA?.status).toBe('waiting');
					},
					{ timeout: 5_000 },
				);
				throw new Error('node blew up');
			},
		};

		const { execution, steps } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-wait-cancelled',
			concurrency,
			graph: forkGraph,
		});

		expect(execution.status).toBe('failed');
		expect(steps.find(({ nodeId }) => nodeId === 'node-b')?.status).toBe('failed');
		expect(steps.find(({ nodeId }) => nodeId === 'node-b')?.error).toMatchObject({
			message: 'node blew up',
		});

		const waiting = steps.find(({ nodeId }) => nodeId === 'node-a');
		expect(waiting?.status).toBe('cancelled');
		// the declaration stays on the row as a record of what it was waiting for
		expect(waiting?.waitDeclaration).toEqual(wait);
	}

	it('runs the execution to completion even when every status batch is refused', async () => {
		// A host that cannot be reached costs freshness, never correctness.
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const executor: IStepExecutor = {
			execute: async () => {
				await Promise.resolve();
				return { outputs: [[{ json: { greeting: 'hi' } }]] };
			},
		};

		const { execution, steps } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-refused',
			lifecycleEventCallback: async () => {
				await Promise.reject(new Error('control plane down'));
			},
		});

		expect(execution.status).toBe('completed');
		expect(execution.finishedAt).toBeInstanceOf(Date);
		expect(steps.find(({ nodeId }) => nodeId === 'node-a')?.outputs).toEqual([
			[{ json: { greeting: 'hi' } }],
		]);
	});

	it('runs a chain of steps, feeding each output forward, and finishes the execution', async () => {
		const chainGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-b', outputIndex: 0, inputIndex: 0 },
			],
		};
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { execution } = await runWorkflow(executor, [{ body: { name: 'ada' } }], {
			workflowId: 'wf-chain',
			graph: chainGraph,
		});

		// both nodes ran, in order, each on what came before it: node-a on the
		// trigger's payload slot, node-b on node-a's output slot 0
		expect(requests.map(({ node }) => node.id)).toEqual(['node-a', 'node-b']);
		expect(requests[0].inputs).toEqual([{ body: { name: 'ada' } }]);
		expect(requests[1].inputs).toEqual([[{ json: { ran: 'node-a' } }]]);

		expect(execution.status).toBe('completed');
		expect(execution.finishedAt).toBeInstanceOf(Date);
	});

	it('records a seeded node with its outputs when the run reaches it, and runs what follows on them', async () => {
		const chainGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-b', outputIndex: 0, inputIndex: 0 },
			],
		};
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { execution, steps } = await runWorkflow(executor, [[{ json: {} }]], {
			workflowId: 'wf-seeded',
			graph: chainGraph,
			seededSteps: { 'node-a': [[[{ json: { reused: true } }]]] },
		});

		// Only B ran, on A's seeded outputs.
		expect(requests.map(({ node }) => node.id)).toEqual(['node-b']);
		expect(requests[0].inputs).toEqual([[{ json: { reused: true } }]]);
		expect(execution.status).toBe('completed');
		const a = steps.find((step) => step.nodeId === 'node-a');
		expect(a).toMatchObject({ status: 'completed', outputs: [[{ json: { reused: true } }]] });
	});

	it('reaches a seeded node only once everything before it has settled', async () => {
		// trigger -> A -> B (seeded) -> C: C must not run before A, even though
		// B's outputs are known from the start.
		const chainGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
				{ id: 'node-c', name: 'C', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-b', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-b', to: 'node-c', outputIndex: 0, inputIndex: 0 },
			],
		};
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { execution, steps } = await runWorkflow(executor, [[{ json: {} }]], {
			workflowId: 'wf-seeded-order',
			graph: chainGraph,
			seededSteps: { 'node-b': [[[{ json: { seeded: true } }]]] },
		});

		expect(requests.map(({ node }) => node.id)).toEqual(['node-a', 'node-c']);
		expect(requests[1].inputs).toEqual([[{ json: { seeded: true } }]]);
		expect(execution.status).toBe('completed');
		// B's row was written when the run reached it, after A settled.
		const a = steps.find((step) => step.nodeId === 'node-a');
		const b = steps.find((step) => step.nodeId === 'node-b');
		expect(b?.status).toBe('completed');
		expect(b!.createdAt.getTime()).toBeGreaterThanOrEqual(a!.updatedAt.getTime());
	});

	it('runs what follows a loop seeded whole, and none of the loop itself', async () => {
		// trigger -> loop(batch) -> x -> loop (back-edge); loop's done slot -> d
		const loopGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'loop', name: 'Loop', type: 'batch', config: { batchSize: 1 } },
				{ id: 'x', name: 'X', type: 'v1-node' },
				{ id: 'd', name: 'D', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'loop', outputIndex: 0, inputIndex: 0 },
				{ from: 'loop', to: 'x', outputIndex: 1, inputIndex: 0 },
				{ from: 'x', to: 'loop', outputIndex: 0, inputIndex: 0, isBackEdge: true },
				{ from: 'loop', to: 'd', outputIndex: 0, inputIndex: 0 },
			],
		};
		// Two passes over two items, then the done pass carrying what came back.
		const seededSteps: SeededSteps = {
			loop: [
				[null, [{ json: { item: 1 } }]],
				[null, [{ json: { item: 2 } }]],
				[[{ json: { x: 1 } }, { json: { x: 2 } }], null],
			],
			x: [[[{ json: { x: 1 } }]], [[{ json: { x: 2 } }]]],
		};
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { execution, steps } = await runWorkflow(
			executor,
			[[{ json: { item: 1 } }, { json: { item: 2 } }]],
			{
				workflowId: 'wf-seeded-loop',
				graph: loopGraph,
				seededSteps,
			},
		);

		// Only d ran, on the done pass the caller supplied.
		expect(requests.map(({ node }) => node.id)).toEqual(['d']);
		expect(requests[0].inputs).toEqual([[{ json: { x: 1 } }, { json: { x: 2 } }]]);

		expect(execution.status).toBe('completed');
		// The seeded rows are the loop's complete ledger: no pass was planned again.
		const rows = steps.map(({ nodeId, iteration, status }) => ({ nodeId, iteration, status }));
		expect(rows).toEqual(
			expect.arrayContaining([
				{ nodeId: 'loop', iteration: 0, status: 'completed' },
				{ nodeId: 'loop', iteration: 1, status: 'completed' },
				{ nodeId: 'loop', iteration: 2, status: 'completed' },
				{ nodeId: 'x', iteration: 0, status: 'completed' },
				{ nodeId: 'x', iteration: 1, status: 'completed' },
				{ nodeId: 'd', iteration: 0, status: 'completed' },
			]),
		);
		expect(rows).toHaveLength(7);
	});

	it.each(concurrencies)(
		'runs a fan-in once, with each input slot fed by its branch (concurrency $step)',
		runsFanInOnce,
	);
	async function runsFanInOnce(concurrency: Concurrency) {
		const diamondGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
				{ id: 'node-m', name: 'M', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'trigger', to: 'node-b', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-m', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-b', to: 'node-m', outputIndex: 0, inputIndex: 1 },
			],
		};
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { execution } = await runWorkflow(executor, [{ body: { name: 'ada' } }], {
			workflowId: 'wf-diamond',
			concurrency,
			graph: diamondGraph,
		});

		// the merge ran exactly once, after both branches, one slot per branch
		const merge = requests.filter(({ node }) => node.id === 'node-m');
		expect(merge).toHaveLength(1);
		expect(merge[0].inputs).toEqual([[{ json: { ran: 'node-a' } }], [{ json: { ran: 'node-b' } }]]);

		expect(execution.status).toBe('completed');
		expect(execution.finishedAt).toBeInstanceOf(Date);
	}

	it.each(concurrencies)(
		'settles a conditional diamond: dead chain skipped, merge runs on the live side (concurrency $step)',
		settlesConditionalDiamond,
	);
	async function settlesConditionalDiamond(concurrency: Concurrency) {
		// trigger -> if -> {a (out 0), b (out 1) -> c} -> m: the not-taken branch is
		// two nodes long, so its skips must cascade through the event loop
		// before the merge can settle and the execution can finish.
		const branchingGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'node-if', name: 'If', type: 'v1-node' },
				{ id: 'node-a', name: 'A', type: 'v1-node' },
				{ id: 'node-b', name: 'B', type: 'v1-node' },
				{ id: 'node-c', name: 'C', type: 'v1-node' },
				{ id: 'node-m', name: 'M', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'node-if', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-if', to: 'node-a', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-if', to: 'node-b', outputIndex: 1, inputIndex: 0 },
				{ from: 'node-b', to: 'node-c', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-a', to: 'node-m', outputIndex: 0, inputIndex: 0 },
				{ from: 'node-c', to: 'node-m', outputIndex: 0, inputIndex: 1 },
			],
		};
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				if (request.node.id === 'node-if') {
					// everything went down the taken branch; output slot 1 is dead
					return { outputs: [[{ json: { taken: true } }], null] };
				}
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { execution, steps } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-branch',
			concurrency,
			graph: branchingGraph,
		});

		// the dead branch never ran a node
		expect(requests.map(({ node }) => node.id).sort()).toEqual(['node-a', 'node-if', 'node-m']);

		// the merge ran once, on the live slot, with the dead slot explicitly null
		const merge = requests.filter(({ node }) => node.id === 'node-m');
		expect(merge).toHaveLength(1);
		expect(merge[0].inputs).toEqual([[{ json: { ran: 'node-a' } }], null]);

		// every reachable node settled, with exactly one row each
		expect(steps.map(({ nodeId, status }) => [nodeId, status]).sort()).toEqual([
			['node-a', 'completed'],
			['node-b', 'skipped'],
			['node-c', 'skipped'],
			['node-if', 'completed'],
			['node-m', 'completed'],
			['trigger', 'completed'],
		]);
		expect(steps.find(({ nodeId }) => nodeId === 'node-b')?.outputs).toBeNull();

		expect(execution.status).toBe('completed');
		expect(execution.finishedAt).toBeInstanceOf(Date);
	}

	it.each(concurrencies)(
		'starts an awaited sub-execution from a step result and resumes the step with the sub-execution result (concurrency $step)',
		resumesStepWithAwaitedSubExecutionResult,
	);
	async function resumesStepWithAwaitedSubExecutionResult(concurrency: Concurrency) {
		const parentGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'call', name: 'Call', type: 'v1-node' },
				{ id: 'after', name: 'After', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'call', outputIndex: 0, inputIndex: 0 },
				{ from: 'call', to: 'after', outputIndex: 0, inputIndex: 0 },
			],
		};
		const subWorkflowGraph: WorkflowGraph = {
			nodes: [
				{ id: 'sub-trigger', name: 'When Executed by Another Workflow', type: 'trigger' },
				{ id: 'x', name: 'X', type: 'v1-node' },
			],
			edges: [{ from: 'sub-trigger', to: 'x', outputIndex: 0, inputIndex: 0 }],
		};
		const subExecutionId = generateId();
		const subExecutionResult = [{ nodeId: 'x', iteration: 0, outputs: [[{ json: { ran: 'x' } }]] }];
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				if (request.node.id === 'call' && !request.resume) {
					return {
						subExecution: {
							executionId: subExecutionId,
							workflowId: 'wf-sub',
							graph: subWorkflowGraph,
							workflow: { id: 'wf-sub' },
							triggerOutputs: [[{ json: { in: 1 } }]],
							awaited: true,
						},
					};
				}
				if (request.node.id === 'call') {
					const result = request.resume?.status === 'completed' ? request.resume.result : null;
					return { outputs: [[{ json: { subExecutionResult: result } }]] };
				}
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { executionId, execution, steps, events } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-parent',
			concurrency,
			graph: parentGraph,
			finishCount: 2,
		});

		expect(execution.status).toBe('completed');
		// The sub-execution has no subscription, so every event is the parent's.
		expect(executionWaits(events)).toEqual([
			{
				type: 'execution:waiting',
				executionId,
				workflowId: 'wf-parent',
				at: expect.any(String) as string,
				awaitsRequest: false,
			},
		]);
		const call = steps.find(({ nodeId }) => nodeId === 'call');
		expect(call?.status).toBe('completed');
		expect(call?.waitDeclaration).toEqual({
			subExecutionId,
		});
		expect(call?.resumeCause).toEqual({
			kind: 'subExecution',
			executionId: subExecutionId,
			status: 'completed',
			result: subExecutionResult,
		});
		expect(call?.outputs).toEqual([[{ json: { subExecutionResult } }]]);
		expect(steps.find(({ nodeId }) => nodeId === 'after')?.status).toBe('completed');

		// The sub-execution ran as its own execution, linked to the step that waited for it.
		const subExecution = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: subExecutionId } });
		expect(subExecution.status).toBe('completed');
		expect(subExecution.parentExecutionId).toBe(executionId);
		expect(subExecution.parentStepId).toBe(call?.id);
		expect(subExecution.parentAwaited).toBe(true);
		expect(subExecution.mode).toBe('production');
		expect(subExecution.callerContext).toEqual({ hostMode: 'trigger' });
		expect(subExecution.triggerOutputs).toEqual([[{ json: { in: 1 } }]]);

		// `call` ran twice: once to ask for the sub-execution, once with its result.
		const callRuns = requests.filter(({ node }) => node.id === 'call');
		expect(callRuns).toHaveLength(2);
		expect(callRuns[0].resume).toBeUndefined();
		expect(callRuns[1].resume?.kind).toBe('subExecution');
		expect(callRuns[1].inputs).toEqual([{}]);
		// What `call` emitted on the resume is what `after` read.
		const afterRun = requests.find(({ node }) => node.id === 'after');
		expect(afterRun?.inputs).toEqual([[{ json: { subExecutionResult } }]]);
	}

	it.each(concurrencies)(
		'fails the parent step with the sub-execution error when an awaited sub-execution fails (concurrency $step)',
		failsParentStepWithSubExecutionError,
	);
	async function failsParentStepWithSubExecutionError(concurrency: Concurrency) {
		const parentGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'call', name: 'Call', type: 'v1-node' },
			],
			edges: [{ from: 'trigger', to: 'call', outputIndex: 0, inputIndex: 0 }],
		};
		const subWorkflowGraph: WorkflowGraph = {
			nodes: [
				{ id: 'sub-trigger', name: 'When Executed by Another Workflow', type: 'trigger' },
				{ id: 'x', name: 'X', type: 'v1-node' },
			],
			edges: [{ from: 'sub-trigger', to: 'x', outputIndex: 0, inputIndex: 0 }],
		};
		const subExecutionId = generateId();
		const executor: IStepExecutor = {
			execute: async (request) => {
				await Promise.resolve();
				if (request.node.id === 'x') throw new TypeError('sub-execution boom');
				if (request.resume?.status === 'failed') {
					throw new Error(`sub-workflow failed: ${request.resume.error.message}`);
				}
				return {
					subExecution: {
						executionId: subExecutionId,
						workflowId: 'wf-sub',
						graph: subWorkflowGraph,
						workflow: { id: 'wf-sub' },
						triggerOutputs: [[{ json: { in: 1 } }]],
						awaited: true,
					},
				};
			},
		};

		const { execution, steps } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-parent-fails',
			concurrency,
			graph: parentGraph,
			finishCount: 2,
		});

		expect(execution.status).toBe('failed');
		const call = steps.find(({ nodeId }) => nodeId === 'call');
		expect(call?.status).toBe('failed');
		expect(call?.resumeCause).toEqual({
			kind: 'subExecution',
			executionId: subExecutionId,
			status: 'failed',
			error: expect.objectContaining({ name: 'TypeError', message: 'sub-execution boom' }),
		});
		expect(call?.error).toMatchObject({ message: 'sub-workflow failed: sub-execution boom' });

		const subExecution = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: subExecutionId } });
		expect(subExecution.status).toBe('failed');
	}

	it.each(concurrencies)(
		'starts a detached sub-execution from a completed step and does not wait for it (concurrency $step)',
		startsDetachedSubExecution,
	);
	async function startsDetachedSubExecution(concurrency: Concurrency) {
		const parentGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'fire', name: 'Fire', type: 'v1-node' },
				{ id: 'after', name: 'After', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'fire', outputIndex: 0, inputIndex: 0 },
				{ from: 'fire', to: 'after', outputIndex: 0, inputIndex: 0 },
			],
		};
		const subWorkflowGraph: WorkflowGraph = {
			nodes: [
				{ id: 'sub-trigger', name: 'When Executed by Another Workflow', type: 'trigger' },
				{ id: 'x', name: 'X', type: 'v1-node' },
			],
			edges: [{ from: 'sub-trigger', to: 'x', outputIndex: 0, inputIndex: 0 }],
		};
		const subExecutionId = generateId();
		const requests: StepExecutionRequest[] = [];
		const executor: IStepExecutor = {
			execute: async (request) => {
				requests.push(request);
				await Promise.resolve();
				if (request.node.id === 'fire') {
					return {
						subExecution: {
							executionId: subExecutionId,
							workflowId: 'wf-sub',
							graph: subWorkflowGraph,
							workflow: { id: 'wf-sub' },
							triggerOutputs: [[{ json: { in: 1 } }]],
							awaited: false,
							outputs: [[{ json: { startedSubExecution: subExecutionId } }]],
						},
					};
				}
				return { outputs: [[{ json: { ran: request.node.id } }]] };
			},
		};

		const { executionId, execution, steps } = await runWorkflow(executor, [{}], {
			workflowId: 'wf-parent-detached',
			concurrency,
			graph: parentGraph,
			finishCount: 2,
		});

		expect(execution.status).toBe('completed');
		const fire = steps.find(({ nodeId }) => nodeId === 'fire');
		expect(fire?.status).toBe('completed');
		expect(fire?.waitDeclaration).toBeNull();
		expect(fire?.resumeCause).toBeNull();
		expect(fire?.outputs).toEqual([[{ json: { startedSubExecution: subExecutionId } }]]);

		const subExecution = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: subExecutionId } });
		expect(subExecution.status).toBe('completed');
		expect(subExecution.parentExecutionId).toBe(executionId);
		expect(subExecution.parentStepId).toBe(fire?.id);
		expect(subExecution.parentAwaited).toBe(false);

		// `fire` ran once: nothing resumed it.
		expect(requests.filter(({ node }) => node.id === 'fire')).toHaveLength(1);
	}

	it.each(concurrencies)(
		'creates and runs the spawned steps of a round, which settle without planning graph successors (concurrency $step/$orchestration)',
		async (concurrency) => {
			/** `node-a` declares the actions. `tool-a` has a graph successor, which must not run. */
			const agentGraph: WorkflowGraph = {
				nodes: [
					...graph.nodes,
					{ id: 'tool-a', name: 'Tool A', type: 'v1-node' },
					{ id: 'tool-b', name: 'Tool B', type: 'v1-node' },
					{ id: 'after-tool', name: 'After Tool', type: 'v1-node' },
				],
				edges: [
					...graph.edges,
					{ from: 'tool-a', to: 'after-tool', outputIndex: 0, inputIndex: 0 },
				],
			};
			const round: ActionsDeclaration = {
				actions: [
					{ nodeId: 'tool-a', inputs: { kind: 'raw', value: [[{ json: { q: 1 } }]] }, metadata: 1 },
					{ nodeId: 'tool-b', inputs: { kind: 'raw', value: [null] }, metadata: { id: 'b' } },
				],
				payload: { messages: ['hi'] },
			};
			const requests: StepExecutionRequest[] = [];
			const executor: IStepExecutor = {
				execute: async (request) => {
					requests.push(request);
					await Promise.resolve();
					if (request.node.id === 'node-a') return { actions: round };
					if (request.node.id === 'tool-a') return { outputs: [[{ json: { answer: 42 } }]] };
					throw new Error('tool-b broke');
				},
			};

			// The trigger and the two spawned steps settle. `node-a` stays waiting.
			const { executionId, execution, steps, events } = await runWorkflow(executor, [{}], {
				graph: agentGraph,
				concurrency,
				resolveOn: 'acknowledge',
				acknowledgeCount: 3,
			});

			const declaring = steps.find(({ nodeId }) => nodeId === 'node-a');
			expect(declaring?.status).toBe('waiting');
			expect(declaring?.waitDeclaration).toEqual({ round: 0 });

			const spawned = steps
				.filter(({ kind }) => kind === 'spawned')
				.sort((x, y) => (x.position ?? 0) - (y.position ?? 0));
			expect(spawned).toEqual([
				expect.objectContaining({
					nodeId: 'tool-a',
					iteration: 0,
					declaringStepId: declaring?.id,
					round: 0,
					position: 0,
					status: 'completed',
					outputs: [[{ json: { answer: 42 } }]],
				}),
				expect.objectContaining({
					nodeId: 'tool-b',
					iteration: 0,
					declaringStepId: declaring?.id,
					round: 0,
					position: 1,
					status: 'failed',
					error: expect.objectContaining({ message: 'tool-b broke' }) as unknown,
				}),
			]);

			// Each spawned step ran once, with the inputs of its action.
			const toolRequests = requests.filter(({ node }) => node.id !== 'node-a');
			expect(
				toolRequests
					.map(({ node, inputs, inputSources, context }) => ({
						nodeId: node.id,
						inputs,
						inputSources,
						stepId: context.stepId,
						iteration: context.iteration,
					}))
					.sort((x, y) => x.nodeId.localeCompare(y.nodeId)),
			).toEqual([
				{
					nodeId: 'tool-a',
					inputs: [[{ json: { q: 1 } }]],
					inputSources: [[]],
					stepId: spawned[0].id,
					iteration: 0,
				},
				{
					nodeId: 'tool-b',
					inputs: [null],
					inputSources: [[]],
					stepId: spawned[1].id,
					iteration: 0,
				},
			]);

			// No graph successor of a spawned step is planned, and the failure of one
			// does not fail the execution.
			expect(steps.map(({ nodeId }) => nodeId).sort()).toEqual([
				'node-a',
				'tool-a',
				'tool-b',
				'trigger',
			]);
			expect(execution.status).toBe('waiting');
			expect(execution.finishedAt).toBeNull();
			const types = events.map(({ type }) => type);
			expect(types).not.toContain('execution:failed');
			expect(types).not.toContain('execution:completed');
			expect(types.filter((type) => type === 'step:started')).toHaveLength(3);
			expect(types).toContain('step:completed');
			expect(types).toContain('step:failed');
			expect(types.filter((type) => type === 'execution:waiting')).toHaveLength(1);
			const rounds = await dataSource
				.getRepository(WorkflowStepRound)
				.find({ where: { executionId } });
			expect(rounds).toHaveLength(1);
		},
	);

	it.each([
		['a wait', { wait: { resumeBinding: 'execution' as const } }, 'a wait'],
		['an awaited sub-execution', { awaited: true as const }, 'a sub-execution'],
		['a detached sub-execution', { awaited: false as const, outputs: [] }, 'a sub-execution'],
	])('fails a step with a round that then declares %s', async (_, declaration, declared) => {
		const subExecutionId = generateId();
		const executor: IStepExecutor = {
			execute: async ({ context }) => {
				await dataSource.getRepository(WorkflowStepRound).insert({
					stepId: context.stepId,
					round: 0,
					executionId: context.executionId,
					actions: [],
					payload: {},
				});
				if ('wait' in declaration) return declaration;
				return {
					subExecution: {
						executionId: subExecutionId,
						workflowId: 'wf-sub',
						graph,
						workflow: {},
						...declaration,
					},
				};
			},
		};

		const { execution, steps } = await runWorkflow(executor, [{}]);

		expect(execution.status).toBe('failed');
		const step = steps.find(({ nodeId }) => nodeId === 'node-a');
		expect(step?.status).toBe('failed');
		expect(step?.error?.message).toContain(`declares ${declared} after it declared actions`);
		expect(
			await dataSource.getRepository(WorkflowExecution).findOne({ where: { id: subExecutionId } }),
		).toBeNull();
	});

	async function deliverStepReadyTwice(result: StepExecutionResult) {
		const { executionStore, stepStore, stepJournalStore } = createStores(dataSource);
		const execute = vi.fn().mockResolvedValue(result);
		const orchestrationQueue = new InMemoryWorkQueue<OrchestrationMessage>();
		const published: OrchestrationMessage[] = [];
		const publish = orchestrationQueue.publish.bind(orchestrationQueue);
		vi.spyOn(orchestrationQueue, 'publish').mockImplementation(async (message) => {
			published.push(message);
			await publish(message);
		});
		const events: LifecycleEvent[] = [];
		const handler = new StepReadyHandler(
			executionStore,
			stepStore,
			stepJournalStore,
			orchestrationQueue,
			{ v1StepExecutor: { execute } },
			new LifecycleEventPublisherFactory({
				publish: (event) => {
					events.push(event);
				},
				stop: async () => {},
			}),
			noopExecutionResponseSender,
			{ start: vi.fn() } as unknown as StartExecutionService,
		);

		const executionId = generateId();
		await executionStore.createExecution({
			id: executionId,
			workflowId: 'wf-2',
			status: 'running',
			mode: 'production',
			graph: {
				...graph,
				nodes: [
					...graph.nodes,
					{ id: 'tool-a', name: 'Tool A', type: 'v1-node' },
					{ id: 'tool-b', name: 'Tool B', type: 'v1-node' },
				],
				seeded: [],
			},
			workflow: {},
			triggerOutputs: null,
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'none' },
			lifecycleEventSubscription: { kind: 'all' },
			parent: null,
			errorSource: null,
			resolveErrorWorkflowOnFailure: false,
		});
		const created = await stepStore.createGraphSteps(executionId, [
			// completed steps always carry outputs, as the start handler writes them
			{ nodeId: 'trigger', iteration: 0, status: 'completed', outputs: [{}] },
			{ nodeId: 'node-a', iteration: 0, status: 'queued' },
		]);
		const stepId = created.find(({ nodeId }) => nodeId === 'node-a')!.id;

		// Delivered twice, both awaited — the CAS is what makes the second a no-op.
		const event = { type: 'step:ready', executionId, stepId } as const;
		await handler.handle(event);
		await handler.handle(event);

		expect(execute).toHaveBeenCalledTimes(1);
		const step = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id: stepId } });
		const execution = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: executionId } });
		const steps = await dataSource
			.getRepository(WorkflowStepExecution)
			.find({ where: { executionId } });
		return { executionId, step, execution, steps, published, events };
	}

	it('is idempotent across duplicate step:ready deliveries', async () => {
		const { step } = await deliverStepReadyTwice({ outputs: [[{ json: { n: 1 } }]] });

		expect(step.status).toBe('completed');
	});

	it.each<[string, ActionsDeclaration]>([
		[
			'two actions',
			{
				actions: [
					{ nodeId: 'tool-a', inputs: { kind: 'raw', value: [[{ json: { q: 1 } }]] }, metadata: 1 },
					{ nodeId: 'tool-b', inputs: { kind: 'raw', value: [null] }, metadata: { id: 'b' } },
				],
				payload: { messages: ['hi'] },
			},
		],
		['no actions', { actions: [], payload: 'empty' }],
	])(
		'writes round 0 with %s, sets the step waiting on it and only tells the orchestrator',
		async (_, round) => {
			const { executionId, step, execution, steps, published, events } =
				await deliverStepReadyTwice({ actions: round });

			// The step worker writes no spawned step and does not refresh the status.
			expect(execution.status).toBe('running');
			expect(step.status).toBe('waiting');
			expect(step.waitDeclaration).toEqual({ round: 0 });
			expect(step.waitTill).toBeNull();
			const rounds = await dataSource
				.getRepository(WorkflowStepRound)
				.find({ where: { executionId } });
			expect(rounds).toEqual([
				expect.objectContaining({
					stepId: step.id,
					round: 0,
					actions: round.actions,
					payload: round.payload,
				}),
			]);
			expect(steps.filter(({ kind }) => kind === 'spawned')).toEqual([]);
			expect(published).toEqual([{ type: 'round:recorded', executionId, stepId: step.id }]);
			expect(events.map(({ type }) => type)).toEqual(['step:started']);
		},
	);

	describe('the orchestrator handler of a recorded round', () => {
		const twoActions: ActionsDeclaration = {
			actions: [
				{ nodeId: 'tool-a', inputs: { kind: 'raw', value: [[{ json: { q: 1 } }]] }, metadata: 1 },
				{ nodeId: 'tool-b', inputs: { kind: 'raw', value: [null] }, metadata: { id: 'b' } },
			],
			payload: { messages: ['hi'] },
		};

		function roundHandler() {
			const { executionStore, stepStore } = createStores(dataSource);
			const ready: StepMessage[] = [];
			const handler = new RoundRecordedHandler(
				executionStore,
				stepStore,
				{
					publish: async (message) => {
						ready.push(message);
					},
					size: async () => 0,
				},
				new LifecycleEventPublisherFactory(noopLifecycleEventPublisher),
			);
			return { handler, ready };
		}

		const loadSpawned = async (executionId: string) =>
			await dataSource
				.getRepository(WorkflowStepExecution)
				.find({ where: { executionId, kind: 'spawned' }, order: { position: 'ASC' } });

		it('creates one queued spawned step for each action, and nothing on a second run', async () => {
			const { executionId, step, published } = await deliverStepReadyTwice({
				actions: twoActions,
			});
			const [roundRecorded] = published;
			const { handler, ready } = roundHandler();

			await handler.handle({ type: 'round:recorded', executionId, stepId: step.id });

			const spawned = await loadSpawned(executionId);
			expect(spawned).toEqual([
				expect.objectContaining({
					nodeId: 'tool-a',
					iteration: 0,
					kind: 'spawned',
					declaringStepId: step.id,
					round: 0,
					position: 0,
					status: 'queued',
					outputs: null,
				}),
				expect.objectContaining({
					nodeId: 'tool-b',
					iteration: 0,
					kind: 'spawned',
					declaringStepId: step.id,
					round: 0,
					position: 1,
					status: 'queued',
					outputs: null,
				}),
			]);
			expect(spawned.every(({ staleAfter }) => staleAfter instanceof Date)).toBe(true);
			expect(ready).toEqual(
				spawned.map(({ id }) => ({ type: 'step:ready', executionId, stepId: id })),
			);
			// The new steps are runnable, so the refresh leaves the execution running.
			const execution = await dataSource
				.getRepository(WorkflowExecution)
				.findOneOrFail({ where: { id: executionId } });
			expect(execution.status).toBe('running');

			await handler.handle({ type: 'round:recorded', executionId, stepId: step.id });

			expect(await loadSpawned(executionId)).toHaveLength(2);
			expect(ready).toHaveLength(2);
			expect(roundRecorded).toEqual({ type: 'round:recorded', executionId, stepId: step.id });
		});

		it('sets the execution waiting when the round has no actions', async () => {
			const { executionId, step } = await deliverStepReadyTwice({
				actions: { actions: [], payload: 'empty' },
			});
			const { handler, ready } = roundHandler();

			await handler.handle({ type: 'round:recorded', executionId, stepId: step.id });

			expect(await loadSpawned(executionId)).toEqual([]);
			expect(ready).toEqual([]);
			const execution = await dataSource
				.getRepository(WorkflowExecution)
				.findOneOrFail({ where: { id: executionId } });
			expect(execution.status).toBe('waiting');
		});

		it.each(['completed', 'failed', 'cancelled'] as const)(
			'creates no spawned step in a %s execution',
			async (status) => {
				const { executionId, step } = await deliverStepReadyTwice({ actions: twoActions });
				await dataSource
					.getRepository(WorkflowExecution)
					.update({ id: executionId }, { status, finishedAt: new Date() });
				const { handler, ready } = roundHandler();

				await handler.handle({ type: 'round:recorded', executionId, stepId: step.id });

				expect(await loadSpawned(executionId)).toEqual([]);
				expect(ready).toEqual([]);
			},
		);
	});

	it('runs a step that declares actions once and writes one round across duplicate step:ready deliveries', async () => {
		const { step } = await deliverStepReadyTwice({ actions: { actions: [], payload: 'p' } });

		expect(step.status).toBe('waiting');
		const rounds = dataSource.getRepository(WorkflowStepRound);
		expect(await rounds.count({ where: { stepId: step.id } })).toBe(1);
	});
});
