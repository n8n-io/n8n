import type { DataSource, QueryRunner } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { RecordedRun } from '../../dependencies';
import type { StepKind, StepSlots, StepStatus } from '../../execution/execution.types';
import { createDataSource } from '../data-source';
import { WorkflowExecution } from '../entities/workflow-execution.entity';
import { WorkflowStepExecution } from '../entities/workflow-step-execution.entity';
import { WorkflowStepRound } from '../entities/workflow-step-round.entity';
import { generateId } from '../generate-id';
import { AddStepKindsAndWorkflowStepRound1796083200000 } from '../migrations/1796083200000-AddStepKindsAndWorkflowStepRound';
import { TypeOrmExecutionViewStore } from '../typeorm-execution-view-store';
import { TypeOrmStepStore } from '../typeorm-step-store';

type DeclaredKind = Exclude<StepKind, 'graph'>;

const DECLARED_KINDS: DeclaredKind[] = ['spawned', 'recorded'];

describe('step kinds and workflow_step_round (integration)', () => {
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

	function stepStore(): TypeOrmStepStore {
		return new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
	}

	function viewStore(): TypeOrmExecutionViewStore {
		return new TypeOrmExecutionViewStore(
			dataSource.getRepository(WorkflowExecution),
			dataSource.getRepository(WorkflowStepExecution),
		);
	}

	async function createExecution(): Promise<string> {
		const repo = dataSource.getRepository(WorkflowExecution);
		const execution = repo.create({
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
		});
		await repo.save(execution);
		return execution.id;
	}

	/** Fixture-only: seeds a graph step in any status. */
	async function seedGraphStep(record: {
		executionId: string;
		nodeId: string;
		iteration?: number;
		status: StepStatus;
		outputs?: StepSlots;
	}): Promise<{ id: string }> {
		const repo = dataSource.getRepository(WorkflowStepExecution);
		const row = await repo.save(repo.create(record));
		return { id: row.id };
	}

	/**
	 * Fixture-only: seeds a spawned or a recorded step in any status. The store
	 * writes recorded steps only with the outcome of their declaring step, so
	 * the row goes in through the repository.
	 */
	async function seedDeclaredStep(record: {
		executionId: string;
		kind: DeclaredKind;
		declaringStepId: string;
		nodeId: string;
		iteration?: number;
		round?: number;
		position?: number;
		attempt?: number;
		status: StepStatus;
		outputs?: StepSlots;
	}): Promise<{ id: string }> {
		const repo = dataSource.getRepository(WorkflowStepExecution);
		const row = await repo.save(repo.create({ round: 0, position: 0, ...record }));
		return { id: row.id };
	}

	async function insertRawStep(
		executionId: string,
		columns: {
			kind: string;
			declaringStepId: string | null;
			round: number | null;
			position: number | null;
		},
	): Promise<void> {
		await dataSource.query(
			`INSERT INTO workflow_step_execution
				(id, execution_id, node_id, iteration, status, kind, declaring_step_id, round, position)
			 VALUES ($1, $2, $3, 0, 'queued', $4, $5, $6, $7)`,
			[
				generateId(),
				executionId,
				`node-${generateId()}`,
				columns.kind,
				columns.declaringStepId,
				columns.round,
				columns.position,
			],
		);
	}

	async function saveRound(record: {
		stepId: string;
		executionId: string;
		round: number;
	}): Promise<void> {
		const repo = dataSource.getRepository(WorkflowStepRound);
		await repo.save(repo.create({ ...record, actions: [], payload: {} }));
	}

	/** Runs the migration of the step kinds in a transaction, as `runMigrations` does. */
	async function migrate(queryRunner: QueryRunner, direction: 'up' | 'down'): Promise<void> {
		const migration = new AddStepKindsAndWorkflowStepRound1796083200000();
		await queryRunner.startTransaction();
		try {
			await migration[direction](queryRunner);
			await queryRunner.commitTransaction();
		} catch (error) {
			await queryRunner.rollbackTransaction();
			throw error;
		}
	}

	/**
	 * The other tests need the schema of the newest migration. A new query runner,
	 * because a query runner caches the tables it changed, also in a transaction
	 * that rolled back.
	 */
	async function restoreNewestSchema(): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.connect();
		try {
			if (!(await queryRunner.hasTable('workflow_step_round'))) await migrate(queryRunner, 'up');
		} finally {
			await queryRunner.release();
		}
	}

	async function waitUntilBlockedOnLock(pid: number): Promise<void> {
		for (let attempt = 0; attempt < 500; attempt++) {
			const [{ blocked }] = await dataSource.query<Array<{ blocked: number }>>(
				`SELECT count(*)::int AS blocked FROM pg_stat_activity
				 WHERE pid = $1 AND wait_event_type = 'Lock'`,
				[pid],
			);
			if (blocked > 0) return;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`The backend ${pid} did not block on a lock`);
	}

	async function indexDefinition(name: string): Promise<string | undefined> {
		const rows: Array<{ indexdef: string }> = await dataSource.query(
			'SELECT indexdef FROM pg_indexes WHERE indexname = $1',
			[name],
		);
		return rows[0]?.indexdef;
	}

	describe('schema', () => {
		it('gives a step created by the store the graph kind and no declaring step, round or position', async () => {
			const executionId = await createExecution();
			const [{ id }] = await stepStore().createGraphSteps(executionId, [
				{ nodeId: 'a', iteration: 0, status: 'queued' },
			]);

			const row = await dataSource
				.getRepository(WorkflowStepExecution)
				.findOneOrFail({ where: { id } });

			expect(row).toMatchObject({
				kind: 'graph',
				declaringStepId: null,
				round: null,
				position: null,
			});
		});

		it('gives a row that does not name a kind the graph kind', async () => {
			const executionId = await createExecution();
			const id = generateId();

			// As a process with the code before the migration inserts a step.
			await dataSource.query(
				`INSERT INTO workflow_step_execution (id, execution_id, node_id, iteration, status)
				 VALUES ($1, $2, 'a', 0, 'queued')`,
				[id, executionId],
			);

			const [row]: Array<{ kind: string }> = await dataSource.query(
				'SELECT kind FROM workflow_step_execution WHERE id = $1',
				[id],
			);
			expect(row.kind).toBe('graph');
		});

		it.each([
			{
				violation: 'an unknown kind',
				columns: { kind: 'other', declaringStepId: null, round: null, position: null },
			},
			{
				violation: 'a graph step with a round',
				columns: { kind: 'graph', declaringStepId: null, round: 0, position: null },
			},
			{
				violation: 'a graph step with a position',
				columns: { kind: 'graph', declaringStepId: null, round: null, position: 0 },
			},
			{
				violation: 'a spawned step without a round',
				columns: { kind: 'spawned', round: null, position: 0 },
			},
			{
				violation: 'a spawned step without a position',
				columns: { kind: 'spawned', round: 0, position: null },
			},
			{
				violation: 'a recorded step without a declaring step',
				columns: { kind: 'recorded', declaringStepId: null, round: 0, position: 0 },
			},
		])('rejects $violation', async ({ columns }) => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });

			await expect(
				insertRawStep(executionId, { declaringStepId: declaring.id, ...columns }),
			).rejects.toThrow('chk_workflow_step_execution_kind');
		});

		it('rejects a graph step with a declaring step', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });

			await expect(
				insertRawStep(executionId, {
					kind: 'graph',
					declaringStepId: declaring.id,
					round: null,
					position: null,
				}),
			).rejects.toThrow('chk_workflow_step_execution_kind');
		});

		it.each(DECLARED_KINDS)(
			'accepts a %s step with a declaring step, round and position',
			async (kind) => {
				const executionId = await createExecution();
				const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });

				await expect(
					insertRawStep(executionId, {
						kind,
						declaringStepId: declaring.id,
						round: 0,
						position: 0,
					}),
				).resolves.toBeUndefined();
			},
		);

		it('rejects a declaring step that does not exist', async () => {
			const executionId = await createExecution();

			await expect(
				insertRawStep(executionId, {
					kind: 'spawned',
					declaringStepId: generateId(),
					round: 0,
					position: 0,
				}),
			).rejects.toThrow('fk_workflow_step_execution_declaring_step');
		});

		it('keys a node and iteration once among graph steps only', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			await seedGraphStep({ executionId, nodeId: 'tool', status: 'completed', outputs: [] });

			// A spawned and a recorded step of the same node and iteration are not
			// graph steps, so the graph key does not apply to them.
			await seedDeclaredStep({
				executionId,
				kind: 'spawned',
				declaringStepId: declaring.id,
				nodeId: 'tool',
				status: 'queued',
			});
			await seedDeclaredStep({
				executionId,
				kind: 'spawned',
				declaringStepId: declaring.id,
				nodeId: 'tool',
				position: 1,
				status: 'queued',
			});
			await seedDeclaredStep({
				executionId,
				kind: 'recorded',
				declaringStepId: declaring.id,
				nodeId: 'tool',
				status: 'completed',
				outputs: [],
			});

			await expect(
				seedGraphStep({ executionId, nodeId: 'tool', status: 'queued' }),
			).rejects.toThrow('uniq_workflow_step_execution_execution_id_node_id_iteration');
		});

		it('keys a recorded step by its declaring step, attempt, round and position', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			const declared = {
				executionId,
				kind: 'recorded' as const,
				declaringStepId: declaring.id,
				status: 'completed' as const,
			};
			await seedDeclaredStep({ ...declared, nodeId: 'tool-a', round: 0, position: 0 });
			// Another position, round or attempt is another key.
			await seedDeclaredStep({ ...declared, nodeId: 'tool-a', round: 0, position: 1 });
			await seedDeclaredStep({ ...declared, nodeId: 'tool-a', round: 1, position: 0 });
			await seedDeclaredStep({
				...declared,
				nodeId: 'tool-a',
				round: 0,
				position: 0,
				attempt: 2,
			});

			await expect(
				seedDeclaredStep({ ...declared, nodeId: 'tool-b', round: 0, position: 0 }),
			).rejects.toThrow('uniq_workflow_step_execution_recorded_key');
		});

		it('keys a spawned step by its declaring step, round and position, not by its attempt', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			const declared = {
				executionId,
				kind: 'spawned' as const,
				declaringStepId: declaring.id,
				status: 'queued' as const,
			};
			await seedDeclaredStep({ ...declared, nodeId: 'tool-a', round: 0, position: 0 });
			// Another position or round is another key.
			await seedDeclaredStep({ ...declared, nodeId: 'tool-a', round: 0, position: 1 });
			await seedDeclaredStep({ ...declared, nodeId: 'tool-a', round: 1, position: 0 });

			await expect(
				seedDeclaredStep({ ...declared, nodeId: 'tool-b', round: 0, position: 0 }),
			).rejects.toThrow('uniq_workflow_step_execution_spawned_key');
			await expect(
				seedDeclaredStep({ ...declared, nodeId: 'tool-a', round: 0, position: 0, attempt: 2 }),
			).rejects.toThrow('uniq_workflow_step_execution_spawned_key');
		});

		it('keeps the key of a spawned step when the sweeper requeues it', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			const declared = {
				executionId,
				kind: 'spawned' as const,
				declaringStepId: declaring.id,
				nodeId: 'tool',
				round: 0,
				position: 0,
			};
			const { id } = await seedDeclaredStep({ ...declared, status: 'queued' });
			const store = stepStore();
			await store.claimStep(id);
			const [{ stale_after: staleAfter }]: Array<{ stale_after: Date }> = await dataSource.query(
				'SELECT stale_after FROM workflow_step_execution WHERE id = $1',
				[id],
			);
			expect(await store.requeueStaleRunningStep(id, staleAfter)).toBe(true);
			expect(await store.loadStep(id)).toMatchObject({ status: 'queued', attempt: 2 });

			// A replay of the round inserts the action again, at the first attempt.
			await expect(seedDeclaredStep({ ...declared, status: 'queued' })).rejects.toThrow(
				'uniq_workflow_step_execution_spawned_key',
			);
		});

		it('keys spawned and recorded steps apart, so both can have the same position', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });

			await seedDeclaredStep({
				executionId,
				kind: 'spawned',
				declaringStepId: declaring.id,
				nodeId: 'tool',
				status: 'queued',
			});
			await expect(
				seedDeclaredStep({
					executionId,
					kind: 'recorded',
					declaringStepId: declaring.id,
					nodeId: 'model',
					status: 'completed',
					outputs: [],
				}),
			).resolves.toBeDefined();
		});

		it('keys a round by its step and round number', async () => {
			const executionId = await createExecution();
			const step = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			await saveRound({ stepId: step.id, executionId, round: 0 });
			await saveRound({ stepId: step.id, executionId, round: 1 });

			await expect(
				dataSource.query(
					`INSERT INTO workflow_step_round (step_id, round, execution_id, actions, payload)
					 VALUES ($1, 0, $2, '[]', '{}')`,
					[step.id, executionId],
				),
			).rejects.toThrow('duplicate key');

			const rounds = await dataSource
				.getRepository(WorkflowStepRound)
				.find({ where: { stepId: step.id }, order: { round: 'ASC' } });
			expect(rounds.map(({ round }) => round)).toEqual([0, 1]);
			expect(rounds[0].createdAt).toBeInstanceOf(Date);
		});

		it('deletes the rounds and the declared steps of a step with the step', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			await saveRound({ stepId: declaring.id, executionId, round: 0 });
			const spawned = await seedDeclaredStep({
				executionId,
				kind: 'spawned',
				declaringStepId: declaring.id,
				nodeId: 'sub-agent',
				status: 'waiting',
			});
			// A spawned step can declare steps of its own.
			await saveRound({ stepId: spawned.id, executionId, round: 0 });
			await seedDeclaredStep({
				executionId,
				kind: 'spawned',
				declaringStepId: spawned.id,
				nodeId: 'tool',
				status: 'queued',
			});
			await seedDeclaredStep({
				executionId,
				kind: 'recorded',
				declaringStepId: declaring.id,
				nodeId: 'model',
				status: 'completed',
				outputs: [],
			});
			const other = await seedGraphStep({ executionId, nodeId: 'other', status: 'completed' });

			await dataSource.getRepository(WorkflowStepExecution).delete({ id: declaring.id });

			const steps = await dataSource
				.getRepository(WorkflowStepExecution)
				.find({ where: { executionId } });
			expect(steps.map(({ id }) => id)).toEqual([other.id]);
			expect(
				await dataSource.getRepository(WorkflowStepRound).count({ where: { executionId } }),
			).toBe(0);
		});

		it('deletes the rounds and the declared steps of an execution with the execution', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			await saveRound({ stepId: declaring.id, executionId, round: 0 });
			for (const kind of DECLARED_KINDS) {
				await seedDeclaredStep({
					executionId,
					kind,
					declaringStepId: declaring.id,
					nodeId: 'tool',
					status: 'completed',
					outputs: [],
				});
			}

			await dataSource.getRepository(WorkflowExecution).delete({ id: executionId });

			expect(
				await dataSource.getRepository(WorkflowStepExecution).count({ where: { executionId } }),
			).toBe(0);
			expect(
				await dataSource.getRepository(WorkflowStepRound).count({ where: { executionId } }),
			).toBe(0);
		});

		it('rejects a round of a step that does not exist', async () => {
			const executionId = await createExecution();

			await expect(saveRound({ stepId: generateId(), executionId, round: 0 })).rejects.toThrow(
				'fk_workflow_step_round_step',
			);
		});
	});

	/**
	 * Spawned and recorded steps do not follow from the graph. Each case below
	 * fails when the filter on the kind is removed from the store method that it
	 * names.
	 */
	describe.each(DECLARED_KINDS)('a %s step', (kind) => {
		/** An execution with one waiting graph step that declared the steps. */
		async function setup(): Promise<{ executionId: string; declaringStepId: string }> {
			const executionId = await createExecution();
			const { id } = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			return { executionId, declaringStepId: id };
		}

		it('does not count as a settled step of the execution', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedGraphStep({ executionId, nodeId: 'trigger', status: 'completed', outputs: [] });
			const statuses: StepStatus[] = ['completed', 'failed', 'skipped', 'cancelled'];
			for (const [position, status] of statuses.entries()) {
				await seedDeclaredStep({
					executionId,
					kind,
					declaringStepId,
					nodeId: `tool-${status}`,
					position,
					status,
				});
			}

			expect(await stepStore().countSettledGraphSteps(executionId)).toBe(1);
		});

		it('does not fail the execution when it failed', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				status: 'failed',
			});

			expect(await stepStore().hasFailedGraphSteps(executionId)).toBe(false);
			expect(await stepStore().loadFailedGraphSteps(executionId)).toEqual([]);
		});

		it('is not reported as the failure of the execution', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				status: 'failed',
			});
			const graphFailure = await seedGraphStep({ executionId, nodeId: 'http', status: 'failed' });

			const failed = await stepStore().loadFailedGraphSteps(executionId);

			expect(failed.map(({ id }) => id)).toEqual([graphFailure.id]);
		});

		it('does not stop planning when it failed', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				status: 'failed',
			});

			const created = await stepStore().createGraphSteps(executionId, [
				{ nodeId: 'next', iteration: 0, status: 'queued' },
			]);

			expect(created).toEqual([{ id: expect.any(String) as string, nodeId: 'next', iteration: 0 }]);
		});

		it('does not stop a claim when it failed', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				status: 'failed',
			});
			const { id } = await seedGraphStep({ executionId, nodeId: 'next', status: 'queued' });

			expect(await stepStore().claimStep(id)).toMatchObject({ id, status: 'running' });
		});

		it('is not a planned step of its node', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				status: 'completed',
				outputs: [[{ json: { declared: true } }]],
			});
			const key = { nodeId: 'tool', iteration: 0 };

			expect(await stepStore().loadGraphStepsByKeys(executionId, [key])).toEqual({});
			expect(await stepStore().loadGraphStepSummariesByKeys(executionId, [key])).toEqual({});
			expect(await stepStore().loadLatestGraphStepSummaries(executionId, ['tool'])).toEqual({});
			expect(await stepStore().loadGraphStepsByNodeIds(executionId, ['tool'])).toEqual([]);
			expect(
				(await stepStore().loadAllGraphSteps(executionId)).map(({ nodeId }) => nodeId),
			).toEqual(['agent']);
		});

		it('does not hide the graph step of the same node and iteration', async () => {
			const { executionId, declaringStepId } = await setup();
			const graph = await seedGraphStep({
				executionId,
				nodeId: 'tool',
				status: 'completed',
				outputs: [[{ json: { graph: true } }]],
			});
			// A later iteration, so a read that does not filter the kind takes it as the latest.
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				iteration: 1,
				status: 'completed',
				outputs: [null],
			});
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				iteration: 0,
				position: 1,
				status: 'completed',
				outputs: [null],
			});
			const key = { nodeId: 'tool', iteration: 0 };

			const steps = await stepStore().loadGraphStepsByKeys(executionId, [key]);
			expect(Object.values(steps).map(({ id }) => id)).toEqual([graph.id]);
			const summaries = await stepStore().loadGraphStepSummariesByKeys(executionId, [key]);
			expect(Object.values(summaries)).toEqual([
				expect.objectContaining({ id: graph.id, filledOutputSlots: [true] }),
			]);
			const latest = await stepStore().loadLatestGraphStepSummaries(executionId, ['tool']);
			expect(latest.tool).toMatchObject({ id: graph.id, iteration: 0 });
			const byNode = await stepStore().loadGraphStepsByNodeIds(executionId, ['tool']);
			expect(byNode.map(({ id }) => id)).toEqual([graph.id]);
		});

		it('is not in the steps of the execution view', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				status: 'failed',
			});

			const { steps } = await viewStore().loadExecutionWithStepsView(executionId);

			expect(steps.map(({ nodeId }) => nodeId)).toEqual(['agent']);
		});

		it('is loaded with its kind, declaring step, round and position', async () => {
			const { executionId, declaringStepId } = await setup();
			const { id } = await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				round: 2,
				position: 3,
				status: 'queued',
			});

			expect(await stepStore().loadStep(id)).toMatchObject({
				id,
				kind,
				declaringStepId,
				round: 2,
				position: 3,
			});
			expect(await stepStore().loadStep(declaringStepId)).toMatchObject({
				kind: 'graph',
				declaringStepId: null,
				round: null,
				position: null,
			});
		});

		it('is claimed as a graph step is, and the claim returns its key', async () => {
			const { executionId, declaringStepId } = await setup();
			const { id } = await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId,
				nodeId: 'tool',
				round: 1,
				position: 2,
				status: 'queued',
			});

			expect(await stepStore().claimStep(id)).toMatchObject({
				id,
				status: 'running',
				kind,
				declaringStepId,
				round: 1,
				position: 2,
			});
		});
	});

	describe('recorded runs of a step', () => {
		const runs: RecordedRun[] = [
			{ nodeId: 'model', outputs: [[{ json: { response: 'hi', tokenUsage: { total: 7 } } }]] },
			{ nodeId: 'memory', outputs: [[{ json: { history: [] } }]] },
		];

		async function setup({ attempt = 1 }: { attempt?: number } = {}) {
			const executionId = await createExecution();
			const { id } = await seedGraphStep({
				executionId,
				nodeId: 'agent',
				iteration: 2,
				status: 'running',
			});
			await dataSource.getRepository(WorkflowStepExecution).update({ id }, { attempt });
			return { id, executionId, iteration: 2, attempt };
		}

		async function recordedRows(declaringStepId: string) {
			return await dataSource.getRepository(WorkflowStepExecution).find({
				where: { declaringStepId, kind: 'recorded' },
				order: { attempt: 'ASC', position: 'ASC' },
			});
		}

		it('writes one completed recorded step for each run, with the iteration and attempt of the declaring step', async () => {
			const step = await setup({ attempt: 3 });

			expect(await stepStore().recordRuns(step, { round: 0, runs })).toBe(true);

			const rows = await recordedRows(step.id);
			expect(
				rows.map((row) => ({
					executionId: row.executionId,
					nodeId: row.nodeId,
					iteration: row.iteration,
					attempt: row.attempt,
					kind: row.kind,
					round: row.round,
					position: row.position,
					status: row.status,
					outputs: row.outputs,
					error: row.error,
					waitDeclaration: row.waitDeclaration,
					staleAfter: row.staleAfter,
				})),
			).toEqual(
				runs.map(({ nodeId, outputs }, position) => ({
					executionId: step.executionId,
					nodeId,
					iteration: 2,
					attempt: 3,
					kind: 'recorded',
					round: 0,
					position,
					status: 'completed',
					outputs,
					error: null,
					waitDeclaration: null,
					// Nothing announces a recorded step, so no message can be lost.
					staleAfter: null,
				})),
			);
			// The declaring step is not touched.
			expect((await stepStore().loadStep(step.id)).status).toBe('running');
		});

		it('writes the round that the caller passes', async () => {
			const step = await setup();

			await stepStore().recordRuns(step, { round: 3, runs });

			const rows = await recordedRows(step.id);
			expect(rows.map(({ round, position }) => ({ round, position }))).toEqual([
				{ round: 3, position: 0 },
				{ round: 3, position: 1 },
			]);
		});

		it('writes nothing when there are no runs', async () => {
			const step = await setup();

			expect(await stepStore().recordRuns(step, { round: 0, runs: [] })).toBe(true);

			expect(await recordedRows(step.id)).toEqual([]);
		});

		it('keeps the runs of each attempt of a retried step', async () => {
			const step = await setup();
			await stepStore().recordRuns(step, { round: 0, runs: runs.slice(0, 1) });

			await stepStore().recordRuns({ ...step, attempt: 2 }, { round: 0, runs });

			const rows = await recordedRows(step.id);
			expect(rows.map(({ attempt, position, nodeId }) => ({ attempt, position, nodeId }))).toEqual([
				{ attempt: 1, position: 0, nodeId: 'model' },
				{ attempt: 2, position: 0, nodeId: 'model' },
				{ attempt: 2, position: 1, nodeId: 'memory' },
			]);
		});

		it('writes no run when one key of the attempt exists already', async () => {
			const step = await setup();
			// Takes the key of the second run.
			await seedDeclaredStep({
				executionId: step.executionId,
				kind: 'recorded',
				declaringStepId: step.id,
				nodeId: 'other',
				position: 1,
				status: 'completed',
				outputs: [],
			});

			await expect(stepStore().recordRuns(step, { round: 0, runs })).rejects.toThrow(
				'uniq_workflow_step_execution_declared_key',
			);

			expect((await recordedRows(step.id)).map(({ nodeId }) => nodeId)).toEqual(['other']);
		});

		it('returns false and writes nothing when the execution was deleted', async () => {
			const step = await setup();
			await dataSource.getRepository(WorkflowExecution).delete({ id: step.executionId });

			expect(await stepStore().recordRuns(step, { round: 0, runs })).toBe(false);

			expect(await recordedRows(step.id)).toEqual([]);
		});

		it.each([-1, 0.5, Number.NaN])('rejects round %s and writes nothing', async (round) => {
			const step = await setup();

			await expect(stepStore().recordRuns(step, { round, runs })).rejects.toMatchObject({
				name: 'UnexpectedError',
			});

			expect(await recordedRows(step.id)).toEqual([]);
		});

		it('is not a settled step that waits for its message', async () => {
			const step = await setup();
			await stepStore().recordRuns(step, { round: 0, runs });
			await stepStore().completeStep(step.id, 1, [], null);

			const stale = await stepStore().findStaleSettledSteps(new Date('2999-01-01'), 10_000);

			expect(stale.map(({ id }) => id)).toContain(step.id);
			const recordedIds = (await recordedRows(step.id)).map(({ id }) => id);
			expect(stale.filter(({ id }) => recordedIds.includes(id))).toEqual([]);
		});
	});

	it('the migration of the step kinds changes a table that has rows, in both directions', async () => {
		const executionId = await createExecution();
		const graph = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
		const failed = await seedGraphStep({ executionId, nodeId: 'http', status: 'failed' });
		await saveRound({ stepId: graph.id, executionId, round: 0 });
		for (const kind of DECLARED_KINDS) {
			await seedDeclaredStep({
				executionId,
				kind,
				declaringStepId: graph.id,
				nodeId: 'tool',
				status: 'completed',
				outputs: [],
			});
		}
		const stepColumns = async (): Promise<string[]> => {
			const rows: Array<{ column_name: string }> = await dataSource.query(
				`SELECT column_name FROM information_schema.columns
				 WHERE table_name = 'workflow_step_execution'
					AND column_name IN ('kind', 'declaring_step_id', 'round', 'position')
				 ORDER BY column_name`,
			);
			return rows.map(({ column_name }) => column_name);
		};
		const attemptComment = async (): Promise<string> => {
			const [row]: Array<{ comment: string }> = await dataSource.query(
				`SELECT col_description('workflow_step_execution'::regclass, attnum) AS comment
				 FROM pg_attribute
				 WHERE attrelid = 'workflow_step_execution'::regclass AND attname = 'attempt'`,
			);
			return row.comment;
		};
		const roundTable = async (): Promise<unknown[]> =>
			await dataSource.query(
				"SELECT 1 FROM information_schema.tables WHERE table_name = 'workflow_step_round'",
			);

		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.connect();
		try {
			await migrate(queryRunner, 'down');

			expect(await stepColumns()).toEqual([]);
			expect(await roundTable()).toEqual([]);
			expect(
				await indexDefinition('uniq_workflow_step_execution_execution_id_node_id_iteration'),
			).not.toContain('WHERE');
			expect(await indexDefinition('idx_workflow_step_execution_failed')).toContain(
				"WHERE ((status)::text = 'failed'::text)",
			);
			expect(await indexDefinition('idx_workflow_step_execution_execution_id')).toBeUndefined();
			expect(await attemptComment()).not.toContain('recorded');
			// The graph steps stay. The spawned and recorded steps have no place in the old schema.
			const rows: Array<{ id: string }> = await dataSource.query(
				'SELECT id FROM workflow_step_execution WHERE execution_id = $1 ORDER BY node_id',
				[executionId],
			);
			expect(rows.map(({ id }) => id)).toEqual([graph.id, failed.id]);
		} finally {
			await queryRunner.release();
			await restoreNewestSchema();
		}

		expect(await stepColumns()).toEqual(['declaring_step_id', 'kind', 'position', 'round']);
		expect(await roundTable()).toHaveLength(1);
		expect(
			await indexDefinition('uniq_workflow_step_execution_execution_id_node_id_iteration'),
		).toContain("WHERE ((kind)::text = 'graph'::text)");
		expect(await indexDefinition('idx_workflow_step_execution_failed')).toContain(
			"WHERE (((status)::text = 'failed'::text) AND ((kind)::text = 'graph'::text))",
		);
		expect(await indexDefinition('idx_workflow_step_execution_execution_id')).toContain(
			'(execution_id)',
		);
		expect(await indexDefinition('uniq_workflow_step_execution_spawned_key')).toContain(
			'(declaring_step_id, round, "position") WHERE ((kind)::text = \'spawned\'::text)',
		);
		expect(await indexDefinition('uniq_workflow_step_execution_recorded_key')).toContain(
			'(declaring_step_id, attempt, round, "position") WHERE ((kind)::text = \'recorded\'::text)',
		);
		expect(await attemptComment()).toContain('For a recorded step');
		// A row that was there before the migration is a graph step.
		const steps = await stepStore().loadAllGraphSteps(executionId);
		expect(steps.map(({ id, kind }) => ({ id, kind }))).toEqual([
			{ id: graph.id, kind: 'graph' },
			{ id: failed.id, kind: 'graph' },
		]);
	});

	/**
	 * The delete of an execution, as the retention sweeper does it, locks
	 * `workflow_execution` first and then, in its cascade, the step table and
	 * the round table. A migration that locks them in the other order deadlocks
	 * with it, and Postgres aborts one of the two.
	 */
	it.each(['up', 'down'] as const)(
		'the migration of the step kinds runs %s while an execution is deleted',
		async (direction) => {
			const executionId = await createExecution();
			const step = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			await saveRound({ stepId: step.id, executionId, round: 0 });

			const migrationRunner = dataSource.createQueryRunner();
			const deletion = dataSource.createQueryRunner();
			await migrationRunner.connect();
			await deletion.connect();
			let migrating: Promise<void> | undefined;
			try {
				if (direction === 'up') await migrate(migrationRunner, 'down');
				const [{ pid }] = (await migrationRunner.query('SELECT pg_backend_pid() AS pid')) as Array<{
					pid: number;
				}>;

				// The delete holds its lock on the execution table, and its cascade
				// has not reached the other tables yet.
				await deletion.startTransaction();
				await deletion.query('LOCK TABLE workflow_execution IN ROW EXCLUSIVE MODE');

				migrating = migrate(migrationRunner, direction);
				// The test awaits it below. A deadlock can end it before that.
				migrating.catch(() => {});
				await waitUntilBlockedOnLock(pid);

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
				await dataSource.getRepository(WorkflowStepExecution).count({ where: { executionId } }),
			).toBe(0);
		},
	);
});
