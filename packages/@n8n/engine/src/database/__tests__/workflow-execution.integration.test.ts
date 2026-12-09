import type { DataSource, Repository } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ExecutionNotFoundError, ParentExecutionEndedError } from '../../execution/execution-store';
import type { ExecutionWaitSummary, NewExecutionRecord } from '../../execution/execution-store';
import type {
	ExecutionStatus,
	ExecutorWaitDeclaration,
	StepStatus,
	WaitDeclaration,
} from '../../execution/execution.types';
import { createDataSource } from '../data-source';
import { WorkflowExecution } from '../entities/workflow-execution.entity';
import { WorkflowSeededStep } from '../entities/workflow-seeded-step.entity';
import { WorkflowStepExecution } from '../entities/workflow-step-execution.entity';
import { generateId } from '../generate-id';
import { AddErrorWorkflowColumnsToWorkflowExecution1795132800000 } from '../migrations/1795132800000-AddErrorWorkflowColumnsToWorkflowExecution';
import { TypeOrmExecutionStore } from '../typeorm-execution-store';
import { TypeOrmExecutionViewStore } from '../typeorm-execution-view-store';

/** Opaque to the engine: stored and reported, never read into. */
const sampleWorkflow = { id: 'wf-3', name: 'Sample', nodes: [{ name: 'A' }], connections: {} };

