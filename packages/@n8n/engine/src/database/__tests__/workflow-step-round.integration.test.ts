import type { DataSource, QueryRunner } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type {
	ActionsDeclaration,
	ExecutionStatus,
	StepStatus,
} from '../../execution/execution.types';
import type { NewSpawnedSteps } from '../../execution/step-store';
import { createDataSource } from '../data-source';
import { WorkflowExecution, WorkflowStepExecution, WorkflowStepRound } from '../entities';
import { generateId } from '../generate-id';
import { TypeOrmStepStore } from '../typeorm-step-store';

const round: ActionsDeclaration = {
	actions: [
		{
			nodeId: 'tool-a',
			inputs: { kind: 'inputItem', itemIndex: 0 },
			context: { id: 1 },
		},
		{ nodeId: 'tool-b', inputs: { kind: 'inputItem', itemIndex: 1 }, context: null },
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
		expect(step.staleAfter).toBeInstanceOf(Date);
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
			const spawn: NewSpawnedSteps = {
				executionId,
				declaringStepId: stepId,
				iteration: 2,
				round: 0,
				steps: [
					{ nodeId: 'tool-a', status: 'queued' },
					{ nodeId: 'tool-b', status: 'completed', outputs: [[{ json: { seeded: true } }]] },
				],
			};
			return { executionId, stepId, spawn };
		}

		const loadSpawned = async (declaringStepId: string) =>
			await dataSource
				.getRepository(WorkflowStepExecution)
				.find({ where: { declaringStepId }, order: { position: 'ASC' } });

		it('creates one spawned step for each action, keyed by its position, queued or completed with its seeded outputs', async () => {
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
				expect.objectContaining({
					nodeId: 'tool-b',
					position: 1,
					status: 'completed',
					outputs: [[{ json: { seeded: true } }]],
				}),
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

			expect(await store.createSpawnedSteps({ ...spawn, steps: [] })).toEqual([]);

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

		it('creates the steps while a graph step of the execution has failed', async () => {
			// Only the orchestrator ends the execution, when it handles the failure.
			const { executionId, spawn } = await seedRound();
			const steps = dataSource.getRepository(WorkflowStepExecution);
			await steps.save(
				steps.create({ executionId, nodeId: 'other', iteration: 0, status: 'failed' }),
			);

			expect(await store.createSpawnedSteps(spawn)).toHaveLength(spawn.steps.length);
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

	describe('continuing the declaring step', () => {
		async function seedSpawnedRound(status: StepStatus) {
			const { executionId, stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, round);
			const [first, second] = await store.createSpawnedSteps({
				executionId,
				declaringStepId: stepId,
				iteration: 0,
				round: 0,
				steps: [
					{ nodeId: 'tool-a', status: 'queued' },
					{ nodeId: 'tool-b', status: 'queued' },
				],
			});
			const steps = dataSource.getRepository(WorkflowStepExecution);
			await steps.update(
				{ id: first.id },
				{ status: 'completed', outputs: [[{ json: { a: 1 } }]] },
			);
			await steps.update(
				{ id: second.id },
				{ status, error: status === 'failed' ? { name: 'Error', message: 'boom' } : null },
			);
			return { stepId };
		}

		it.each<[StepStatus, number]>([
			['running', 1],
			['cancelled', 1],
			['failed', 2],
		])(
			'counts the actions of round 0 and its spawned steps with an outcome when one action is %s',
			async (status, settled) => {
				const { stepId } = await seedSpawnedRound(status);

				expect(await store.loadRoundProgress(stepId, 0)).toEqual({
					actionCount: 2,
					settledCount: settled,
				});
				expect(await store.loadRoundProgress(stepId, 1)).toBeNull();
			},
		);

		it('counts zero actions and zero settled steps for a round without actions', async () => {
			const { stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, { actions: [], payload: 'empty' });

			expect(await store.loadRoundProgress(stepId, 0)).toEqual({
				actionCount: 0,
				settledCount: 0,
			});
		});

		it('reads the spawned steps of a round through the spawned-step key index', async () => {
			const { stepId } = await seedSpawnedRound('completed');
			const query = vi.spyOn(dataSource.manager, 'query').mockResolvedValueOnce([]);
			await store.loadRoundProgress(stepId, 0);
			const [sql, parameters] = query.mock.calls[0];
			query.mockRestore();

			// A few rows fit in one page, and there the planner reads the whole
			// table instead of an index. Disabling that shows which index the
			// query can use. `SET LOCAL` ends with the transaction, so the pooled
			// connection does not keep it.
			const session = dataSource.createQueryRunner();
			try {
				await session.startTransaction();
				await session.query('SET LOCAL enable_seqscan = off');
				const [row]: Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }> = await session.query(
					`EXPLAIN (FORMAT JSON) ${sql}`,
					parameters,
				);
				expect(indexNames(row['QUERY PLAN'][0].Plan)).toContain(
					'uniq_workflow_step_execution_spawned_key',
				);
			} finally {
				if (session.isTransactionActive) await session.rollbackTransaction();
				await session.release();
			}
		});

		it('wakes a step waiting on round 0 once across two concurrent calls, with a new queued threshold and the same attempt', async () => {
			const { stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, round);
			await dataSource.getRepository(WorkflowStepExecution).update({ id: stepId }, { attempt: 2 });
			const staleness = { queuedMs: 10_000, runningStepMs: 50_000 };
			const stalenessStore = new TypeOrmStepStore(
				dataSource.getRepository(WorkflowStepExecution),
				staleness,
			);

			const before = Date.now();
			const woken = await Promise.all([
				stalenessStore.resumeAfterRound(stepId, 0),
				stalenessStore.resumeAfterRound(stepId, 0),
			]);
			const after = Date.now();

			expect(woken.sort()).toEqual([false, true]);
			const step = await loadStep(stepId);
			expect(step.status).toBe('queued');
			expect(step.resumeCause).toEqual({ kind: 'round', round: 0 });
			expect(step.staleAfter?.getTime()).toBeGreaterThanOrEqual(before + staleness.queuedMs);
			expect(step.staleAfter?.getTime()).toBeLessThanOrEqual(after + staleness.queuedMs);
			expect(step.attempt).toBe(2);
		});

		it.each<[string, StepStatus, number]>([
			['waits on round 1', 'waiting', 1],
			['is running', 'running', 0],
			['was cancelled', 'cancelled', 0],
		])('does not wake a step for round 0 that %s', async (_, status, waitRound) => {
			const { stepId } = await seedRunningStep();
			await dataSource
				.getRepository(WorkflowStepExecution)
				.update({ id: stepId }, { status, waitDeclaration: { round: waitRound } });

			expect(await store.resumeAfterRound(stepId, 0)).toBe(false);

			expect((await loadStep(stepId)).status).toBe(status);
		});

		async function seedWaitingDeclaringStep() {
			const { executionId, stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, round);
			return { executionId, stepId, before: await loadStep(stepId) };
		}

		// A late settlement can still see the execution live, and so try to wake
		// the declaring step after the stop wrote the execution row but before it
		// cancelled the pending steps.
		it.each<ExecutionStatus>(['completed', 'failed', 'cancelled'])(
			'does not wake or change a step waiting on round 0 in a %s execution',
			async (executionStatus) => {
				const { executionId, stepId, before } = await seedWaitingDeclaringStep();
				await dataSource
					.getRepository(WorkflowExecution)
					.update({ id: executionId }, { status: executionStatus });

				expect(await store.resumeAfterRound(stepId, 0)).toBe(false);

				expect(await loadStep(stepId)).toEqual(before);
			},
		);

		it('waits out a concurrently committing end of the execution and does not wake the step', async () => {
			const { executionId, stepId, before } = await seedWaitingDeclaringStep();
			const runner = dataSource.createQueryRunner();
			await runner.connect();
			await runner.startTransaction();
			await runner.query("UPDATE workflow_execution SET status = 'cancelled' WHERE id = $1", [
				executionId,
			]);

			const resuming = store.resumeAfterRound(stepId, 0);
			try {
				await waitUntilQueryBlocksOnLock('FOR SHARE');
				await runner.commitTransaction();
			} finally {
				if (runner.isTransactionActive) await runner.rollbackTransaction();
				await runner.release();
				await Promise.allSettled([resuming]);
			}

			expect(await resuming).toBe(false);
			expect(await loadStep(stepId)).toEqual(before);
		});

		it('loads the rounds of a step in round order, and the outcomes of its spawned steps', async () => {
			const { stepId } = await seedSpawnedRound('failed');
			await setStatus(stepId, 'running');
			await store.recordRound(stepId, 1, { actions: [], payload: 'second' });

			expect(await store.loadRounds(stepId)).toEqual([
				{ round: 0, ...round },
				{ round: 1, actions: [], payload: 'second' },
			]);
			expect(await store.loadSpawnedStepOutcomes(stepId)).toEqual([
				{
					round: 0,
					position: 0,
					status: 'completed',
					outputs: [[{ json: { a: 1 } }]],
					error: null,
				},
				{
					round: 0,
					position: 1,
					status: 'failed',
					outputs: null,
					error: { name: 'Error', message: 'boom' },
				},
			]);
		});
	});

	describe('a round that has not started', () => {
		const farFuture = new Date('2999-01-01T00:00:00.000Z');

		it('finds a step waiting on a round until the round is acknowledged as started', async () => {
			const { executionId, stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, round);
			const { staleAfter } = await loadStep(stepId);

			expect(await store.findStaleRoundSteps(farFuture, 500)).toContainEqual({
				id: stepId,
				executionId,
				staleAfter,
			});

			await store.acknowledgeStartedRound(stepId, 0);

			expect((await loadStep(stepId)).staleAfter).toBeNull();
			const stale = await store.findStaleRoundSteps(farFuture, 500);
			expect(stale.map(({ id }) => id)).not.toContain(stepId);
		});

		it('keeps the time of a step when the acknowledgement names another round', async () => {
			const { stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, round);

			await store.acknowledgeStartedRound(stepId, 1);

			expect((await loadStep(stepId)).staleAfter).toBeInstanceOf(Date);
		});

		it('renews the time only when the caller read the current time', async () => {
			const { stepId } = await seedRunningStep();
			await store.recordRound(stepId, 1, round);
			const { staleAfter } = await loadStep(stepId);
			if (!staleAfter) throw new Error('expected a stale-after time');

			expect(await store.renewRoundStep(stepId, new Date(0))).toBe(false);
			expect(await store.renewRoundStep(stepId, staleAfter)).toBe(true);
			expect(await store.renewRoundStep(stepId, staleAfter)).toBe(false);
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

interface PlanNode {
	'Index Name'?: string;
	Plans?: PlanNode[];
}

function indexNames(node: PlanNode): string[] {
	return [
		...(node['Index Name'] ? [node['Index Name']] : []),
		...(node.Plans ?? []).flatMap(indexNames),
	];
}
