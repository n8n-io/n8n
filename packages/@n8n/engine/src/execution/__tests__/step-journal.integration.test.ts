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
	WorkflowStepExecution,
	WorkflowStepJournal,
} from '../../database';
import { generateId } from '../../database/generate-id';
import type { IStepExecutor } from '../../dependencies';
import type { WorkflowGraph } from '../../graph';
import { createInMemoryWorkQueueFactory } from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime, type EngineRuntimeOptions } from '../../runtime';
import type { ExecutionStatus } from '../execution.types';
import type { StartExecutionResult } from '../start-execution.service';

const secret = 'a'.repeat(32);

const graph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'Webhook', type: 'trigger' },
		{ id: 'node-a', name: 'A', type: 'v1-node' },
	],
	edges: [{ from: 'trigger', to: 'node-a', outputIndex: 0, inputIndex: 0 }],
};

describe('step journal (integration)', () => {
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

	async function runWorkflow(
		executor: IStepExecutor,
		status: ExecutionStatus,
		{
			workflowGraph = graph,
			options = {},
			beforeStop = () => {},
		}: {
			workflowGraph?: WorkflowGraph;
			options?: Partial<EngineRuntimeOptions>;
			beforeStop?: () => void;
		} = {},
	) {
		const runtime = createEngineRuntime({
			dataSource,
			admittance: new AllowAllAdmittance(),
			identityVerifier: new SharedSecretIdentityVerifier(secret),
			responseSender: noopExecutionResponseSender,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: () => ({ v1StepExecutor: executor }),
			...options,
		});
		runtime.start();
		try {
			const response = await request(runtime.app)
				.post('/api/workflow-executions')
				.set({
					authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
				})
				.send({
					workflowId: 'wf-1',
					graph: workflowGraph,
					workflow: {},
					triggerOutputs: [{}],
					executionId: generateId(),
					callerContext: { hostMode: 'trigger' },
				})
				.expect(201);
			const { executionId } = response.body as StartExecutionResult;
			const { executionStore } = createStores(dataSource);
			await vi.waitFor(
				async () => expect(await executionStore.loadExecutionStatus(executionId)).toBe(status),
				{ timeout: 5_000, interval: 20 },
			);
			return executionId;
		} finally {
			// `stop` waits for a run in progress, so a held run must be released first.
			beforeStop();
			await runtime.stop();
		}
	}

	async function loadEntries(executionId: string) {
		return await dataSource
			.getRepository(WorkflowStepJournal)
			.find({ where: { executionId }, order: { id: 'ASC' } });
	}

	async function loadStepOfNodeA(executionId: string) {
		return await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { executionId, nodeId: 'node-a' } });
	}

	it('keeps the entries of a step that appends two times and completes in call order, with attempt 1 and round 0', async () => {
		const executionId = await runWorkflow(
			{
				execute: async ({ appendToJournal }) => {
					await appendToJournal([{ call: 1 }]);
					await appendToJournal([{ call: 2 }]);
					return { outputs: [[{ json: { ok: true } }]] };
				},
			},
			'completed',
		);

		const step = await loadStepOfNodeA(executionId);
		expect(step.status).toBe('completed');
		expect(
			(await loadEntries(executionId)).map(({ stepId, attempt, round, payload }) => ({
				stepId,
				attempt,
				round,
				payload,
			})),
		).toEqual([
			{ stepId: step.id, attempt: 1, round: 0, payload: { call: 1 } },
			{ stepId: step.id, attempt: 1, round: 0, payload: { call: 2 } },
		]);
	});

	it('keeps the entries of a step that appends and then throws', async () => {
		const executionId = await runWorkflow(
			{
				execute: async ({ appendToJournal }) => {
					await appendToJournal([{ call: 1 }]);
					throw new Error('node failed');
				},
			},
			'failed',
		);

		expect((await loadStepOfNodeA(executionId)).status).toBe('failed');
		expect((await loadEntries(executionId)).map(({ payload }) => payload)).toEqual([{ call: 1 }]);
	});

	it('labels the entries of a step that the reconciliation sweeper queued again with the attempt of the run that appended them', async () => {
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		let runs = 0;
		const execute: IStepExecutor['execute'] = async ({ appendToJournal }) => {
			const run = ++runs;
			await appendToJournal([{ run }]);
			// The first run stays `running` past its stale time, so the sweeper queues the step again.
			// It appends again after the second run has completed the step.
			if (run === 1) {
				await held;
				await appendToJournal([{ run, late: true }]);
			}
			return { outputs: [[{ json: { run } }]] };
		};

		const executionId = await runWorkflow({ execute }, 'completed', {
			workflowGraph: {
				...graph,
				nodes: graph.nodes.map((node) =>
					node.id === 'node-a' ? { ...node, idempotent: true } : node,
				),
			},
			options: {
				staleness: { queuedMs: 60_000, runningStepMs: 500 },
				reconciliationIntervalMs: 20,
				// The first run holds one handler, and the second run needs the other.
				concurrency: { step: 2 },
			},
			beforeStop: () => release(),
		});

		expect(await loadStepOfNodeA(executionId)).toMatchObject({ status: 'completed', attempt: 2 });
		expect(
			(await loadEntries(executionId))
				.map(({ attempt, payload }) => ({ attempt, payload }))
				.sort((a, b) => a.attempt - b.attempt),
		).toEqual([
			{ attempt: 1, payload: { run: 1 } },
			{ attempt: 1, payload: { run: 1, late: true } },
			{ attempt: 2, payload: { run: 2 } },
		]);
	});

	it('labels the entries that a step appends in its second round with round 1', async () => {
		const executionId = await runWorkflow(
			{
				execute: async ({ appendToJournal, continuation }) => {
					await appendToJournal([{ continued: continuation !== undefined }]);
					if (continuation) return { outputs: [[{ json: { ok: true } }]] };
					return { actions: { actions: [], payload: 'first round' } };
				},
			},
			'completed',
		);

		expect(
			(await loadEntries(executionId)).map(({ attempt, round, payload }) => ({
				attempt,
				round,
				payload,
			})),
		).toEqual([
			{ attempt: 1, round: 0, payload: { continued: false } },
			{ attempt: 1, round: 1, payload: { continued: true } },
		]);
	});

	it('deletes the entries with their execution', async () => {
		const executionId = await runWorkflow(
			{
				execute: async ({ appendToJournal }) => {
					await appendToJournal([{ call: 1 }]);
					return { outputs: [[{ json: { ok: true } }]] };
				},
			},
			'completed',
		);
		expect(await loadEntries(executionId)).toHaveLength(1);

		await createStores(dataSource).executionStore.deleteEndedExecutions([executionId]);

		expect(await loadEntries(executionId)).toEqual([]);
	});
});