describe('workflow_execution table (integration)', () => {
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

	async function waitUntilQueryBlocksOnLock(queryFragment: string, count = 1): Promise<void> {
		for (let attempt = 0; attempt < 500; attempt++) {
			const [{ blocked }] = await dataSource.query<Array<{ blocked: number }>>(
				`SELECT count(*)::int AS blocked FROM pg_stat_activity
				 WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND query LIKE $1`,
				[`%${queryFragment}%`],
			);
			if (blocked >= count) return;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error(`No query containing "${queryFragment}" blocked on a lock`);
	}

	it('persists and retrieves a workflow_execution row', async () => {
		const repo = dataSource.getRepository(WorkflowExecution);

		const created = repo.create({
			id: generateId(),
			workflowId: 'wf-1',
			status: 'running',
			mode: 'production',
			graph: { nodes: [], edges: [] },
			workflow: {},
			triggerOutputs: [{ foo: 'bar' }],
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'stepResponse' },
			finishedAt: null,
		});
		await repo.save(created);

		// NOTE: `findOne({ where })`, not `findOneByOrFail`: the latter's overload
		// exceeds TypeScript's instantiation depth on the recursive `triggerOutputs`
		// column type.
		const found = await repo.findOneOrFail({ where: { id: created.id } });

		expect(found.id).toBeTruthy();
		expect(found.workflowId).toBe('wf-1');
		expect(found.status).toBe('running');
		expect(found.mode).toBe('production');
		expect(found.triggerOutputs).toEqual([{ foo: 'bar' }]);
		expect(found.callerContext).toEqual({ hostMode: 'trigger' });
		expect(found.responseExpectation).toEqual({ kind: 'stepResponse' });
		expect(found.finishedAt).toBeNull();
		expect(found.createdAt).toBeInstanceOf(Date);
		expect(found.updatedAt).toBeInstanceOf(Date);
	});

	it('TypeOrmExecutionViewStore.loadExecutionView reports the timing and leaves the trigger payload behind', async () => {
		const repo = dataSource.getRepository(WorkflowExecution);
		const finishedAt = new Date();
		const created = repo.create({
			id: generateId(),
			workflowId: 'wf-3',
			status: 'completed',
			mode: 'manual',
			graph: { nodes: [], edges: [] },
			workflow: sampleWorkflow,
			triggerOutputs: [{ foo: 'bar' }],
			callerContext: { hostMode: 'manual' },
			responseExpectation: { kind: 'none' },
			finishedAt,
		});
		await repo.save(created);
		const viewStore = new TypeOrmExecutionViewStore(
			repo,
			dataSource.getRepository(WorkflowStepExecution),
		);

		const view = await viewStore.loadExecutionView(created.id);

		expect(view).toEqual({
			id: created.id,
			workflowId: 'wf-3',
			status: 'completed',
			mode: 'manual',
			hostMode: 'manual',
			graph: { nodes: [], edges: [] },
			workflow: sampleWorkflow,
			parent: null,
			errorSource: null,
			createdAt: expect.any(Date) as Date,
			updatedAt: expect.any(Date) as Date,
			finishedAt,
		});
	});

	it('TypeOrmExecutionStore.loadExecution leaves the workflow document behind', async () => {
		const repo = dataSource.getRepository(WorkflowExecution);
		const created = repo.create({
			id: generateId(),
			workflowId: 'wf-4',
			status: 'running',
			mode: 'production',
			graph: { nodes: [], edges: [] },
			workflow: sampleWorkflow,
			triggerOutputs: [{ foo: 'bar' }],
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'runEnd' },
			lifecycleEventSubscription: { kind: 'all' },
			finishedAt: null,
		});
		await repo.save(created);

		const record = await new TypeOrmExecutionStore(repo).loadExecution(created.id);

		// The execution path never reads the document, so the query never ships it.
		expect(record).toEqual({
			id: created.id,
			workflowId: 'wf-4',
			status: 'running',
			mode: 'production',
			graph: { nodes: [], edges: [] },
			triggerOutputs: [{ foo: 'bar' }],
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'runEnd' },
			parent: null,
			lifecycleEventSubscription: { kind: 'all' },
			finishedAt: null,
		});
	});

	it.each([
		['the subscription it was given', { kind: 'all' as const }, { kind: 'all' }],
		['null when it was given none', undefined, null],
	])(
		'TypeOrmExecutionStore round-trips the lifecycle event subscription: %s',
		async (_name, lifecycleEventSubscription, expected) => {
			const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
			const id = generateId();
			await store.createExecution({
				id,
				workflowId: 'wf-6',
				status: 'queued',
				mode: 'manual',
				graph: { nodes: [], edges: [], seeded: [] },
				workflow: sampleWorkflow,
				triggerOutputs: null,
				callerContext: { hostMode: 'manual' },
				responseExpectation: { kind: 'none' },
				parent: null,
				errorSource: null,
				resolveErrorWorkflowOnFailure: false,
				lifecycleEventSubscription,
			});

			const record = await store.loadExecution(id);

			expect(record.lifecycleEventSubscription).toEqual(expected);
		},
	);

	it.each(['loadExecutionView', 'loadExecutionWithStepsView'] as const)(
		'TypeOrmExecutionViewStore.%s throws for an unknown id',
		async (method) => {
			const viewStore = new TypeOrmExecutionViewStore(
				dataSource.getRepository(WorkflowExecution),
				dataSource.getRepository(WorkflowStepExecution),
			);

			await expect(
				viewStore[method]('00000000-0000-0000-0000-000000000000'),
			).rejects.toBeInstanceOf(ExecutionNotFoundError);
		},
	);

	it('TypeOrmExecutionViewStore.loadExecutionWithStepsView reports the parent workflow and the sub-executions', async () => {
		const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
		const viewStore = new TypeOrmExecutionViewStore(
			dataSource.getRepository(WorkflowExecution),
			dataSource.getRepository(WorkflowStepExecution),
		);
		const parentId = generateId();
		await store.createExecution({
			...newRecord(parentId),
			workflowId: 'wf-parent',
			status: 'running',
		});
		const [first, second] = [generateId(), generateId()];
		const [firstStepId, secondStepId] = [generateId(), generateId()];
		await store.createExecution({
			...newRecord(first),
			workflowId: 'wf-sub-1',
			parent: { executionId: parentId, stepId: firstStepId, awaited: true },
		});
		await store.createExecution({
			...newRecord(second),
			workflowId: 'wf-sub-2',
			parent: { executionId: parentId, stepId: secondStepId, awaited: false },
		});

		const parent = await viewStore.loadExecutionWithStepsView(parentId);
		const child = await viewStore.loadExecutionWithStepsView(first);

		expect(parent.parentWorkflowId).toBeNull();
		expect(parent.subExecutions).toEqual([
			{ executionId: first, workflowId: 'wf-sub-1', stepId: firstStepId },
			{ executionId: second, workflowId: 'wf-sub-2', stepId: secondStepId },
		]);
		expect(child.parentWorkflowId).toBe('wf-parent');
		expect(child.subExecutions).toEqual([]);
	});

	it('counts rows by workflowId and status (admittance support)', async () => {
		const repo = dataSource.getRepository(WorkflowExecution);

		await repo.save(
			repo.create({
				id: generateId(),
				workflowId: 'wf-2',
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
		await repo.save(
			repo.create({
				id: generateId(),
				workflowId: 'wf-2',
				status: 'completed',
				mode: 'production',
				graph: { nodes: [], edges: [] },
				workflow: {},
				triggerOutputs: null,
				callerContext: { hostMode: 'trigger' },
				responseExpectation: { kind: 'none' },
				finishedAt: new Date(),
			}),
		);

		const runningForWf2 = await repo.count({
			where: { workflowId: 'wf-2', status: 'running' },
		});

		expect(runningForWf2).toBe(1);
	});

	it('TypeOrmExecutionStore.loadExecutionStatus reads the status, and throws for an unknown id', async () => {
		const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
		const id = generateId();
		await store.createExecution(newRecord(id));

		expect(await store.loadExecutionStatus(id)).toBe('queued');
		await expect(store.loadExecutionStatus(generateId())).rejects.toBeInstanceOf(
			ExecutionNotFoundError,
		);
	});

	it('TypeOrmExecutionStore.finishExecution ends a waiting execution', async () => {
		const repo = dataSource.getRepository(WorkflowExecution);
		const created = await repo.save(
			repo.create({
				id: generateId(),
				workflowId: 'wf-5',
				status: 'waiting',
				mode: 'production',
				callerContext: { hostMode: 'trigger' },
				graph: { nodes: [], edges: [] },
				workflow: {},
				triggerOutputs: null,
				responseExpectation: { kind: 'none' },
				finishedAt: null,
			}),
		);

		const finished = await new TypeOrmExecutionStore(repo).finishExecution(created.id, 'failed');

		const row = await repo.findOneOrFail({ where: { id: created.id } });
		expect(row.status).toBe('failed');
		expect(row.finishedAt).toBeInstanceOf(Date);
		expect(finished).toEqual({ finishedAt: row.finishedAt });
	});

	it.each<ExecutionStatus>(['completed', 'queued'])(
		'TypeOrmExecutionStore.finishExecution leaves a %j execution alone',
		async (status) => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const finishedAt = status === 'completed' ? new Date('2099-01-01T00:00:00.000Z') : null;
			const created = await repo.save(
				repo.create({
					id: generateId(),
					workflowId: 'wf-6',
					status,
					mode: 'production',
					callerContext: { hostMode: 'trigger' },
					graph: { nodes: [], edges: [] },
					workflow: {},
					triggerOutputs: null,
					responseExpectation: { kind: 'none' },
					finishedAt,
				}),
			);

			const finished = await new TypeOrmExecutionStore(repo).finishExecution(created.id, 'failed');

			expect(finished).toBeNull();
			const row = await repo.findOneOrFail({ where: { id: created.id } });
			expect(row.status).toBe(status);
			expect(row.finishedAt).toEqual(finishedAt);
		},
	);

	it.each<ExecutionStatus>(['queued', 'running', 'waiting'])(
		'TypeOrmExecutionStore.cancelExecution ends a %j execution',
		async (status) => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const { id } = await saveExecution(repo, { status, finishedAt: null });

			const cancelled = await new TypeOrmExecutionStore(repo).cancelExecution(id);

			const row = await repo.findOneOrFail({ where: { id } });
			expect(row.status).toBe('cancelled');
			expect(row.finishedAt).toBeInstanceOf(Date);
			// the caller reports the time the row records, not a second reading of the clock
			expect(cancelled).toEqual({ finishedAt: row.finishedAt });
		},
	);

	it.each<ExecutionStatus>(['completed', 'failed', 'cancelled'])(
		'TypeOrmExecutionStore.cancelExecution leaves a %j execution alone',
		async (status) => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const finishedAt = new Date('2099-01-01T00:00:00.000Z');
			const { id } = await saveExecution(repo, { status, finishedAt });

			const cancelled = await new TypeOrmExecutionStore(repo).cancelExecution(id);

			expect(cancelled).toBeNull();
			const row = await repo.findOneOrFail({ where: { id } });
			expect(row.status).toBe(status);
			expect(row.finishedAt).toEqual(finishedAt);
		},
	);

	describe('TypeOrmExecutionStore.refreshLiveStatus', () => {
		type SeedStep = StepStatus | WaitDeclaration | [StepStatus, WaitDeclaration];

		function seedStep(step: SeedStep): [StepStatus, WaitDeclaration | null] {
			if (typeof step === 'string') return [step, null];
			if (Array.isArray(step)) return step;
			return ['waiting', step];
		}

		/**
		 * One execution with one step for each entry given. A wait declaration
		 * seeds a waiting step with the `wait_till` that `suspendStep` derives.
		 * A `[status, declaration]` pair seeds a step that keeps its declaration,
		 * as a resumed step does.
		 */
		async function seed(status: ExecutionStatus, steps: SeedStep[]): Promise<string> {
			const repo = dataSource.getRepository(WorkflowExecution);
			const execution = await repo.save(
				repo.create({
					id: generateId(),
					workflowId: 'wf-live',
					status,
					mode: 'production',
					callerContext: { hostMode: 'trigger' },
					graph: { nodes: [], edges: [] },
					workflow: {},
					triggerOutputs: null,
					responseExpectation: { kind: 'none' },
					finishedAt: null,
				}),
			);
			const stepRepo = dataSource.getRepository(WorkflowStepExecution);
			await stepRepo.save(
				// one iteration for each, so they are distinct rows of the same node
				steps.map((step, iteration) => {
					const [stepStatus, wait] = seedStep(step);
					return stepRepo.create({
						id: generateId(),
						executionId: execution.id,
						nodeId: 'a',
						iteration,
						status: stepStatus,
						outputs: null,
						error: null,
						waitDeclaration: wait,
						waitTill: wait?.resumeAt ? new Date(wait.resumeAt) : null,
						resumeCause: null,
					});
				}),
			);
			return execution.id;
		}

		const noWaitFacts = { awaitsRequest: false, lastDeadline: null };

		it.each<[string, ExecutionStatus, StepStatus[], ExecutionStatus, boolean]>([
			[
				'reports waiting when every step it still owes is suspended',
				'running',
				['completed', 'waiting'],
				'waiting',
				true,
			],
			[
				'reports running again once a step can run',
				'waiting',
				['waiting', 'queued'],
				'running',
				false,
			],
			['reports running while a step runs', 'waiting', ['waiting', 'running'], 'running', false],
			['does not report a wait that already holds', 'waiting', ['waiting'], 'waiting', false],
			[
				'leaves an execution whose steps have all settled to finishExecution',
				'running',
				['completed'],
				'running',
				false,
			],
			['leaves an execution with no steps alone', 'running', [], 'running', false],
			[
				'leaves an execution that already ended alone',
				'completed',
				['waiting'],
				'completed',
				false,
			],
		])('%s', async (_case, from, stepStatuses, expected, reportsWait) => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const id = await seed(from, stepStatuses);

			const wait = await new TypeOrmExecutionStore(repo).refreshLiveStatus(id);

			const row = await repo.findOneOrFail({ where: { id } });
			expect(row.status).toBe(expected);
			expect(wait).toEqual(reportsWait ? { at: row.updatedAt, ...noWaitFacts } : undefined);
		});

		const soon = new Date(Date.now() + 30_000).toISOString();
		const later = '2099-01-01T00:00:00.000Z';
		const deadline = (resumeAt: string): ExecutorWaitDeclaration => ({
			resumeAt,
			outputsAtDeadline: [],
		});

		it.each<[string, SeedStep[], Partial<ExecutionWaitSummary>]>([
			['a short deadline', [deadline(soon)], { lastDeadline: new Date(soon) }],
			['a long deadline', [deadline(later)], { lastDeadline: new Date(later) }],
			['a resume request', [{ resumeBinding: 'step' }], { awaitsRequest: true }],
			[
				'a deadline or a resume request, which is no deadline-only wait',
				[{ ...deadline(soon), resumeBinding: 'execution' }],
				{ awaitsRequest: true },
			],
			[
				'a sub-execution, as neither a request nor a deadline',
				[{ subExecutionId: 'exec-sub' }],
				{},
			],
			[
				'two deadlines, as the later one',
				[deadline(later), deadline(soon)],
				{ lastDeadline: new Date(later) },
			],
			[
				'each kind across its waiting steps only',
				[
					'completed',
					['completed', { resumeBinding: 'step' }],
					['completed', deadline(later)],
					deadline(soon),
					{ subExecutionId: 'exec-sub' },
				],
				{ lastDeadline: new Date(soon) },
			],
		])('reports a wait for %s', async (_case, steps, facts) => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const id = await seed('running', steps);

			const wait = await new TypeOrmExecutionStore(repo).refreshLiveStatus(id);

			const row = await repo.findOneOrFail({ where: { id } });
			expect(wait).toEqual({ at: row.updatedAt, ...noWaitFacts, ...facts });
		});

		it('keeps an execution running while a step only waits for its next run', async () => {
			// As in v1, the execution runs on between two runs of a node.
			const repo = dataSource.getRepository(WorkflowExecution);
			const retryWait = { resumeAt: later, retry: true } as const;
			const id = await seed('running', ['completed', retryWait]);

			const wait = await new TypeOrmExecutionStore(repo).refreshLiveStatus(id);

			expect(wait).toBeUndefined();
			expect((await repo.findOneOrFail({ where: { id } })).status).toBe('running');
		});

		it('reports a wait without the deadline of a retry next to it', async () => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const id = await seed('waiting', [
				{ resumeBinding: 'step' },
				{ resumeAt: later, retry: true },
			]);

			// The retry wait can run, so the execution is running again.
			expect(await new TypeOrmExecutionStore(repo).refreshLiveStatus(id)).toBeUndefined();
			expect((await repo.findOneOrFail({ where: { id } })).status).toBe('running');
		});

		it('reports a wait once when two refreshes race for the same change', async () => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const store = new TypeOrmExecutionStore(repo);
			const id = await seed('running', [deadline(later)]);
			// Holds the row, so both refreshes read the steps and then queue on its lock.
			const holder = dataSource.createQueryRunner();
			await holder.startTransaction();
			await holder.query('SELECT 1 FROM workflow_execution WHERE id = $1 FOR UPDATE', [id]);

			const refreshes = [store.refreshLiveStatus(id), store.refreshLiveStatus(id)];
			await waitUntilQueryBlocksOnLock('UPDATE workflow_execution e', 2);
			await holder.commitTransaction();
			await holder.release();

			const reports = await Promise.all(refreshes);
			expect(reports.filter((wait) => wait !== undefined)).toHaveLength(1);
		});

		it('does not write when the status already holds', async () => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const id = await seed('running', ['running']);
			const before = await repo.findOneOrFail({ where: { id } });

			await new TypeOrmExecutionStore(repo).refreshLiveStatus(id);

			// The timestamp is the only trace of the write: the status is the same.
			const after = await repo.findOneOrFail({ where: { id } });
			expect(after.updatedAt).toEqual(before.updatedAt);
		});

		/**
		 * A migration locks `workflow_execution` and then the step table, in the
		 * order of the cascade from a deleted execution. A refresh that locks the
		 * two in the other order deadlocks with it, and Postgres aborts one of them.
		 */
		it('locks the execution table before the step table', async () => {
			const repo = dataSource.getRepository(WorkflowExecution);
			const id = await seed('running', ['completed', 'waiting']);
			const migration = dataSource.createQueryRunner();
			await migration.connect();
			let refreshing: Promise<ExecutionWaitSummary | undefined> | undefined;
			try {
				await migration.startTransaction();
				await migration.query('LOCK TABLE workflow_execution IN SHARE ROW EXCLUSIVE MODE');

				refreshing = new TypeOrmExecutionStore(repo).refreshLiveStatus(id);
				// The test awaits it below. A deadlock can end it before that.
				refreshing.catch(() => {});
				await waitUntilQueryBlocksOnLock('UPDATE workflow_execution e');

				await migration.query('LOCK TABLE workflow_step_execution IN ACCESS EXCLUSIVE MODE');
				await migration.commitTransaction();
				await refreshing;
			} finally {
				// An open transaction keeps its locks, and the refresh would never settle.
				if (migration.isTransactionActive) await migration.rollbackTransaction();
				await migration.release();
				await Promise.allSettled([refreshing]);
			}

			const row = await repo.findOneOrFail({ where: { id } });
			expect(row.status).toBe('waiting');
		});
	});

	it('TypeOrmExecutionStore.createExecution stores seeded outputs by node and pass, read back by key', async () => {
		const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
		const id = generateId();
		await store.createExecution({
			id,
			workflowId: 'wf-5',
			status: 'queued',
			mode: 'manual',
			graph: { nodes: [], edges: [], seeded: [] },
			workflow: sampleWorkflow,
			triggerOutputs: null,
			seededSteps: {
				a: [[[{ json: { pass: 0 } }]], [[{ json: { pass: 1 } }]]],
				b: [[[{ json: { b: true } }]]],
			},
			callerContext: { hostMode: 'manual' },
			responseExpectation: { kind: 'none' },
			parent: null,
			errorSource: null,
			resolveErrorWorkflowOnFailure: false,
		});

		// Only the keys asked for, and nothing for a key that was never seeded.
		const outputs = await store.loadSeededOutputs(id, [
			{ nodeId: 'a', iteration: 1 },
			{ nodeId: 'b', iteration: 0 },
			{ nodeId: 'c', iteration: 0 },
		]);
		expect(Object.fromEntries(outputs)).toEqual({
			'a@1': [[{ json: { pass: 1 } }]],
			'b@0': [[{ json: { b: true } }]],
		});
		expect(await store.loadSeededOutputs(id, [])).toEqual(new Map());

		// The outputs go with the execution.
		await dataSource.getRepository(WorkflowExecution).delete({ id });
		const remaining = await dataSource
			.getRepository(WorkflowSeededStep)
			.createQueryBuilder('seeded')
			.where('seeded.execution_id = :id', { id })
			.getCount();
		expect(remaining).toBe(0);
	});

	it('TypeOrmExecutionStore.createExecution stores the parent link, and loadExecution reads it back', async () => {
		const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
		const parent = { executionId: generateId(), stepId: generateId(), awaited: true };
		await store.createExecution({ ...newRecord(parent.executionId), status: 'running' });
		const id = generateId();

		await store.createExecution({ ...newRecord(id), parent });

		expect((await store.loadExecution(id)).parent).toEqual(parent);
	});

	it.each(['completed', 'failed', 'cancelled'] satisfies ExecutionStatus[])(
		'TypeOrmExecutionStore.createExecution refuses a parent that is %s',
		async (status) => {
			const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
			const parent = { executionId: generateId(), stepId: generateId(), awaited: true };
			await store.createExecution({ ...newRecord(parent.executionId), status });
			const id = generateId();

			await expect(store.createExecution({ ...newRecord(id), parent })).rejects.toThrow(
				ParentExecutionEndedError,
			);
			await expect(store.loadExecution(id)).rejects.toThrow(ExecutionNotFoundError);
		},
	);

	it('TypeOrmExecutionStore.createExecution refuses a parent that does not exist', async () => {
		const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
		const parent = { executionId: generateId(), stepId: generateId(), awaited: true };

		await expect(store.createExecution({ ...newRecord(generateId()), parent })).rejects.toThrow(
			ExecutionNotFoundError,
		);
	});

	it('TypeOrmExecutionStore.createExecution waits for an end of the parent that is in flight, then refuses', async () => {
		const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
		const parent = { executionId: generateId(), stepId: generateId(), awaited: true };
		await store.createExecution({ ...newRecord(parent.executionId), status: 'running' });
		// A cancel that has written the end but not committed holds the parent row.
		const ending = dataSource.createQueryRunner();
		await ending.connect();
		await ending.startTransaction();
		try {
			await ending.manager.update(
				WorkflowExecution,
				{ id: parent.executionId, status: 'running' },
				{ status: 'cancelled', finishedAt: new Date() },
			);
			const insert = store.createExecution({ ...newRecord(generateId()), parent });
			insert.catch(() => {});
			await waitUntilQueryBlocksOnLock('FOR SHARE');

			await ending.commitTransaction();
			await expect(insert).rejects.toThrow(ParentExecutionEndedError);
		} finally {
			await ending.release();
		}
	});

	describe('stale_after', () => {
		const staleness = { queuedMs: 10_000, runningStepMs: 50_000 };

		function stalenessStore(): TypeOrmExecutionStore {
			return new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution), staleness);
		}

		async function loadStaleAfter(id: string): Promise<Date | null> {
			const row = await dataSource.getRepository(WorkflowExecution).findOneOrFail({
				where: { id },
			});
			return row.staleAfter;
		}

		it('createExecution writes the queue threshold on a queued execution', async () => {
			const id = generateId();

			const before = Date.now();
			await stalenessStore().createExecution(newRecord(id));
			const after = Date.now();

			const staleAfter = await loadStaleAfter(id);
			expect(staleAfter?.getTime()).toBeGreaterThanOrEqual(before + staleness.queuedMs);
			expect(staleAfter?.getTime()).toBeLessThanOrEqual(after + staleness.queuedMs);
		});

		it('transitionStatus clears the value when the execution leaves queued', async () => {
			const store = stalenessStore();
			const id = generateId();
			await store.createExecution(newRecord(id));

			expect(await store.transitionStatus(id, 'queued', 'running')).toBe(true);

			expect(await loadStaleAfter(id)).toBeNull();
		});

		it('cancelExecution clears the value of a queued execution', async () => {
			const store = stalenessStore();
			const id = generateId();
			await store.createExecution(newRecord(id));

			expect(await store.cancelExecution(id)).not.toBeNull();

			expect(await loadStaleAfter(id)).toBeNull();
		});

		it('findStaleQueuedExecutions returns the queued executions whose time has passed, oldest first', async () => {
			const repo = dataSource.getRepository(WorkflowExecution);
			// The rows of the earlier tests share this table, so remove them from the search.
			await repo.update({ status: 'queued' }, { staleAfter: null });
			const store = stalenessStore();
			const seed = async (status: ExecutionStatus, staleAfter: Date | null) => {
				const row = await saveExecution(repo, { status, finishedAt: null });
				await repo.update({ id: row.id }, { staleAfter });
				return row.id;
			};
			const newer = await seed('queued', new Date('2020-01-01T00:02:00.000Z'));
			const older = await seed('queued', new Date('2020-01-01T00:01:00.000Z'));
			// not returned: the time has not passed, the status is not `queued`, or no time exists
			await seed('queued', new Date('2020-01-01T00:04:00.000Z'));
			await seed('running', new Date('2020-01-01T00:01:00.000Z'));
			await seed('queued', null);
			const at = new Date('2020-01-01T00:03:00.000Z');

			expect(await store.findStaleQueuedExecutions(at, 10)).toEqual([
				{ id: older, staleAfter: new Date('2020-01-01T00:01:00.000Z') },
				{ id: newer, staleAfter: new Date('2020-01-01T00:02:00.000Z') },
			]);
			expect(await store.findStaleQueuedExecutions(at, 1)).toEqual([
				{ id: older, staleAfter: new Date('2020-01-01T00:01:00.000Z') },
			]);
		});

		it.each([
			{ elapsedMs: 0, expectedAdvanceMs: 1 },
			{ elapsedMs: 20_000, expectedAdvanceMs: 20_000 },
		])(
			'renewQueuedExecution moves the deadline forward once for one observed value after $elapsedMs ms',
			async ({ elapsedMs, expectedAdvanceMs }) => {
				const store = stalenessStore();
				const id = generateId();
				const now = Date.now();
				const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
				onTestFinished(() => {
					clock.mockRestore();
				});

				await store.createExecution(newRecord(id));
				const observed = await loadStaleAfter(id);
				if (!observed) throw new Error('expected a stale_after value');
				clock.mockReturnValue(now + elapsedMs);

				expect(await store.renewQueuedExecution(id, observed)).toBe(true);
				expect(await store.renewQueuedExecution(id, observed)).toBe(false);
				expect(await loadStaleAfter(id)).toEqual(new Date(observed.getTime() + expectedAdvanceMs));
			},
		);

		it('renewQueuedExecution changes nothing once the execution left queued', async () => {
			const store = stalenessStore();
			const id = generateId();
			await store.createExecution(newRecord(id));
			const observed = await loadStaleAfter(id);
			if (!observed) throw new Error('expected a stale_after value');
			await store.transitionStatus(id, 'queued', 'running');

			expect(await store.renewQueuedExecution(id, observed)).toBe(false);
			expect(await loadStaleAfter(id)).toBeNull();
		});

		it('has a partial index on the value for queued executions', async () => {
			const [index]: Array<{ indexdef: string }> = await dataSource.query(
				`SELECT indexdef FROM pg_indexes
				 WHERE tablename = 'workflow_execution' AND indexname = 'idx_workflow_execution_stale_after'`,
			);

			expect(index.indexdef).toContain('(stale_after)');
			expect(index.indexdef).toContain("WHERE ((status)::text = 'queued'");
		});
	});

	describe('error workflow columns', () => {
		const staleness = { queuedMs: 10_000, runningStepMs: 50_000, errorWorkflowPendingMs: 30_000 };

		function errorStore(): TypeOrmExecutionStore {
			return new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution), staleness);
		}

		async function loadRow(id: string): Promise<WorkflowExecution> {
			return await dataSource.getRepository(WorkflowExecution).findOneOrFail({ where: { id } });
		}

		/** A failed execution that expects an error workflow, with its marker set. */
		async function failedSource(store: TypeOrmExecutionStore): Promise<string> {
			const id = generateId();
			await store.createExecution({
				...newRecord(id),
				status: 'running',
				resolveErrorWorkflowOnFailure: true,
			});
			await store.finishExecution(id, 'failed');
			return id;
		}

		/** Sets `updated_at` to a time in the past, so a write that sets it to now changes it. */
		async function backdate(id: string): Promise<Date> {
			const endedAt = new Date('2026-01-01T00:00:00.000Z');
			await dataSource
				.getRepository(WorkflowExecution)
				.update({ id }, { updatedAt: () => `'${endedAt.toISOString()}'::timestamptz` });
			return endedAt;
		}

		function errorRecord(sourceId: string): NewExecutionRecord {
			return {
				...newRecord(generateId()),
				errorSource: { executionId: sourceId, workflowId: 'wf-8' },
			};
		}

		it('finishExecution sets the marker when an execution that expects an error workflow fails', async () => {
			const store = errorStore();
			const id = generateId();
			await store.createExecution({
				...newRecord(id),
				status: 'running',
				resolveErrorWorkflowOnFailure: true,
			});

			const before = Date.now();
			await store.finishExecution(id, 'failed');
			const after = Date.now();

			const dueAt = (await loadRow(id)).errorWorkflowDueAt;
			expect(dueAt?.getTime()).toBeGreaterThanOrEqual(before + staleness.errorWorkflowPendingMs);
			expect(dueAt?.getTime()).toBeLessThanOrEqual(after + staleness.errorWorkflowPendingMs);
		});

		it.each([
			{ resolveErrorWorkflowOnFailure: false, end: 'failed' },
			{ resolveErrorWorkflowOnFailure: true, end: 'completed' },
			{ resolveErrorWorkflowOnFailure: true, end: 'cancelled' },
		] as const)(
			'sets no marker for resolveErrorWorkflowOnFailure $resolveErrorWorkflowOnFailure and an end of $end',
			async ({ resolveErrorWorkflowOnFailure, end }) => {
				const store = errorStore();
				const id = generateId();
				await store.createExecution({
					...newRecord(id),
					status: 'running',
					resolveErrorWorkflowOnFailure,
				});

				const ended =
					end === 'cancelled'
						? await store.cancelExecution(id)
						: await store.finishExecution(id, end);

				expect(ended).not.toBeNull();
				expect((await loadRow(id)).errorWorkflowDueAt).toBeNull();
			},
		);

		it('createExecution stores the error source, clears the marker of the source, and the views report the link', async () => {
			const store = errorStore();
			const sourceId = await failedSource(store);
			expect((await loadRow(sourceId)).errorWorkflowDueAt).not.toBeNull();
			const record = errorRecord(sourceId);

			expect(await store.createExecution(record)).toEqual({ errorExecutionAlreadyExists: false });

			expect((await loadRow(sourceId)).errorWorkflowDueAt).toBeNull();
			const viewStore = new TypeOrmExecutionViewStore(
				dataSource.getRepository(WorkflowExecution),
				dataSource.getRepository(WorkflowStepExecution),
			);
			expect((await viewStore.loadExecutionView(record.id)).errorSource).toEqual(
				record.errorSource,
			);
			expect((await viewStore.loadExecutionView(sourceId)).errorSource).toBeNull();
		});

		it('createExecution keeps updated_at of the source when it clears the marker', async () => {
			const store = errorStore();
			const sourceId = await failedSource(store);
			const endedAt = await backdate(sourceId);

			await store.createExecution(errorRecord(sourceId));

			const source = await loadRow(sourceId);
			expect(source.errorWorkflowDueAt).toBeNull();
			expect(source.updatedAt).toEqual(endedAt);
		});

		it('deferErrorWorkflow and clearErrorWorkflowDue keep updated_at of the execution', async () => {
			const store = errorStore();
			const id = await failedSource(store);
			const endedAt = await backdate(id);
			const dueAt = (await loadRow(id)).errorWorkflowDueAt;
			expect(dueAt).toBeInstanceOf(Date);

			expect(await store.deferErrorWorkflow(id, dueAt as Date)).toBe(true);
			const deferred = await loadRow(id);
			expect(deferred.updatedAt).toEqual(endedAt);

			await store.clearErrorWorkflowDue(id);
			const cleared = await loadRow(id);
			expect(cleared.errorWorkflowDueAt).toBeNull();
			expect(cleared.updatedAt).toEqual(endedAt);
		});

		it('createExecution throws for an error execution whose id another execution has, and keeps the marker', async () => {
			const store = errorStore();
			const sourceId = await failedSource(store);
			const takenId = generateId();
			await store.createExecution(newRecord(takenId));

			await expect(
				store.createExecution({ ...errorRecord(sourceId), id: takenId }),
			).rejects.toThrow('duplicate key');

			expect((await loadRow(sourceId)).errorWorkflowDueAt).not.toBeNull();
		});

		it('createExecution writes one error execution when two starts race for the same source', async () => {
			const store = errorStore();
			const sourceId = await failedSource(store);

			const results = await Promise.all([
				store.createExecution(errorRecord(sourceId)),
				store.createExecution(errorRecord(sourceId)),
			]);

			expect(results.map((result) => result.errorExecutionAlreadyExists).sort()).toEqual([
				false,
				true,
			]);
			const errorExecutions = await dataSource
				.getRepository(WorkflowExecution)
				.find({ where: { errorSourceExecutionId: sourceId } });
			expect(errorExecutions).toHaveLength(1);
			expect((await loadRow(sourceId)).errorWorkflowDueAt).toBeNull();
		});

		it.each([
			{
				constraint: 'chk_workflow_execution_one_link',
				columns: {
					parentExecutionId: generateId(),
					parentStepId: generateId(),
					parentAwaited: false,
					errorSourceExecutionId: generateId(),
					errorSourceWorkflowId: 'wf-8',
				},
			},
			{
				constraint: 'chk_workflow_execution_error_source',
				columns: { errorSourceExecutionId: generateId(), errorSourceWorkflowId: null },
			},
		])('the schema rejects a row that breaks $constraint', async ({ constraint, columns }) => {
			// Straight to the table: the store checks the parent before it writes.
			const repo = dataSource.getRepository(WorkflowExecution);
			await expect(
				repo.save(
					repo.create({
						id: generateId(),
						workflowId: 'wf-8',
						status: 'queued',
						mode: 'production',
						callerContext: { hostMode: 'error' },
						responseExpectation: { kind: 'none' },
						graph: { nodes: [], edges: [] },
						workflow: {},
						...columns,
					}),
				),
			).rejects.toThrow(constraint);
		});

		it('the migration of the error workflow columns changes a table that has rows, in both directions', async () => {
			const store = errorStore();
			const sourceId = await failedSource(store);
			const errorId = generateId();
			await store.createExecution({ ...errorRecord(sourceId), id: errorId });
			const schemaObjects = async (): Promise<string[]> => {
				const rows: Array<{ name: string }> = await dataSource.query(
					`SELECT column_name AS name FROM information_schema.columns
					 WHERE table_name = 'workflow_execution'
					   AND column_name IN ('error_source_execution_id', 'error_source_workflow_id',
					                       'resolve_error_workflow_on_failure', 'error_workflow_due_at')
					 UNION ALL
					 SELECT indexname FROM pg_indexes
					 WHERE indexname IN ('idx_workflow_execution_error_source_execution_id',
					                     'idx_workflow_execution_error_workflow_due_at')
					 UNION ALL
					 SELECT conname FROM pg_constraint
					 WHERE conname IN ('chk_workflow_execution_error_source', 'chk_workflow_execution_one_link')`,
				);
				return rows.map((row) => row.name).sort();
			};
			const migration = new AddErrorWorkflowColumnsToWorkflowExecution1795132800000();
			const queryRunner = dataSource.createQueryRunner();
			await queryRunner.connect();
			try {
				await migration.down(queryRunner);
				expect(await schemaObjects()).toEqual([]);
			} finally {
				// The other tests need the schema of the newest migration.
				await migration.up(queryRunner);
				await queryRunner.release();
			}

			expect(await schemaObjects()).toHaveLength(8);
			// The rows stay. The columns come back empty, with the default for the flag.
			const source = await loadRow(sourceId);
			expect(source.resolveErrorWorkflowOnFailure).toBe(false);
			expect(source.errorWorkflowDueAt).toBeNull();
			expect((await loadRow(errorId)).errorSourceExecutionId).toBeNull();
		});
	});

	it('carries the parent CHECK and the partial parent index in the schema', async () => {
		const indexes: Array<{ indexname: string; indexdef: string }> = await dataSource.query(
			"SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'workflow_execution'",
		);
		const byName = Object.fromEntries(indexes.map((row) => [row.indexname, row.indexdef]));
		expect(byName.idx_workflow_execution_parent_execution_id).toContain('(parent_execution_id)');
		expect(byName.idx_workflow_execution_parent_execution_id).toContain(
			'WHERE (parent_execution_id IS NOT NULL)',
		);

		const [check]: Array<{ definition: string }> = await dataSource.query(
			`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
				 WHERE conname = 'chk_workflow_execution_parent'`,
		);
		expect(check.definition).toBe(
			'CHECK ((((parent_execution_id IS NULL) AND (parent_step_id IS NULL) AND (parent_awaited IS NULL)) OR ((parent_execution_id IS NOT NULL) AND (parent_step_id IS NOT NULL) AND (parent_awaited IS NOT NULL))))',
		);
	});

	it('TypeOrmExecutionStore.loadLiveSubExecutionIds lists the sub-executions that have not ended', async () => {
		const store = new TypeOrmExecutionStore(dataSource.getRepository(WorkflowExecution));
		const parentId = generateId();
		await store.createExecution({ ...newRecord(parentId), status: 'running' });
		const link = (awaited: boolean) => ({ executionId: parentId, stepId: generateId(), awaited });
		const [queued, running, waiting, completed, other] = Array.from({ length: 5 }, generateId);
		await store.createExecution({ ...newRecord(queued), status: 'queued', parent: link(true) });
		await store.createExecution({ ...newRecord(running), status: 'running', parent: link(false) });
		await store.createExecution({ ...newRecord(waiting), status: 'waiting', parent: link(true) });
		await store.createExecution({
			...newRecord(completed),
			status: 'completed',
			parent: link(true),
		});
		await store.createExecution({ ...newRecord(other), status: 'running' });

		expect((await store.loadLiveSubExecutionIds(parentId)).sort()).toEqual(
			[queued, running, waiting].sort(),
		);
	});

	it('TypeOrmExecutionViewStore.countLiveExecutions counts the running and the waiting executions', async () => {
		const executions = dataSource.getRepository(WorkflowExecution);
		const store = new TypeOrmExecutionStore(executions);
		const viewStore = new TypeOrmExecutionViewStore(
			executions,
			dataSource.getRepository(WorkflowStepExecution),
		);
		// The table keeps the rows of the earlier tests.
		const before = await viewStore.countLiveExecutions();
		for (const status of ['queued', 'running', 'running', 'waiting', 'completed'] as const) {
			await store.createExecution({ ...newRecord(generateId()), status });
		}

		expect(await viewStore.countLiveExecutions()).toEqual({
			running: before.running + 2,
			waiting: before.waiting + 1,
		});
	});

	it('TypeOrmExecutionViewStore.countLiveExecutions reports 0 for a live status without executions', async () => {
		const rollback = new Error('roll back');

		await expect(
			// The transaction rolls back, so the rows of the other tests stay as they are.
			dataSource.transaction(async (manager) => {
				const executions = manager.getRepository(WorkflowExecution);
				await executions.update(
					{ status: 'waiting' },
					{ status: 'completed', finishedAt: new Date() },
				);
				const viewStore = new TypeOrmExecutionViewStore(
					executions,
					manager.getRepository(WorkflowStepExecution),
				);

				expect((await viewStore.countLiveExecutions()).waiting).toBe(0);
				throw rollback;
			}),
		).rejects.toBe(rollback);
	});
});

function newRecord(id: string): NewExecutionRecord {
	return {
		id,
		workflowId: 'wf-8',
		status: 'queued',
		mode: 'production',
		graph: { nodes: [], edges: [], seeded: [] },
		workflow: sampleWorkflow,
		triggerOutputs: null,
		callerContext: { hostMode: 'integrated' },
		responseExpectation: { kind: 'none' },
		parent: null,
		errorSource: null,
		resolveErrorWorkflowOnFailure: false,
	};
}

async function saveExecution(
	repo: Repository<WorkflowExecution>,
	fields: { status: ExecutionStatus; finishedAt: Date | null },
): Promise<WorkflowExecution> {
	return await repo.save(
		repo.create({
			id: generateId(),
			workflowId: 'wf-7',
			mode: 'production',
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'none' },
			graph: { nodes: [], edges: [] },
			workflow: {},
			triggerOutputs: null,
			...fields,
		}),
	);
}
