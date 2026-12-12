import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { mintIdentityToken, SharedSecretIdentityVerifier } from '../../auth';
import { createDataSource, createStores } from '../../database';
import { generateId } from '../../database/generate-id';
import type { IStepExecutor } from '../../dependencies';
import type { ExecutionStatus, StartExecutionResult } from '../../execution';
import type { WorkflowGraph } from '../../graph';
import type {
	ExecutionStoppedCallback,
	LifecycleEvent,
	LifecycleEventSubscription,
} from '../../lifecycle-events';
import { createInMemoryWorkQueueFactory } from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime, type EngineRuntime } from '../create-engine-runtime';

const secret = 'a'.repeat(32);
// Minted for each request: the token expires after a minute, and the container can take longer to start.
const authorization = () =>
	`Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`;

/** A trigger and one node that the test executor runs. */
const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'Webhook', type: 'trigger' },
		{ id: 'node-a', name: 'A', type: 'v1-node' },
	],
	edges: [{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 }],
};

const completingExecutor: IStepExecutor = {
	execute: async () => ({ outputs: [[{ json: {} }]] }),
};

const failingExecutor: IStepExecutor = {
	execute: async () => {
		throw new TypeError('The service refused the request');
	},
};

const waitingExecutor: IStepExecutor = {
	execute: async () => ({ wait: { resumeBinding: 'execution' } }),
};

describe('execution stopped callback (integration)', () => {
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

	/** A started engine, with the events that it sent to the control plane. */
	function startEngine(
		executor: IStepExecutor,
		executionStoppedCallback: ExecutionStoppedCallback,
	) {
		const sentToControlPlane: LifecycleEvent[] = [];
		const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
		const runtime = createEngineRuntime({
			dataSource,
			admittance: new AllowAllAdmittance(),
			identityVerifier: new SharedSecretIdentityVerifier(secret),
			responseSender: noopExecutionResponseSender,
			logger,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: () => ({
				v1StepExecutor: executor,
				executionStoppedCallback,
				lifecycleEventCallback: async (events) => {
					sentToControlPlane.push(...events);
				},
			}),
		});
		runtime.start();
		return { runtime, sentToControlPlane, logger };
	}

	async function startExecution(
		runtime: EngineRuntime,
		lifecycleEventSubscription?: LifecycleEventSubscription,
	): Promise<string> {
		const response = await request(runtime.app)
			.post('/api/workflow-executions')
			.set({ authorization: authorization() })
			.send({
				workflowId: 'wf-1',
				graph,
				workflow: { id: 'wf-1' },
				triggerOutputs: [{}],
				executionId: generateId(),
				callerContext: { hostMode: 'trigger' },
				lifecycleEventSubscription,
			})
			.expect(201);
		return (response.body as StartExecutionResult).executionId;
	}

	async function waitForStatus(executionId: string, status: ExecutionStatus) {
		const { executionStore } = createStores(dataSource);
		await vi.waitFor(
			async () => expect(await executionStore.loadExecutionStatus(executionId)).toBe(status),
			{ timeout: 5_000, interval: 20 },
		);
	}

	it.each([
		{ status: 'completed' as const, executor: completingExecutor },
		{ status: 'failed' as const, executor: failingExecutor },
	])(
		'tells the host that an execution with no subscription $status',
		async ({ status, executor }) => {
			const executionStopped = vi.fn<ExecutionStoppedCallback>();
			const { runtime, sentToControlPlane } = startEngine(executor, executionStopped);

			let executionId = '';
			try {
				executionId = await startExecution(runtime);
				await waitForStatus(executionId, status);
			} finally {
				await runtime.stop();
			}

			expect(executionStopped).toHaveBeenCalledExactlyOnceWith({
				type: `execution:${status}`,
				executionId,
				workflowId: 'wf-1',
				at: expect.any(String) as string,
			});
			expect(sentToControlPlane).toEqual([]);
		},
	);

	it('tells the host that an execution with no subscription waits, and then that it is cancelled', async () => {
		const executionStopped = vi.fn<ExecutionStoppedCallback>();
		const { runtime, sentToControlPlane } = startEngine(waitingExecutor, executionStopped);

		let executionId = '';
		try {
			executionId = await startExecution(runtime);
			await waitForStatus(executionId, 'waiting');
			await request(runtime.app)
				.post(`/api/workflow-executions/${executionId}/cancel`)
				.set({ authorization: authorization() })
				.expect(200);
		} finally {
			await runtime.stop();
		}

		expect(executionStopped.mock.calls).toEqual([
			[
				{
					type: 'execution:waiting',
					executionId,
					workflowId: 'wf-1',
					at: expect.any(String) as string,
					awaitsRequest: true,
				},
			],
			[
				{
					type: 'execution:cancelled',
					executionId,
					workflowId: 'wf-1',
					at: expect.any(String) as string,
				},
			],
		]);
		expect(sentToControlPlane).toEqual([]);
	});

	it('runs the execution and sends its events to the control plane when the callback throws', async () => {
		const executionStopped = vi.fn<ExecutionStoppedCallback>(() => {
			throw new Error('The host failed');
		});
		const { runtime, sentToControlPlane, logger } = startEngine(
			completingExecutor,
			executionStopped,
		);

		let executionId = '';
		try {
			executionId = await startExecution(runtime, { kind: 'all' });
			await waitForStatus(executionId, 'completed');
		} finally {
			await runtime.stop();
		}

		expect(sentToControlPlane.map(({ type }) => type)).toEqual([
			'execution:started',
			'step:started',
			'step:completed',
			'execution:completed',
		]);
		expect(executionStopped).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ type: 'execution:completed', executionId }),
		);
		expect(logger.warn).toHaveBeenCalledExactlyOnceWith('The execution stopped callback failed', {
			executionId,
			type: 'execution:completed',
			error: new Error('The host failed'),
		});
	});
});
