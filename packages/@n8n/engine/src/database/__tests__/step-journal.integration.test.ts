import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDataSource } from '../data-source';
import { WorkflowExecution } from '../entities/workflow-execution.entity';
import { WorkflowStepExecution } from '../entities/workflow-step-execution.entity';
import { WorkflowStepJournal } from '../entities/workflow-step-journal.entity';
import { WorkflowStepRound } from '../entities/workflow-step-round.entity';
import { generateId } from '../generate-id';
import { CreateWorkflowStepJournal1796688000000 } from '../migrations/1796688000000-CreateWorkflowStepJournal';
import { TypeOrmExecutionViewStore } from '../typeorm-execution-view-store';
import { TypeOrmStepJournalStore } from '../typeorm-step-journal-store';
import { migrate, waitUntilBlockedOnLock } from './migration-helpers';

describe('workflow_step_journal (integration)', () => {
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

	function journalStore(): TypeOrmStepJournalStore {
		return new TypeOrmStepJournalStore(dataSource.getRepository(WorkflowStepJournal));
	}

	async function createStep(): Promise<{ executionId: string; stepId: string }> {
		const executions = dataSource.getRepository(WorkflowExecution);
		const execution = await executions.save(
			executions.create({
				id: generateId(),
				workflowId: 'wf-1',
				status: 'running',
				mode: 'production',
				graph: { nodes: [], edges: [] },
				workflow: {},
				triggerOutputs: null,
				callerContext: { hostMode: 'trigger' },
				responseExpectation: { kind: 'none' },
				finishedAt: null,
			}),
		);
		const steps = dataSource.getRepository(WorkflowStepExecution);
		const step = await steps.save(
			steps.create({ executionId: execution.id, nodeId: 'agent', status: 'running' }),
		);
		return { executionId: execution.id, stepId: step.id };
	}

	async function loadEntries(executionId: string) {
		return await dataSource
			.getRepository(WorkflowStepJournal)
			.find({ where: { executionId }, order: { id: 'ASC' } });
	}

	async function restoreNewestSchema(): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.connect();
		try {
			if (!(await queryRunner.hasTable('workflow_step_journal')))
				await migrate(queryRunner, new CreateWorkflowStepJournal1796688000000(), 'up');
		} finally {
			await queryRunner.release();
		}
	}

	it('appends the payloads of one call in one insert in list order, each as the JSON value it was given', async () => {
		const { executionId, stepId } = await createStep();
		const repo = dataSource.getRepository(WorkflowStepJournal);
		const query = vi.spyOn(repo, 'query');

		const written = await new TypeOrmStepJournalStore(repo).appendEntries(executionId, stepId, 2, [
			{ call: 1 },
			'text',
			null,
			[1, 2],
		]);

		expect(query).toHaveBeenCalledTimes(1);
		expect(written).toEqual({ attempt: 2, round: 0 });
		const entries = await loadEntries(executionId);
		expect(entries.map(({ payload }) => payload)).toEqual([{ call: 1 }, 'text', null, [1, 2]]);
		expect(entries.map(({ stepId: id, attempt, round }) => ({ id, attempt, round }))).toEqual(
			Array.from({ length: 4 }, () => ({ id: stepId, attempt: 2, round: 0 })),
		);
		expect(entries[0].createdAt).toBeInstanceOf(Date);
		const types: Array<{ type: string }> = await dataSource.query(
			'SELECT jsonb_typeof(payload) AS type FROM workflow_step_journal WHERE execution_id = $1 ORDER BY id',
			[executionId],
		);
		expect(types.map(({ type }) => type)).toEqual(['object', 'string', 'null', 'array']);
	});

	it('reads the entries with the steps of the execution, in the order of the writes, and no entry of another execution', async () => {
		const { executionId, stepId } = await createStep();
		const other = await createStep();
		await journalStore().appendEntries(executionId, stepId, 1, [{ call: 1 }, { call: 2 }]);
		await journalStore().appendEntries(other.executionId, other.stepId, 1, [{ call: 'other' }]);
		await journalStore().appendEntries(executionId, stepId, 2, [{ call: 3 }]);
		const viewStore = new TypeOrmExecutionViewStore(
			dataSource.getRepository(WorkflowExecution),
			dataSource.getRepository(WorkflowStepExecution),
		);

		const { steps, journal } = await viewStore.loadExecutionWithStepsView(executionId);

		expect(steps.map(({ id }) => id)).toEqual([stepId]);
		expect(journal).toEqual([
			{
				id: expect.any(String),
				stepId,
				attempt: 1,
				round: 0,
				payload: { call: 1 },
				createdAt: expect.any(String),
			},
			{
				id: expect.any(String),
				stepId,
				attempt: 1,
				round: 0,
				payload: { call: 2 },
				createdAt: expect.any(String),
			},
			{
				id: expect.any(String),
				stepId,
				attempt: 2,
				round: 0,
				payload: { call: 3 },
				createdAt: expect.any(String),
			},
		]);
	});

	it('reads an empty journal for an execution without entries', async () => {
		const { executionId } = await createStep();
		const viewStore = new TypeOrmExecutionViewStore(
			dataSource.getRepository(WorkflowExecution),
			dataSource.getRepository(WorkflowStepExecution),
		);

		expect((await viewStore.loadExecutionWithStepsView(executionId)).journal).toEqual([]);
	});

	it('writes nothing and runs no query for an empty list', async () => {
		const { executionId, stepId } = await createStep();
		const repo = dataSource.getRepository(WorkflowStepJournal);
		const query = vi.spyOn(repo, 'query');

		const written = await new TypeOrmStepJournalStore(repo).appendEntries(
			executionId,
			stepId,
			1,
			[],
		);

		expect(written).toBeNull();
		expect(query).not.toHaveBeenCalled();
		expect(await loadEntries(executionId)).toEqual([]);
	});

	it('labels an entry with round 1 when its step has one round row, and an entry of another step of the execution with round 0', async () => {
		const { executionId, stepId } = await createStep();
		const steps = dataSource.getRepository(WorkflowStepExecution);
		const { id: otherStepId } = await steps.save(
			steps.create({ executionId, nodeId: 'other', status: 'running' }),
		);
		const rounds = dataSource.getRepository(WorkflowStepRound);
		await rounds.save(rounds.create({ stepId, executionId, round: 0, actions: [], payload: {} }));

		expect(await journalStore().appendEntries(executionId, stepId, 1, [{ call: 1 }])).toEqual({
			attempt: 1,
			round: 1,
		});
		expect(await journalStore().appendEntries(executionId, otherStepId, 1, [{ call: 2 }])).toEqual({
			attempt: 1,
			round: 0,
		});

		const entries = await loadEntries(executionId);
		expect(entries.map(({ stepId: id, round }) => ({ id, round }))).toEqual([
			{ id: stepId, round: 1 },
			{ id: otherStepId, round: 0 },
		]);
	});

	it('rejects an append for an execution that does not exist', async () => {
		const { stepId } = await createStep();

		await expect(
			journalStore().appendEntries(generateId(), stepId, 1, [{ call: 2 }]),
		).rejects.toThrow('fk_workflow_step_journal_execution');
	});

	it('the migration of the journal drops a table that has rows and creates it again with only the primary key and the index on (execution_id, id)', async () => {
		const { executionId, stepId } = await createStep();
		await journalStore().appendEntries(executionId, stepId, 1, [{ call: 1 }]);
		const journalIndexes = async (): Promise<string[]> => {
			const rows: Array<{ indexdef: string }> = await dataSource.query(
				"SELECT indexdef FROM pg_indexes WHERE tablename = 'workflow_step_journal' ORDER BY indexname",
			);
			return rows.map(({ indexdef }) => indexdef);
		};

		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.connect();
		try {
			await migrate(queryRunner, new CreateWorkflowStepJournal1796688000000(), 'down');

			expect(await queryRunner.hasTable('workflow_step_journal')).toBe(false);
		} finally {
			await queryRunner.release();
			await restoreNewestSchema();
		}

		expect(await journalIndexes()).toEqual([
			expect.stringMatching(/^CREATE UNIQUE INDEX "PK_\w+" .* \(id\)$/),
			expect.stringContaining(
				'idx_workflow_step_journal_execution_id_id ON public.workflow_step_journal USING btree (execution_id, id)',
			),
		]);
		await journalStore().appendEntries(executionId, stepId, 1, [{ call: 2 }]);
		expect((await loadEntries(executionId)).map(({ payload }) => payload)).toEqual([{ call: 2 }]);
	});

	/**
	 * The delete of an execution locks `workflow_execution` first and then, in
	 * its cascade, the journal. `down` deadlocks with it if `down` locks the
	 * journal first.
	 */
	it.each(['up', 'down'] as const)(
		'the migration of the journal runs %s while an execution is deleted',
		async (direction) => {
			const { executionId, stepId } = await createStep();
			await journalStore().appendEntries(executionId, stepId, 1, [{ call: 1 }]);

			const migrationRunner = dataSource.createQueryRunner();
			const deletion = dataSource.createQueryRunner();
			await migrationRunner.connect();
			await deletion.connect();
			let migrating: Promise<void> | undefined;
			try {
				if (direction === 'up')
					await migrate(migrationRunner, new CreateWorkflowStepJournal1796688000000(), 'down');
				const [{ pid }] = (await migrationRunner.query('SELECT pg_backend_pid() AS pid')) as Array<{
					pid: number;
				}>;

				await deletion.startTransaction();
				await deletion.query('LOCK TABLE workflow_execution IN ROW EXCLUSIVE MODE');

				migrating = migrate(
					migrationRunner,
					new CreateWorkflowStepJournal1796688000000(),
					direction,
				);
				// Avoids an unhandled rejection when a deadlock ends the migration before the await below.
				migrating.catch(() => {});
				await waitUntilBlockedOnLock(dataSource, pid);

				await deletion.query('DELETE FROM workflow_execution WHERE id = $1', [executionId]);
				await deletion.commitTransaction();
				await migrating;
			} finally {
				// An open transaction keeps its locks, and the migration would never settle.
				if (deletion.isTransactionActive) await deletion.rollbackTransaction();
				await deletion.release();
				await Promise.allSettled([migrating]);
				await migrationRunner.release();
				await restoreNewestSchema();
			}

			expect(
				await dataSource.getRepository(WorkflowExecution).findOne({ where: { id: executionId } }),
			).toBeNull();
		},
	);
});
