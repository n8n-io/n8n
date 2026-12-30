import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { mintIdentityToken, SharedSecretIdentityVerifier } from '../../auth';
import { createDataSource, createStores } from '../../database';
import { WorkflowStepExecution, WorkflowStepRound } from '../../database/entities';
import { generateId } from '../../database/generate-id';
import type { IStepExecutor } from '../../dependencies';
import type { ActionsDeclaration, StartExecutionResult } from '../../execution';
import type { WorkflowGraph } from '../../graph';
import { createInMemoryWorkQueueFactory } from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime } from '../../runtime';
import { STALE_RUNNING_STEP_ERROR_NAME } from '../running-step-repair';

const staleness = { queuedMs: 60_000, runningStepMs: 50 };
const secret = 'a'.repeat(32);

const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'Webhook', type: 'trigger' },
		{ id: 'node-a', name: 'A', type: 'v1-node' },
	],
	edges: [{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 }],
};

/** The same graph, with node A marked as safe to run a second time. */
const idempotentGraph: WorkflowGraph = {
	...graph,
	nodes: graph.nodes.map((node) => (node.id === 'node-a' ? { ...node, idempotent: true } : node)),
};

describe('running step with no worker (integration)', () => {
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

	function createRuntime(executor: IStepExecutor, stepConcurrency = 1) {
		return createEngineRuntime({
			dataSource,
			admittance: new AllowAllAdmittance(),
			identityVerifier: new SharedSecretIdentityVerifier(secret),
			responseSender: noopExecutionResponseSender,
			staleness,
			reconciliationIntervalMs: 20,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			concurrency: { step: stepConcurrency },
			externalDependencies: () => ({ v1StepExecutor: executor }),
		});
	}

	async function waitForCompletion(executionId: string): Promise<void> {
		const { executionStore } = createStores(dataSource, staleness);
		await vi.waitFor(
			async () => expect(await executionStore.loadExecutionStatus(executionId)).toBe('completed'),
			{ timeout: 5_000, interval: 20 },
		);
	}

	async function waitForFailure(executionId: string): Promise<void> {
		const { executionStore } = createStores(dataSource, staleness);
		await vi.waitFor(
			async () => expect(await executionStore.loadExecutionStatus(executionId)).toBe('failed'),
			{ timeout: 5_000, interval: 20 },
		);
	}

	async function loadStepOfNodeA(executionId: string) {
		const { stepStore } = createStores(dataSource, staleness);
		const [step] = await stepStore.loadGraphStepsByNodeIds(executionId, ['node-a']);
		return step;
	}

	/**
	 * Creates an execution whose step of node A is `running` and that no worker
	 * runs, as after a crash of the worker that claimed it.
	 */
	async function createExecutionWithOrphanStep(
		executionGraph: WorkflowGraph = graph,
		attempt = 1,
	): Promise<string> {
		const { executionStore, stepStore } = createStores(dataSource, staleness);
		const executionId = generateId();
		await executionStore.createExecution({
			id: executionId,
			workflowId: 'wf-1',
			status: 'running',
			mode: 'production',
			graph: { ...executionGraph, seeded: [] },
			workflow: {},
			triggerOutputs: [{}],
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'none' },
			parent: null,
			errorSource: null,
			resolveErrorWorkflowOnFailure: false,
		});
		const created = await stepStore.createGraphSteps(executionId, [
			{ nodeId: 'trigger', iteration: 0, status: 'completed', outputs: [[{ json: {} }]] },
			{ nodeId: 'node-a', iteration: 0, status: 'queued' },
		]);
		const stepId = created.find(({ nodeId }) => nodeId === 'node-a')?.id ?? '';
		// An attempt above 1 is the state after the engine queued the step again.
		await dataSource.getRepository(WorkflowStepExecution).update({ id: stepId }, { attempt });
		await stepStore.claimStep(stepId);
		return executionId;
	}

	it('fails a running step that no worker runs, and its execution', async () => {
		const executionId = await createExecutionWithOrphanStep();
		const execute = vi.fn<IStepExecutor['execute']>();
		const runtime = createRuntime({ execute });

		runtime.start();
		try {
			await waitForFailure(executionId);
		} finally {
			await runtime.stop();
		}

		expect(execute).not.toHaveBeenCalled();
		expect(await loadStepOfNodeA(executionId)).toMatchObject({
			status: 'failed',
			error: {
				name: STALE_RUNNING_STEP_ERROR_NAME,
				message: expect.stringContaining('"A"') as string,
			},
		});
	});

	it('fails a running step of an execution that already ended, and leaves the execution as it is', async () => {
		const { executionStore } = createStores(dataSource, staleness);
		const executionId = await createExecutionWithOrphanStep();
		const cancelled = await executionStore.cancelExecution(executionId);
		const execute = vi.fn<IStepExecutor['execute']>();
		const runtime = createRuntime({ execute });

		runtime.start();
		try {
			await vi.waitFor(
				async () => expect(await loadStepOfNodeA(executionId)).toMatchObject({ status: 'failed' }),
				{ timeout: 5_000, interval: 20 },
			);
		} finally {
			await runtime.stop();
		}

		expect(execute).not.toHaveBeenCalled();
		expect(await loadStepOfNodeA(executionId)).toMatchObject({
			status: 'failed',
			error: { name: STALE_RUNNING_STEP_ERROR_NAME },
		});
		expect(await executionStore.loadExecution(executionId)).toMatchObject({
			status: 'cancelled',
			finishedAt: cancelled?.finishedAt,
		});
	});

	it('keeps the step failed when a slow node returns after the stale time', async () => {
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		const execute = vi.fn<IStepExecutor['execute']>().mockImplementation(async () => {
			await held;
			return { outputs: [[{ json: { late: true } }]] };
		});
		const runtime = createRuntime({ execute });

		runtime.start();
		let executionId = '';
		try {
			const response = await request(runtime.app)
				.post('/api/workflow-executions')
				.set({
					authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
				})
				.send({
					workflowId: 'wf-1',
					graph,
					workflow: {},
					triggerOutputs: [{}],
					executionId: generateId(),
					callerContext: { hostMode: 'trigger' },
				})
				.expect(201);
			({ executionId } = response.body as StartExecutionResult);

			await waitForFailure(executionId);
			release();
		} finally {
			release();
			// `stop` waits for the handler, so the late outcome write is done after it.
			await runtime.stop();
		}

		expect(execute).toHaveBeenCalledTimes(1);
		const { executionStore } = createStores(dataSource, staleness);
		expect(await executionStore.loadExecutionStatus(executionId)).toBe('failed');
		expect(await loadStepOfNodeA(executionId)).toMatchObject({
			status: 'failed',
			outputs: null,
			error: { name: STALE_RUNNING_STEP_ERROR_NAME },
		});
	});

	describe('a step of an idempotent node', () => {
		it('runs the step again when no worker runs it, and completes the execution', async () => {
			const executionId = await createExecutionWithOrphanStep(idempotentGraph);
			const execute = vi
				.fn<IStepExecutor['execute']>()
				.mockResolvedValue({ outputs: [[{ json: { ran: true } }]] });
			const runtime = createRuntime({ execute });

			runtime.start();
			try {
				await waitForCompletion(executionId);
			} finally {
				await runtime.stop();
			}

			// The worker of the first attempt never ran the node.
			expect(execute).toHaveBeenCalledTimes(1);
			expect(await loadStepOfNodeA(executionId)).toMatchObject({
				status: 'completed',
				attempt: 2,
				outputs: [[{ json: { ran: true } }]],
			});
		});

		it('fails the step and its execution when the step has no attempt left', async () => {
			const executionId = await createExecutionWithOrphanStep(idempotentGraph, 3);
			const execute = vi.fn<IStepExecutor['execute']>();
			const runtime = createRuntime({ execute });

			runtime.start();
			try {
				await waitForFailure(executionId);
			} finally {
				await runtime.stop();
			}

			expect(execute).not.toHaveBeenCalled();
			expect(await loadStepOfNodeA(executionId)).toMatchObject({
				status: 'failed',
				attempt: 3,
				error: {
					name: STALE_RUNNING_STEP_ERROR_NAME,
					message: expect.stringContaining('attempt 3') as string,
				},
			});
		});

		it('keeps the outcome of the second run when the slow first run returns later', async () => {
			let release!: () => void;
			const held = new Promise<void>((resolve) => (release = resolve));
			let runs = 0;
			const execute = vi.fn<IStepExecutor['execute']>().mockImplementation(async () => {
				const run = ++runs;
				// Only the first run is slow.
				if (run === 1) await held;
				return { outputs: [[{ json: { run } }]] };
			});
			// Two handlers: the first run holds one, and the second run needs the other.
			const runtime = createRuntime({ execute }, 2);

			runtime.start();
			let executionId = '';
			try {
				const response = await request(runtime.app)
					.post('/api/workflow-executions')
					.set({
						authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
					})
					.send({
						workflowId: 'wf-1',
						graph: idempotentGraph,
						workflow: {},
						triggerOutputs: [{}],
						executionId: generateId(),
						callerContext: { hostMode: 'trigger' },
					})
					.expect(201);
				({ executionId } = response.body as StartExecutionResult);

				await waitForCompletion(executionId);
				release();
			} finally {
				release();
				// `stop` waits for the handler, so the late outcome write is done after it.
				await runtime.stop();
			}

			expect(execute).toHaveBeenCalledTimes(2);
			const { executionStore } = createStores(dataSource, staleness);
			expect(await executionStore.loadExecutionStatus(executionId)).toBe('completed');
			expect(await loadStepOfNodeA(executionId)).toMatchObject({
				status: 'completed',
				attempt: 2,
				outputs: [[{ json: { run: 2 } }]],
			});
		});
	});

	describe('a round of actions', () => {
		/** The agent declares one action for the tool, then completes with the outcome of the action. */
		const agentGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'agent', name: 'Agent', type: 'v1-node' },
				{ id: 'tool', name: 'Tool', type: 'v1-node' },
			],
			edges: [{ from: 'trigger', to: 'agent', outputIndex: 0, inputIndex: 0 }],
		};
		const round: ActionsDeclaration = {
			actions: [{ nodeId: 'tool', inputs: { kind: 'inputItem', itemIndex: 0 }, context: null }],
			payload: 'round 0',
		};

		async function startExecution(
			runtime: ReturnType<typeof createRuntime>,
			executionGraph: WorkflowGraph,
		): Promise<string> {
			const response = await request(runtime.app)
				.post('/api/workflow-executions')
				.set({
					authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
				})
				.send({
					workflowId: 'wf-1',
					graph: executionGraph,
					workflow: {},
					triggerOutputs: [[{ json: {} }]],
					executionId: generateId(),
					callerContext: { hostMode: 'trigger' },
				})
				.expect(201);
			return (response.body as StartExecutionResult).executionId;
		}

		it('fails a running spawned step that no worker runs, and continues its declaring step with the failure', async () => {
			let release!: () => void;
			const held = new Promise<void>((resolve) => (release = resolve));
			const execute = vi
				.fn<IStepExecutor['execute']>()
				.mockImplementation(async ({ node, continuation }) => {
					if (node.id === 'tool') {
						await held;
						return { outputs: [[{ json: { late: true } }]] };
					}
					if (continuation) return { outputs: [[{ json: { done: true } }]] };
					return { actions: round };
				});
			// Two handlers: the tool holds one, and the agent needs the other.
			const runtime = createRuntime({ execute }, 2);

			runtime.start();
			let executionId = '';
			try {
				executionId = await startExecution(runtime, agentGraph);
				await waitForCompletion(executionId);
			} finally {
				release();
				await runtime.stop();
			}

			expect(execute.mock.calls.filter(([{ node }]) => node.id === 'tool')).toHaveLength(1);
			const agentContinuations = execute.mock.calls
				.filter(([{ node }]) => node.id === 'agent')
				.map(([{ continuation }]) => continuation);
			expect(agentContinuations).toEqual([
				undefined,
				[
					{
						payload: 'round 0',
						actions: [
							expect.objectContaining({
								nodeId: 'tool',
								outcome: {
									status: 'failed',
									error: expect.objectContaining({
										name: STALE_RUNNING_STEP_ERROR_NAME,
									}) as unknown,
								},
							}),
						],
					},
				],
			]);
		});

		it('runs an idempotent declaring step again after the last round when no worker runs it, and keeps the round', async () => {
			let release!: () => void;
			const held = new Promise<void>((resolve) => (release = resolve));
			let continuedRuns = 0;
			const execute = vi
				.fn<IStepExecutor['execute']>()
				.mockImplementation(async ({ node, continuation }) => {
					if (node.id === 'tool') return { outputs: [[{ json: { answer: 42 } }]] };
					if (!continuation) return { actions: round };
					// The first run after the round is the one whose worker stopped.
					if (++continuedRuns === 1) await held;
					return { outputs: [[{ json: { run: continuedRuns } }]] };
				});
			const idempotentAgentGraph: WorkflowGraph = {
				...agentGraph,
				nodes: agentGraph.nodes.map((node) =>
					node.id === 'agent' ? { ...node, idempotent: true } : node,
				),
			};
			// Two handlers: the stopped run holds one, and the next run needs the other.
			const runtime = createRuntime({ execute }, 2);

			runtime.start();
			let executionId = '';
			try {
				executionId = await startExecution(runtime, idempotentAgentGraph);
				await waitForCompletion(executionId);
			} finally {
				release();
				await runtime.stop();
			}

			const calls = execute.mock.calls.map(([{ node, continuation }]) => [
				node.id,
				continuation?.length,
			]);
			expect(calls).toEqual([
				['agent', undefined],
				['tool', undefined],
				['agent', 1],
				['agent', 1],
			]);
			const { stepStore } = createStores(dataSource, staleness);
			const [agentStep] = await stepStore.loadGraphStepsByNodeIds(executionId, ['agent']);
			expect(agentStep).toMatchObject({
				status: 'completed',
				attempt: 2,
				outputs: [[{ json: { run: 2 } }]],
			});
			expect(
				await dataSource.getRepository(WorkflowStepRound).count({ where: { executionId } }),
			).toBe(1);
		});
	});
});
