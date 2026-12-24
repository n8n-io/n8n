import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { JsonValue } from '../../common';
import type { StepSlots, StepStatus } from '../../execution/execution.types';
import { createDataSource } from '../data-source';
import { WorkflowExecution } from '../entities/workflow-execution.entity';
import { WorkflowStepExecution } from '../entities/workflow-step-execution.entity';
import { WorkflowStepRound } from '../entities/workflow-step-round.entity';
import { generateId } from '../generate-id';
import { AddStepKindsAndWorkflowStepRound1796083200000 } from '../migrations/1796083200000-AddStepKindsAndWorkflowStepRound';
import { TypeOrmExecutionViewStore } from '../typeorm-execution-view-store';
import { TypeOrmStepStore } from '../typeorm-step-store';
import { migrate, waitUntilBlockedOnLock } from './migration-helpers';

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
	 * Fixture-only: seeds a spawned step. No store method writes one yet, so the
	 * row goes in through the repository.
	 */
	async function seedSpawnedStep(record: {
		executionId: string;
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
		const row = await repo.save(
			repo.create({ kind: 'spawned' as const, round: 0, position: 0, ...record }),
		);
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
		actions?: JsonValue[];
	}): Promise<void> {
		const repo = dataSource.getRepository(WorkflowStepRound);
		await repo.save(repo.create({ actions: [], ...record, payload: {} }));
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
			if (!(await queryRunner.hasTable('workflow_step_round')))
				await migrate(queryRunner, new AddStepKindsAndWorkflowStepRound1796083200000(), 'up');
		} finally {
			await queryRunner.release();
		}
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
				violation: 'a spawned step without a declaring step',
				columns: { kind: 'spawned', declaringStepId: null, round: 0, position: 0 },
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

		it('accepts a spawned step with a declaring step, round and position', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });

			await expect(
				insertRawStep(executionId, {
					kind: 'spawned',
					declaringStepId: declaring.id,
					round: 0,
					position: 0,
				}),
			).resolves.toBeUndefined();
		});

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

			// Spawned steps of the same node and iteration are not graph steps, so
			// the graph key does not apply to them.
			await seedSpawnedStep({
				executionId,
				declaringStepId: declaring.id,
				nodeId: 'tool',
				status: 'queued',
			});
			await seedSpawnedStep({
				executionId,
				declaringStepId: declaring.id,
				nodeId: 'tool',
				position: 1,
				status: 'queued',
			});

			await expect(
				seedGraphStep({ executionId, nodeId: 'tool', status: 'queued' }),
			).rejects.toThrow('uniq_workflow_step_execution_execution_id_node_id_iteration');
		});

		it('keys a spawned step by its declaring step, round and position, not by its attempt', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			const declared = {
				executionId,
				declaringStepId: declaring.id,
				status: 'queued' as const,
			};
			await seedSpawnedStep({ ...declared, nodeId: 'tool-a', round: 0, position: 0 });
			// Another position or round is another key.
			await seedSpawnedStep({ ...declared, nodeId: 'tool-a', round: 0, position: 1 });
			await seedSpawnedStep({ ...declared, nodeId: 'tool-a', round: 1, position: 0 });

			await expect(
				seedSpawnedStep({ ...declared, nodeId: 'tool-b', round: 0, position: 0 }),
			).rejects.toThrow('uniq_workflow_step_execution_spawned_key');
			await expect(
				seedSpawnedStep({ ...declared, nodeId: 'tool-a', round: 0, position: 0, attempt: 2 }),
			).rejects.toThrow('uniq_workflow_step_execution_spawned_key');
		});

		it('keeps the key of a spawned step when the sweeper requeues it', async () => {
			const executionId = await createExecution();
			const declaring = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
			const declared = {
				executionId,
				declaringStepId: declaring.id,
				nodeId: 'tool',
				round: 0,
				position: 0,
			};
			const { id } = await seedSpawnedStep({ ...declared, status: 'queued' });
			const store = stepStore();
			await store.claimStep(id);
			const [{ stale_after: staleAfter }]: Array<{ stale_after: Date }> = await dataSource.query(
				'SELECT stale_after FROM workflow_step_execution WHERE id = $1',
				[id],
			);
			expect(await store.requeueStaleRunningStep(id, staleAfter)).toBe(true);
			expect(await store.loadStep(id)).toMatchObject({ status: 'queued', attempt: 2 });

			// A replay of the round inserts the action again, at the first attempt.
			await expect(seedSpawnedStep({ ...declared, status: 'queued' })).rejects.toThrow(
				'uniq_workflow_step_execution_spawned_key',
			);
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
			const spawned = await seedSpawnedStep({
				executionId,
				declaringStepId: declaring.id,
				nodeId: 'sub-agent',
				status: 'waiting',
			});
			// A spawned step can declare steps of its own.
			await saveRound({ stepId: spawned.id, executionId, round: 0 });
			await seedSpawnedStep({
				executionId,
				declaringStepId: spawned.id,
				nodeId: 'tool',
				status: 'queued',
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
			await seedSpawnedStep({
				executionId,
				declaringStepId: declaring.id,
				nodeId: 'tool',
				status: 'completed',
				outputs: [],
			});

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
	 * Spawned steps do not follow from the graph. Each case below fails when the
	 * filter on the kind is removed from the store method that it names.
	 */
	describe('a spawned step', () => {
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
				await seedSpawnedStep({
					executionId,
					declaringStepId,
					nodeId: `tool-${status}`,
					position,
					status,
				});
			}

			expect(await stepStore().countFinishedGraphSteps(executionId)).toBe(1);
		});

		it('does not fail the execution when it failed', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'tool',
				status: 'failed',
			});

			expect(await stepStore().loadFailedGraphSteps(executionId)).toEqual([]);
		});

		it('is not reported as the failure of the execution', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedSpawnedStep({
				executionId,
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
			await seedSpawnedStep({
				executionId,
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
			await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'tool',
				status: 'failed',
			});
			const { id } = await seedGraphStep({ executionId, nodeId: 'next', status: 'queued' });

			expect(await stepStore().claimStep(id)).toMatchObject({ id, status: 'running' });
		});

		it('is not a planned step of its node', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedSpawnedStep({
				executionId,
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
			await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'tool',
				iteration: 1,
				status: 'completed',
				outputs: [null],
			});
			await seedSpawnedStep({
				executionId,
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

		it('is in the steps of the execution view, with the context of its action', async () => {
			const { executionId, declaringStepId } = await setup();
			await saveRound({
				stepId: declaringStepId,
				executionId,
				round: 0,
				actions: [
					{ nodeId: 'tool', inputs: { kind: 'inputItem', itemIndex: 0 }, context: { call: 1 } },
					{ nodeId: 'tool', inputs: { kind: 'inputItem', itemIndex: 0 }, context: { call: 2 } },
				],
			});
			await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'tool',
				position: 1,
				status: 'failed',
			});

			const { steps } = await viewStore().loadExecutionWithStepsView(executionId);

			expect(steps).toEqual([
				expect.objectContaining({
					nodeId: 'agent',
					kind: 'graph',
					declaringStepId: null,
					round: null,
					position: null,
					actionContext: null,
				}),
				expect.objectContaining({
					nodeId: 'tool',
					kind: 'spawned',
					declaringStepId,
					round: 0,
					position: 1,
					actionContext: { call: 2 },
					status: 'failed',
				}),
			]);
		});

		it('is in the execution view in the order of its round and position, also when parallel calls start at the same time', async () => {
			const { executionId, declaringStepId } = await setup();
			const second = await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'a-tool',
				position: 1,
				status: 'completed',
			});
			const first = await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'z-tool',
				position: 0,
				status: 'completed',
			});
			// One INSERT creates the parallel calls of a round, so they get the same time.
			await dataSource.query(
				"UPDATE workflow_step_execution SET created_at = '2026-08-25T10:00:00Z' WHERE id IN ($1, $2)",
				[first.id, second.id],
			);

			const { steps } = await viewStore().loadExecutionWithStepsView(executionId);

			expect(steps.filter((s) => s.kind === 'spawned').map(({ id }) => id)).toEqual([
				first.id,
				second.id,
			]);
		});

		it('marks only the declaring step that waits for its round as awaiting actions', async () => {
			const { executionId, declaringStepId } = await setup();
			const parked = await seedGraphStep({ executionId, nodeId: 'wait', status: 'waiting' });
			await dataSource.query(
				'UPDATE workflow_step_execution SET wait_declaration = $2 WHERE id = $1',
				[declaringStepId, JSON.stringify({ round: 0 })],
			);
			await dataSource.query(
				'UPDATE workflow_step_execution SET wait_declaration = $2 WHERE id = $1',
				[parked.id, JSON.stringify({ resumeAt: '2026-08-25T10:00:00.000Z' })],
			);
			await seedSpawnedStep({ executionId, declaringStepId, nodeId: 'tool', status: 'running' });

			const progress = await viewStore().loadExecutionProgressView(executionId);
			const { steps } = await viewStore().loadExecutionWithStepsView(executionId);

			const awaiting = (rows: Array<{ nodeId: string; awaitsActions: boolean }>) =>
				Object.fromEntries(rows.map(({ nodeId, awaitsActions }) => [nodeId, awaitsActions]));
			expect(awaiting(progress.steps)).toEqual({ agent: true, wait: false });
			expect(awaiting(steps)).toEqual({ agent: true, wait: false, tool: false });
		});

		it('is not in the steps of the progress view', async () => {
			const { executionId, declaringStepId } = await setup();
			await seedSpawnedStep({ executionId, declaringStepId, nodeId: 'tool', status: 'failed' });

			const progress = await viewStore().loadExecutionProgressView(executionId);

			expect(progress.steps.map(({ nodeId }) => nodeId)).toEqual(['agent']);
		});

		it('is loaded with its kind, declaring step, round and position', async () => {
			const { executionId, declaringStepId } = await setup();
			const { id } = await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'tool',
				round: 2,
				position: 3,
				status: 'queued',
			});

			expect(await stepStore().loadStep(id)).toMatchObject({
				id,
				kind: 'spawned',
				declaringStepId,
				round: 2,
				position: 3,
			});
			const declaringStep = await stepStore().loadStep(declaringStepId);
			expect(declaringStep.kind).toBe('graph');
			expect(declaringStep).not.toHaveProperty('declaringStepId');
		});

		it('is claimed as a graph step is, and the claim returns its key', async () => {
			const { executionId, declaringStepId } = await setup();
			const { id } = await seedSpawnedStep({
				executionId,
				declaringStepId,
				nodeId: 'tool',
				round: 1,
				position: 2,
				status: 'queued',
			});

			expect(await stepStore().claimStep(id)).toMatchObject({
				id,
				status: 'running',
				kind: 'spawned',
				declaringStepId,
				round: 1,
				position: 2,
			});
		});
	});

	it('the migration of the step kinds changes a table that has rows, in both directions', async () => {
		const executionId = await createExecution();
		const graph = await seedGraphStep({ executionId, nodeId: 'agent', status: 'waiting' });
		const failed = await seedGraphStep({ executionId, nodeId: 'http', status: 'failed' });
		await saveRound({ stepId: graph.id, executionId, round: 0 });
		await seedSpawnedStep({
			executionId,
			declaringStepId: graph.id,
			nodeId: 'tool',
			status: 'completed',
			outputs: [],
		});
		const stepColumns = async (): Promise<string[]> => {
			const rows: Array<{ column_name: string }> = await dataSource.query(
				`SELECT column_name FROM information_schema.columns
				 WHERE table_name = 'workflow_step_execution'
					AND column_name IN ('kind', 'declaring_step_id', 'round', 'position')
				 ORDER BY column_name`,
			);
			return rows.map(({ column_name }) => column_name);
		};
		const roundTable = async (): Promise<unknown[]> =>
			await dataSource.query(
				"SELECT 1 FROM information_schema.tables WHERE table_name = 'workflow_step_round'",
			);

		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.connect();
		try {
			await migrate(queryRunner, new AddStepKindsAndWorkflowStepRound1796083200000(), 'down');

			expect(await stepColumns()).toEqual([]);
			expect(await roundTable()).toEqual([]);
			expect(
				await indexDefinition('uniq_workflow_step_execution_execution_id_node_id_iteration'),
			).not.toContain('WHERE');
			expect(await indexDefinition('idx_workflow_step_execution_failed')).toContain(
				"WHERE ((status)::text = 'failed'::text)",
			);
			expect(await indexDefinition('idx_workflow_step_execution_execution_id')).toBeUndefined();
			// The graph steps stay. The spawned steps have no place in the old schema.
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
				if (direction === 'up')
					await migrate(
						migrationRunner,
						new AddStepKindsAndWorkflowStepRound1796083200000(),
						'down',
					);
				const [{ pid }] = (await migrationRunner.query('SELECT pg_backend_pid() AS pid')) as Array<{
					pid: number;
				}>;

				// The delete holds its lock on the execution table, and its cascade
				// has not reached the other tables yet.
				await deletion.startTransaction();
				await deletion.query('LOCK TABLE workflow_execution IN ROW EXCLUSIVE MODE');

				migrating = migrate(
					migrationRunner,
					new AddStepKindsAndWorkflowStepRound1796083200000(),
					direction,
				);
				// The test awaits it below. A deadlock can end it before that.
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
				await dataSource.getRepository(WorkflowStepExecution).count({ where: { executionId } }),
			).toBe(0);
		},
	);
});
