import type { DataSource, QueryRunner } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
	ActionsDeclaration,
	ExecutionStatus,
	StepStatus,
} from '../../execution/execution.types';
import { createDataSource } from '../data-source';
import { WorkflowExecution, WorkflowStepExecution, WorkflowStepRound } from '../entities';
import { generateId } from '../generate-id';
import { TypeOrmStepStore } from '../typeorm-step-store';

const round: ActionsDeclaration = {
	actions: [
		{
			nodeId: 'tool-a',
			inputs: { kind: 'raw', value: [[{ json: { q: 1 } }]] },
			metadata: { id: 1 },
		},
		{ nodeId: 'tool-b', inputs: { kind: 'raw', value: [null] }, metadata: null },
	],
	payload: { messages: ['hi'] },
};

describe('TypeOrmStepStore rounds (integration)', () => {
	let container: StartedPostgreSqlContainer;
	let dataSource: DataSource;
	let store: TypeOrmStepStore;

	beforeAll(async () => {
		container = await new PostgreSqlContainer(postgresVersions.primary).start();
		dataSource = createDataSource(container.getConnectionUri());
		await dataSource.initialize();
		await dataSource.runMigrations();
		store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
	}, 120_000);

	afterAll(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
		if (container) await container.stop();
	});

	async function seedRunningStep(executionStatus: ExecutionStatus = 'running') {
		const executionId = generateId();
		await dataSource.getRepository(WorkflowExecution).insert({
			id: executionId,
			workflowId: 'wf-1',
			status: executionStatus,
			mode: 'production',
			graph: { nodes: [], edges: [] },
			workflow: {},
			triggerOutputs: null,
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'none' },
			finishedAt: null,
		});
		const steps = dataSource.getRepository(WorkflowStepExecution);
		const step = await steps.save(
			steps.create({ executionId, nodeId: 'agent', iteration: 0, status: 'running' }),
		);
		return { executionId, stepId: step.id };
	}

	const loadStep = async (id: string) =>
		await dataSource.getRepository(WorkflowStepExecution).findOneOrFail({ where: { id } });

	const loadRounds = async (stepId: string) =>
		await dataSource
			.getRepository(WorkflowStepRound)
			.find({ where: { stepId }, order: { round: 'ASC' } });

	async function waitUntilQueryBlocksOnLock(queryFragment: string): Promise<void> {
		for (let attempt = 0; attempt < 500; attempt++) {
			const [{ blocked }] = await dataSource.query<Array<{ blocked: number }>>(
				`SELECT count(*)::int AS blocked FROM pg_stat_activity
				 WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND query LIKE $1`,
				[`%${queryFragment}%`],
			);
			if (blocked > 0) return;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`No query containing "${queryFragment}" blocked on a lock`);
	}

	async function recordRoundBehind(
		stepId: string,
		lock: string,
		blockedOn: string,
		write: (runner: QueryRunner) => Promise<void>,
	): Promise<boolean> {
		const runner = dataSource.createQueryRunner();
		await runner.connect();
		await runner.startTransaction();
		await runner.query(lock, [stepId]);

		const recording = store.recordRound(stepId, 1, round);
		try {
			await waitUntilQueryBlocksOnLock(blockedOn);
			await write(runner);
			await runner.commitTransaction();
		} finally {
			// An open transaction keeps its lock, and `recording` would never settle.
			if (runner.isTransactionActive) await runner.rollbackTransaction();
			await runner.release();
			await Promise.allSettled([recording]);
		}
		return await recording;
	}

	async function setStatus(id: string, status: StepStatus) {
		await dataSource.getRepository(WorkflowStepExecution).update({ id }, { status });
	}

	it('writes round 0 with the actions in declared order and sets the step waiting on it', async () => {
		const { executionId, stepId } = await seedRunningStep();

		expect(await store.recordRound(stepId, 1, round)).toBe(true);

		const rounds = await loadRounds(stepId);
		expect(rounds).toEqual([
			expect.objectContaining({
				stepId,
				round: 0,
				executionId,
				actions: round.actions,
				payload: round.payload,
			}),
		]);
		const step = await loadStep(stepId);
		expect(step.status).toBe('waiting');
		expect(step.waitDeclaration).toEqual({ round: 0 });
		expect(step.waitTill).toBeNull();
		expect(await store.hasRounds(stepId)).toBe(true);
	});

	it('adds no row on a second write of the same round', async () => {
		const { stepId } = await seedRunningStep();
		await store.recordRound(stepId, 1, round);

		expect(await store.recordRound(stepId, 1, round)).toBe(false);

		expect(await loadRounds(stepId)).toHaveLength(1);
	});

	it('writes no round when another writer holds the step row and commits round 0 first', async () => {
		const { executionId, stepId } = await seedRunningStep();

		const recorded = await recordRoundBehind(
			stepId,
			'SELECT id FROM workflow_step_execution WHERE id = $1 FOR NO KEY UPDATE',
			'UPDATE "workflow_step_execution"',
			async (runner) => {
				await runner.manager.update(
					WorkflowStepExecution,
					{ id: stepId },
					{ status: 'waiting', waitDeclaration: { round: 0 } },
				);
				await runner.manager.insert(WorkflowStepRound, {
					stepId,
					round: 0,
					executionId,
					actions: [],
					payload: 'first',
				});
			},
		);

		expect(recorded).toBe(false);
		expect(await loadRounds(stepId)).toHaveLength(1);
	});

	it('waits out a concurrently committing end of the execution, writes no round and cancels the step', async () => {
		const { stepId } = await seedRunningStep();

		const recorded = await recordRoundBehind(
			stepId,
			`UPDATE workflow_execution SET status = 'cancelled'
			 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)`,
			'FOR SHARE',
			async () => {},
		);

		expect(recorded).toBe(false);
		expect(await loadRounds(stepId)).toEqual([]);
		expect((await loadStep(stepId)).status).toBe('cancelled');
	});

	it('rolls back the step transition when the round insert fails', async () => {
		const { stepId } = await seedRunningStep();

		await expect(
			store.recordRound(stepId, 1, { actions: [], payload: null as never }),
		).rejects.toThrow();

		const step = await loadStep(stepId);
		expect(step.status).toBe('running');
		expect(step.waitDeclaration).toBeNull();
		expect(await loadRounds(stepId)).toEqual([]);
	});

	it('writes no round for a step that does not exist', async () => {
		const stepId = generateId();

		expect(await store.recordRound(stepId, 1, round)).toBe(false);

		expect(await loadRounds(stepId)).toEqual([]);
	});

	it('gives the next round of the same step the number 1', async () => {
		const { stepId } = await seedRunningStep();
		await store.recordRound(stepId, 1, round);
		await setStatus(stepId, 'running');

		expect(await store.recordRound(stepId, 1, { actions: [], payload: 'second' })).toBe(true);

		expect((await loadRounds(stepId)).map((row) => [row.round, row.payload])).toEqual([
			[0, round.payload],
			[1, 'second'],
		]);
		expect((await loadStep(stepId)).waitDeclaration).toEqual({ round: 1 });
	});

	it('writes no round for a step of another attempt', async () => {
		const { stepId } = await seedRunningStep();

		expect(await store.recordRound(stepId, 2, round)).toBe(false);

		expect(await loadRounds(stepId)).toEqual([]);
		expect((await loadStep(stepId)).status).toBe('running');
	});

	it.each<ExecutionStatus>(['completed', 'failed', 'cancelled'])(
		'writes no round in a %s execution and cancels the step',
		async (executionStatus) => {
			const { stepId } = await seedRunningStep(executionStatus);

			expect(await store.recordRound(stepId, 1, round)).toBe(false);

			expect(await loadRounds(stepId)).toEqual([]);
			const step = await loadStep(stepId);
			expect(step.status).toBe('cancelled');
			expect(step.waitDeclaration).toBeNull();
		},
	);

	it('reports no rounds for a step that wrote none', async () => {
		const { stepId } = await seedRunningStep();

		expect(await store.hasRounds(stepId)).toBe(false);
	});

	it('loads a round, and null for a round the step did not write', async () => {
		const { stepId } = await seedRunningStep();
		await store.recordRound(stepId, 1, round);

		expect(await store.loadRound(stepId, 0)).toEqual({
			actions: round.actions,
			payload: round.payload,
		});
		expect(await store.loadRound(stepId, 1)).toBeNull();
	});

	it('loads one action of a round, and null for an action or round that does not exist', async () => {
		const { stepId } = await seedRunningStep();
		await store.recordRound(stepId, 1, round);

		expect(await store.loadAction(stepId, 0, 0)).toEqual(round.actions[0]);
		expect(await store.loadAction(stepId, 0, 1)).toEqual(round.actions[1]);
		expect(await store.loadAction(stepId, 0, 2)).toBeNull();
		expect(await store.loadAction(stepId, 0, -1)).toBeNull();
		expect(await store.loadAction(stepId, 1, 0)).toBeNull();
	});

	describe('createSpawnedSteps', () => {
		async function seedRound(executionStatus: ExecutionStatus = 'running') {
			const { executionId, stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, round);
			if (executionStatus !== 'running') {
				await dataSource
					.getRepository(WorkflowExecution)
					.update({ id: executionId }, { status: executionStatus });
			}
			return {
				executionId,
				stepId,
				spawn: {
					executionId,
					declaringStepId: stepId,
					iteration: 2,
					round: 0,
					nodeIds: ['tool-a', 'tool-b'],
				},
			};
		}

		const loadSpawned = async (declaringStepId: string) =>
			await dataSource
				.getRepository(WorkflowStepExecution)
				.find({ where: { declaringStepId }, order: { position: 'ASC' } });

		it('creates one queued spawned step for each target node, keyed by its position', async () => {
			const { executionId, stepId, spawn } = await seedRound();

			const created = await store.createSpawnedSteps(spawn);

			const rows = await loadSpawned(stepId);
			expect(created).toEqual(rows.map(({ id, position }) => ({ id, position })));
			expect(rows).toEqual([
				expect.objectContaining({
					executionId,
					nodeId: 'tool-a',
					iteration: 2,
					kind: 'spawned',
					declaringStepId: stepId,
					round: 0,
					position: 0,
					status: 'queued',
					outputs: null,
					attempt: 1,
				}),
				expect.objectContaining({ nodeId: 'tool-b', position: 1, status: 'queued' }),
			]);
			expect(rows.every(({ staleAfter }) => staleAfter instanceof Date)).toBe(true);
		});

		it('creates and returns nothing on a second call', async () => {
			const { stepId, spawn } = await seedRound();
			await store.createSpawnedSteps(spawn);

			expect(await store.createSpawnedSteps(spawn)).toEqual([]);

			expect(await loadSpawned(stepId)).toHaveLength(2);
		});

		it('creates nothing when no target nodes are given', async () => {
			const { stepId, spawn } = await seedRound();

			expect(await store.createSpawnedSteps({ ...spawn, nodeIds: [] })).toEqual([]);

			expect(await loadSpawned(stepId)).toEqual([]);
		});

		it.each<ExecutionStatus>(['completed', 'failed', 'cancelled'])(
			'creates nothing in a %s execution',
			async (executionStatus) => {
				const { stepId, spawn } = await seedRound(executionStatus);

				expect(await store.createSpawnedSteps(spawn)).toEqual([]);

				expect(await loadSpawned(stepId)).toEqual([]);
			},
		);

		it('creates nothing once a graph step of the execution has failed', async () => {
			const { executionId, stepId, spawn } = await seedRound();
			const steps = dataSource.getRepository(WorkflowStepExecution);
			await steps.save(
				steps.create({ executionId, nodeId: 'other', iteration: 0, status: 'failed' }),
			);

			expect(await store.createSpawnedSteps(spawn)).toEqual([]);

			expect(await loadSpawned(stepId)).toEqual([]);
		});

		it('waits out a concurrently committing end of the execution and creates nothing', async () => {
			const { executionId, stepId, spawn } = await seedRound();
			const runner = dataSource.createQueryRunner();
			await runner.connect();
			await runner.startTransaction();
			await runner.query("UPDATE workflow_execution SET status = 'cancelled' WHERE id = $1", [
				executionId,
			]);

			const creating = store.createSpawnedSteps(spawn);
			try {
				await waitUntilQueryBlocksOnLock('FOR SHARE');
				await runner.commitTransaction();
			} finally {
				if (runner.isTransactionActive) await runner.rollbackTransaction();
				await runner.release();
				await Promise.allSettled([creating]);
			}

			expect(await creating).toEqual([]);
			expect(await loadSpawned(stepId)).toEqual([]);
		});
	});

	it('leaves a round wait to the engine: the deadline sweep neither sees nor resumes it', async () => {
		const { stepId } = await seedRunningStep();
		await store.recordRound(stepId, 1, round);

		expect(await store.nextWaitDeadline()).toBeNull();
		const resumed = await store.resumeDueSteps(new Date('2999-01-01T00:00:00.000Z'), 100);

		expect(resumed.map((due) => due.id)).not.toContain(stepId);
		const step = await loadStep(stepId);
		expect(step.status).toBe('waiting');
		expect(step.waitDeclaration).toEqual({ round: 0 });
	});
});
