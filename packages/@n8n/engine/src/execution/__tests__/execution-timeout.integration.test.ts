import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { mintIdentityToken, SharedSecretIdentityVerifier } from '../../auth';
import {
	createDataSource,
	type EngineStores,
	WorkflowExecution,
	WorkflowStepExecution,
} from '../../database';
import { generateId } from '../../database/generate-id';
import type { IStepExecutor } from '../../dependencies';
import type { WorkflowGraph } from '../../graph';
import type { LifecycleEvent } from '../../lifecycle-events';
import { createInMemoryWorkQueueFactory } from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime, type EngineRuntime } from '../../runtime';

const secret = 'a'.repeat(32);
const authHeader = () => ({
	authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
});

const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'Webhook', type: 'trigger' },
		{ id: 'node-a', name: 'A', type: 'v1-node' },
	],
	edges: [{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 }],
};

// Far in the future, so only the timeout can end the wait.
const longWait = { resumeAt: '2099-01-01T00:00:00.000Z', outputsAtDeadline: [[]] };

/** Every step waits until the timeout ends the execution. A step named `call` asks for a sub-execution first. */
const waitingExecutor = (subExecutionId: string): IStepExecutor => ({
	execute: async ({ node, resume }) => {
		await Promise.resolve();
		if (node.id === 'call' && !resume) {
			return {
				subExecution: {
					executionId: subExecutionId,
					workflowId: 'wf-sub',
					graph,
					workflow: {},
					triggerOutputs: [[{ json: {} }]],
					awaited: true,
				},
			};
		}
		return { wait: longWait };
	},
});

describe('execution timeout (integration)', () => {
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
	 * A runtime that resolves `cancelled` once `count` executions are cancelled.
	 * `prepare` can put spies on the stores before the runtime starts.
	 */
	function startRuntime(
		executor: IStepExecutor,
		{ count = 1, prepare }: { count?: number; prepare?: (stores: EngineStores) => void } = {},
	) {
		let done!: () => void;
		const cancelled = new Promise<void>((resolve) => (done = resolve));
		const events: LifecycleEvent[] = [];
		const runtime: EngineRuntime = createEngineRuntime({
			dataSource,
			admittance: new AllowAllAdmittance(),
			identityVerifier: new SharedSecretIdentityVerifier(secret),
			responseSender: noopExecutionResponseSender,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: (stores) => {
				const { executionStore } = stores;
				prepare?.(stores);
				const cancelExecution = executionStore.cancelExecution.bind(executionStore);
				let seen = 0;
				vi.spyOn(executionStore, 'cancelExecution').mockImplementation(async (id) => {
					const recorded = await cancelExecution(id);
					if (recorded && ++seen === count) done();
					return recorded;
				});
				return {
					v1StepExecutor: executor,
					lifecycleEventCallback: async (batch) => {
						events.push(...batch);
						await Promise.resolve();
					},
				};
			},
		});
		runtime.start();
		return { runtime, cancelled, events };
	}

	async function start(
		runtime: EngineRuntime,
		{ deadline, workflowGraph = graph }: { deadline?: Date; workflowGraph?: WorkflowGraph },
	): Promise<string> {
		const executionId = generateId();
		await request(runtime.app)
			.post('/api/workflow-executions')
			.set(authHeader())
			.send({
				workflowId: 'wf-1',
				graph: workflowGraph,
				workflow: {},
				triggerOutputs: [[{ json: {} }]],
				executionId,
				callerContext: { hostMode: 'trigger' },
				lifecycleEventSubscription: { kind: 'all' },
				deadline: deadline?.toISOString(),
			})
			.expect(201);
		return executionId;
	}

	const loadExecution = async (id: string) =>
		await dataSource.getRepository(WorkflowExecution).findOneOrFail({ where: { id } });
	const loadSteps = async (executionId: string) =>
		await dataSource.getRepository(WorkflowStepExecution).find({ where: { executionId } });

	it('cancels a waiting execution at its deadline, and leaves one with a later deadline or none', async () => {
		const { runtime, cancelled, events } = startRuntime(waitingExecutor(generateId()));

		const deadline = new Date(Date.now() + 500);
		const timedOutId = await start(runtime, { deadline });
		const laterId = await start(runtime, { deadline: new Date(Date.now() + 3_600_000) });
		const noDeadlineId = await start(runtime, {});
		// The sweep interval is a minute, so only the nudge at start can fire it this soon.
		await cancelled;
		await runtime.stop();

		const timedOut = await loadExecution(timedOutId);
		expect(timedOut.status).toBe('cancelled');
		expect(timedOut.deadline).toEqual(deadline);
		// What the read relies on to report a timeout.
		expect(timedOut.finishedAt!.getTime()).toBeGreaterThanOrEqual(deadline.getTime());
		expect((await loadSteps(timedOutId)).find(({ nodeId }) => nodeId === 'node-a')?.status).toBe(
			'cancelled',
		);
		expect(events).toContainEqual(
			expect.objectContaining({ type: 'execution:cancelled', executionId: timedOutId }),
		);

		expect((await loadExecution(laterId)).status).not.toBe('cancelled');
		expect((await loadExecution(noDeadlineId)).status).not.toBe('cancelled');
	});

	it('caps a sub-execution at the deadline of its parent, and cancels both when it passes', async () => {
		const subExecutionId = generateId();
		const { runtime, cancelled } = startRuntime(waitingExecutor(subExecutionId), { count: 2 });
		const parentGraph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Webhook', type: 'trigger' },
				{ id: 'call', name: 'Call', type: 'v1-node' },
			],
			edges: [{ from: 'trigger', to: 'call', outputIndex: 0, inputIndex: 0 }],
		};

		const deadline = new Date(Date.now() + 500);
		const parentId = await start(runtime, { deadline, workflowGraph: parentGraph });
		await cancelled;
		await runtime.stop();

		const parent = await loadExecution(parentId);
		const sub = await loadExecution(subExecutionId);
		expect(parent.status).toBe('cancelled');
		expect(sub.status).toBe('cancelled');
		// The sub-execution asked for no deadline of its own, so it has its parent's,
		// and the read reports its cancel as a timeout too.
		expect(sub.deadline).toEqual(deadline);
		expect(sub.finishedAt!.getTime()).toBeGreaterThanOrEqual(deadline.getTime());
	});

	describe('a step that runs at the deadline', () => {
		const twoStepGraph: WorkflowGraph = {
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

		/** Node A runs until 500 ms after the deadline. Records when A returns and which nodes ran. */
		function slowExecutor(deadline: Date) {
			const ran: string[] = [];
			let aReturnedAt: number | undefined;
			const executor: IStepExecutor = {
				execute: async ({ node }) => {
					ran.push(node.id);
					if (node.id === 'node-a') {
						await new Promise((resolve) =>
							setTimeout(resolve, deadline.getTime() + 500 - Date.now()),
						);
						aReturnedAt = Date.now();
					}
					return { outputs: [[{ json: {} }]] };
				},
			};
			return { executor, ran, aReturnedAt: () => aReturnedAt };
		}

		/** Resolves once the settlement of the step of `nodeId` is acknowledged, so its handler has ended. */
		function onSettlementHandled(nodeId: string) {
			let done!: () => void;
			const handled = new Promise<void>((resolve) => (done = resolve));
			const prepare = ({ stepStore }: EngineStores) => {
				const acknowledge = stepStore.acknowledgeSettledStep.bind(stepStore);
				vi.spyOn(stepStore, 'acknowledgeSettledStep').mockImplementation(async (id) => {
					await acknowledge(id);
					const step = await dataSource
						.getRepository(WorkflowStepExecution)
						.findOneOrFail({ where: { id } });
					if (step.nodeId === nodeId) done();
				});
			};
			return { handled, prepare };
		}

		it('lets the running step finish after the sweep cancels the execution, and runs no next step', async () => {
			const deadline = new Date(Date.now() + 500);
			const { executor, ran, aReturnedAt } = slowExecutor(deadline);
			const { handled, prepare } = onSettlementHandled('node-a');
			const { runtime, cancelled } = startRuntime(executor, { prepare });

			const executionId = await start(runtime, { deadline, workflowGraph: twoStepGraph });
			await cancelled;
			await handled;
			await runtime.stop();

			const execution = await loadExecution(executionId);
			expect(execution.status).toBe('cancelled');
			expect(execution.finishedAt!.getTime()).toBeGreaterThanOrEqual(deadline.getTime());
			// The sweep cancelled the execution while A ran.
			expect(execution.finishedAt!.getTime()).toBeLessThan(aReturnedAt()!);
			const steps = await loadSteps(executionId);
			expect(steps.find(({ nodeId }) => nodeId === 'node-a')?.status).toBe('completed');
			expect(steps.find(({ nodeId }) => nodeId === 'node-b')).toBeUndefined();
			expect(ran).toEqual(['node-a']);
		});

		it('cancels the execution when the step settles after the deadline and the sweep is late', async () => {
			const deadline = new Date(Date.now() + 500);
			const { executor, ran, aReturnedAt } = slowExecutor(deadline);
			const { runtime, cancelled } = startRuntime(executor, {
				// The sweep finds nothing, so only the settled step can cancel the execution.
				prepare: ({ executionStore }) => {
					vi.spyOn(executionStore, 'nextDeadline').mockResolvedValue(null);
					vi.spyOn(executionStore, 'findExecutionsPastDeadline').mockResolvedValue([]);
				},
			});

			const executionId = await start(runtime, { deadline, workflowGraph: twoStepGraph });
			await cancelled;
			await runtime.stop();

			const execution = await loadExecution(executionId);
			expect(execution.status).toBe('cancelled');
			// The settled step cancelled the execution after A returned.
			expect(execution.finishedAt!.getTime()).toBeGreaterThanOrEqual(aReturnedAt()!);
			const steps = await loadSteps(executionId);
			expect(steps.find(({ nodeId }) => nodeId === 'node-a')?.status).toBe('completed');
			expect(steps.find(({ nodeId }) => nodeId === 'node-b')).toBeUndefined();
			expect(ran).toEqual(['node-a']);
		});

		it('cancels a parent whose step fails after the deadline because its sub-execution was cancelled', async () => {
			const deadline = new Date(Date.now() + 500);
			const subExecutionId = generateId();
			const { executor: childExecutor } = slowExecutor(deadline);
			const executor: IStepExecutor = {
				execute: async (request) => {
					if (request.node.id !== 'call') return await childExecutor.execute(request);
					if (!request.resume) {
						return {
							subExecution: {
								executionId: subExecutionId,
								workflowId: 'wf-sub',
								graph: twoStepGraph,
								workflow: {},
								triggerOutputs: [[{ json: {} }]],
								awaited: true,
							},
						};
					}
					// What the v1 executor does with a sub-execution that did not complete.
					if (request.resume.status !== 'completed') throw new Error('The sub-execution ended');
					return { outputs: [[{ json: {} }]] };
				},
			};
			const { runtime, cancelled } = startRuntime(executor, {
				count: 2,
				// The sweep finds nothing, so only the settled steps can cancel the executions.
				prepare: ({ executionStore }) => {
					vi.spyOn(executionStore, 'nextDeadline').mockResolvedValue(null);
					vi.spyOn(executionStore, 'findExecutionsPastDeadline').mockResolvedValue([]);
				},
			});
			const parentGraph: WorkflowGraph = {
				nodes: [
					{ id: 'trigger', name: 'Webhook', type: 'trigger' },
					{ id: 'call', name: 'Call', type: 'v1-node' },
				],
				edges: [{ from: 'trigger', to: 'call', outputIndex: 0, inputIndex: 0 }],
			};

			const parentId = await start(runtime, { deadline, workflowGraph: parentGraph });
			await cancelled;
			await runtime.stop();

			// Read as a timeout, not as a failure that starts the error workflow.
			const parent = await loadExecution(parentId);
			expect(parent.status).toBe('cancelled');
			expect(parent.finishedAt!.getTime()).toBeGreaterThanOrEqual(deadline.getTime());
			expect((await loadSteps(parentId)).find(({ nodeId }) => nodeId === 'call')?.status).toBe(
				'failed',
			);
			const sub = await loadExecution(subExecutionId);
			expect(sub.status).toBe('cancelled');
			expect((await loadSteps(subExecutionId)).map(({ nodeId }) => nodeId)).not.toContain('node-b');
		});
	});
});
