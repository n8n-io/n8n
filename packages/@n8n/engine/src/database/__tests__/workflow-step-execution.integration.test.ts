import { IsNull, Not, type DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import type {
	ExecutionStatus,
	ResumeCause,
	StepSlots,
	StepStatus,
	WaitDeclaration,
} from '../../execution/execution.types';
import { StepNotFoundError, type NewStepRecord } from '../../execution/step-store';
import { createDataSource } from '../data-source';
import { WorkflowExecution } from '../entities/workflow-execution.entity';
import { WorkflowStepExecution } from '../entities/workflow-step-execution.entity';
import { generateId } from '../generate-id';
import { WidenStepStaleAfterIndex1795050000000 } from '../migrations/1795050000000-WidenStepStaleAfterIndex';
import { AddStepAttempt1795136400000 } from '../migrations/1795136400000-AddStepAttempt';
import { TypeOrmExecutionViewStore } from '../typeorm-execution-view-store';
import { TypeOrmStepStore } from '../typeorm-step-store';

describe('workflow_step_execution table (integration)', () => {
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

	/** The read path over the same table, for the step-view cases below. */
	function viewStore(): TypeOrmExecutionViewStore {
		return new TypeOrmExecutionViewStore(
			dataSource.getRepository(WorkflowExecution),
			dataSource.getRepository(WorkflowStepExecution),
		);
	}

	/** Steps FK to an execution, so create a parent row first. */
	async function createExecution(
		overrides: { workflowId?: string; status?: ExecutionStatus } = {},
	): Promise<string> {
		const repo = dataSource.getRepository(WorkflowExecution);
		const execution = repo.create({
			id: generateId(),
			workflowId: overrides.workflowId ?? 'wf-1',
			status: overrides.status ?? 'running',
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

	/** Most cases need one step; the store's API is the batch `createGraphSteps`. */
	async function createStep(
		store: TypeOrmStepStore,
		executionId: string,
		record: NewStepRecord,
	): Promise<{ id: string }> {
		const [step] = await store.createGraphSteps(executionId, [record]);
		return step;
	}

	/** Fixture-only: seeds a row in a status the creation contract forbids. */
	async function seedStep(record: {
		executionId: string;
		nodeId: string;
		iteration?: number;
		status: StepStatus;
		outputs?: StepSlots;
		waitDeclaration?: WaitDeclaration;
		waitTill?: Date | null;
		resumeCause?: ResumeCause;
		staleAfter?: Date | null;
	}): Promise<{ id: string }> {
		const repo = dataSource.getRepository(WorkflowStepExecution);
		const row = await repo.save(repo.create(record));
		return { id: row.id };
	}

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

	it('persists and retrieves a step row', async () => {
		const executionId = await createExecution();
		const repo = dataSource.getRepository(WorkflowStepExecution);

		const created = repo.create({ executionId, nodeId: 'node-a', iteration: 0, status: 'queued' });
		await repo.save(created);

		const found = await repo.findOneOrFail({ where: { id: created.id } });
		expect(found.executionId).toBe(executionId);
		expect(found.nodeId).toBe('node-a');
		expect(found.status).toBe('queued');
		expect(found.createdAt).toBeInstanceOf(Date);
	});

	it('TypeOrmStepStore.createGraphSteps persists a queued step and returns its id', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));

		const { id } = await createStep(store, executionId, {
			nodeId: 'x',
			iteration: 0,
			status: 'queued',
		});

		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.nodeId).toBe('x');
		expect(found.status).toBe('queued');
	});

	it('TypeOrmStepStore.createGraphSteps persists a batch and returns ids in input order', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));

		const ids = await store.createGraphSteps(executionId, [
			{ nodeId: 'trigger', iteration: 0, status: 'completed', outputs: [{}] },
			{ nodeId: 'a', iteration: 0, status: 'queued' },
			{ nodeId: 'b', iteration: 0, status: 'queued' },
		]);

		expect(ids).toHaveLength(3);
		expect(new Set(ids.map(({ id }) => id)).size).toBe(3);
		// the returned ids line up positionally with the records passed in
		const repo = dataSource.getRepository(WorkflowStepExecution);
		const rows = await Promise.all(
			ids.map(async ({ id }) => await repo.findOneOrFail({ where: { id } })),
		);
		expect(rows.map((r) => [r.nodeId, r.status])).toEqual([
			['trigger', 'completed'],
			['a', 'queued'],
			['b', 'queued'],
		]);
	});

	it('TypeOrmStepStore.createGraphSteps is a no-op for an empty batch', async () => {
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		expect(await store.createGraphSteps('00000000-0000-7000-8000-000000000000', [])).toEqual([]);
	});

	it.each([
		{
			violation: 'a transition-only status',
			record: { nodeId: 'x', iteration: 0, status: 'failed' },
			message: 'transition method',
		},
		{
			violation: 'outputs on a non-completed step',
			record: { nodeId: 'x', iteration: 0, status: 'queued', outputs: [{}] },
			message: 'with outputs',
		},
		{
			violation: 'a completed step without outputs',
			record: { nodeId: 'x', iteration: 0, status: 'completed' },
			message: 'without a slot list',
		},
		{
			violation: 'a completed step with null outputs',
			record: { nodeId: 'x', iteration: 0, status: 'completed', outputs: null },
			message: 'without a slot list',
		},
	])(
		'TypeOrmStepStore.createGraphSteps rejects $violation at runtime',
		async ({ record, message }) => {
			// the casts simulate a caller outside the type system
			const executionId = await createExecution();
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));

			await expect(
				store.createGraphSteps(executionId, [record as unknown as NewStepRecord]),
			).rejects.toMatchObject({
				name: 'UnexpectedError',
				message: expect.stringContaining(message) as string,
			});
		},
	);

	it('cascades step deletion when the parent execution is deleted', async () => {
		const executionId = await createExecution();
		const stepRepo = dataSource.getRepository(WorkflowStepExecution);
		await stepRepo.save(
			stepRepo.create({ executionId, nodeId: 'a', iteration: 0, status: 'queued' }),
		);

		await dataSource.getRepository(WorkflowExecution).delete({ id: executionId });

		expect(await stepRepo.count({ where: { executionId } })).toBe(0);
	});

	it('rejects a step referencing a non-existent execution (foreign key)', async () => {
		// Inserted directly: `createGraphSteps` creates nothing for an execution it cannot find.
		await expect(
			seedStep({
				executionId: '00000000-0000-7000-8000-000000000000',
				nodeId: 'a',
				status: 'queued',
			}),
		).rejects.toThrow();
	});

	it('TypeOrmStepStore.createGraphSteps creates nothing for a missing execution', async () => {
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));

		expect(
			await store.createGraphSteps('00000000-0000-7000-8000-000000000000', [
				{ nodeId: 'a', iteration: 0, status: 'queued' },
			]),
		).toEqual([]);
	});

	it('TypeOrmStepStore.loadStep returns the step, or throws when absent', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await createStep(store, executionId, {
			nodeId: 'node-a',
			iteration: 0,
			status: 'queued',
		});

		const step = await store.loadStep(id);

		// `toMatchObject`: the record carries more fields than this case checks.
		expect(step).toMatchObject({
			id,
			executionId,
			nodeId: 'node-a',
			iteration: 0,
			status: 'queued',
			outputs: null,
			error: null,
		});
		await expect(store.loadStep('00000000-0000-7000-8000-000000000000')).rejects.toThrow(
			StepNotFoundError,
		);
	});

	it('TypeOrmStepStore.claimStep only claims a queued step', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await createStep(store, executionId, {
			nodeId: 'a',
			iteration: 0,
			status: 'queued',
		});

		// the winning claim gets the step back, already `running`
		expect(await store.claimStep(id)).toMatchObject({
			id,
			executionId,
			nodeId: 'a',
			iteration: 0,
			status: 'running',
			outputs: null,
		});
		// second claim of the same step loses the race
		expect(await store.claimStep(id)).toBeNull();
		expect((await store.loadStep(id)).status).toBe('running');
	});

	it('TypeOrmStepStore.claimStep refuses once the execution ended, and ignores failed steps', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id: otherId } = await createStep(store, executionId, {
			nodeId: 'c',
			iteration: 0,
			status: 'queued',
		});
		const { id } = await createStep(store, executionId, {
			nodeId: 'b',
			iteration: 0,
			status: 'queued',
		});
		// a failed sibling does not end the execution: only the orchestrator does
		await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'failed' });

		expect(await store.claimStep(otherId)).not.toBeNull();

		await dataSource.getRepository(WorkflowExecution).update(executionId, { status: 'failed' });

		expect(await store.claimStep(id)).toBeNull();
		expect((await store.loadStep(id)).status).toBe('queued');
	});

	it('TypeOrmStepStore.createGraphSteps creates nothing once the execution ended, and ignores failed steps', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'failed' });

		expect(
			await store.createGraphSteps(executionId, [{ nodeId: 'b', iteration: 0, status: 'queued' }]),
		).toHaveLength(1);

		await dataSource.getRepository(WorkflowExecution).update(executionId, { status: 'failed' });

		// rows planned after the cancellation sweep would be stuck queued forever
		expect(
			await store.createGraphSteps(executionId, [{ nodeId: 'c', iteration: 0, status: 'queued' }]),
		).toEqual([]);
		const stepRepo = dataSource.getRepository(WorkflowStepExecution);
		expect(await stepRepo.count({ where: { executionId } })).toBe(2);
	});

	/** Starts an uncommitted write that ends the execution, as `finishExecution` does. */
	async function startEndingExecution(executionId: string) {
		const end = dataSource.createQueryRunner();
		await end.connect();
		await end.startTransaction();
		await end.query("UPDATE workflow_execution SET status = 'failed' WHERE id = $1", [executionId]);
		return {
			async commit() {
				await end.commitTransaction();
				await end.release();
			},
		};
	}

	it('TypeOrmStepStore.createGraphSteps waits out a concurrently committing end and creates nothing', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const end = await startEndingExecution(executionId);

		// the insert must park on the execution lock until the end commits
		const create = store.createGraphSteps(executionId, [
			{ nodeId: 'b', iteration: 0, status: 'queued' },
		]);
		await new Promise((resolve) => setTimeout(resolve, 150));
		await end.commit();

		expect(await create).toEqual([]);
	});

	it('TypeOrmStepStore.claimStep waits out a concurrently committing end and refuses', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await createStep(store, executionId, {
			nodeId: 'b',
			iteration: 0,
			status: 'queued',
		});
		const end = await startEndingExecution(executionId);

		// the claim must park on the execution lock until the end commits
		const claim = store.claimStep(id);
		await new Promise((resolve) => setTimeout(resolve, 150));
		await end.commit();

		expect(await claim).toBeNull();
		expect((await store.loadStep(id)).status).toBe('queued');
	});

	it('TypeOrmStepStore.completeStep persists outputs and marks the step completed', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'running' });

		expect(await store.completeStep(id, 1, [[{ json: { ok: true } }]], null)).toBe(true);

		const step = await store.loadStep(id);
		expect(step.status).toBe('completed');
		expect(step.outputs).toEqual([[{ json: { ok: true } }]]);
		expect(step.outputSources).toBeNull();
	});

	it('TypeOrmStepStore.completeStep persists where the outputs came from, and the view reports it', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'loop', iteration: 0, status: 'running' });
		const outputSources = [
			null,
			[{ nodeId: 'trigger', outputIndex: 0, iteration: 0, offset: 2, itemCount: 1 }],
		];

		expect(await store.completeStep(id, 1, [null, [{ json: { n: 3 } }]], outputSources)).toBe(true);

		expect((await store.loadStep(id)).outputSources).toEqual(outputSources);
		const { steps } = await viewStore().loadExecutionWithStepsView(executionId);
		expect(steps.map((step) => step.outputSources)).toEqual([outputSources]);
	});

	it('TypeOrmStepStore.completeStep and failStep only record a step that is running', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await createStep(store, executionId, {
			nodeId: 'a',
			iteration: 0,
			status: 'queued',
		});

		expect(await store.completeStep(id, 1, [[{ json: { ok: true } }]], null)).toBe(false);
		expect(await store.failStep(id, 1, { name: 'Error', message: 'node blew up' })).toBe(false);

		// neither the status nor the result columns moved
		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.status).toBe('queued');
		expect(found.outputs).toBeNull();
		expect(found.error).toBeNull();
	});

	it('TypeOrmStepStore.suspendStep records the declaration and its deadline, marking the step waiting', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'running' });
		const wait = {
			resumeAt: '2099-01-01T00:00:00.000Z',
			outputsAtDeadline: [[{ json: { passed: 'through' } }]],
		};

		expect(await store.suspendStep(id, 1, wait)).toBe(true);

		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.status).toBe('waiting');
		expect(found.waitDeclaration).toEqual(wait);
		expect(found.waitTill).toEqual(new Date(wait.resumeAt));
		// a suspension is not an outcome
		expect(found.outputs).toBeNull();
		expect(found.error).toBeNull();
	});

	it('TypeOrmStepStore.suspendStep leaves the deadline null for a wait that has none', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'running' });

		expect(await store.suspendStep(id, 1, { resumeBinding: 'execution' })).toBe(true);

		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.status).toBe('waiting');
		// nothing for the sweep to fire: only a resume request ends this wait
		expect(found.waitTill).toBeNull();
	});

	it('TypeOrmStepStore.suspendStep only suspends a step that is running', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await createStep(store, executionId, {
			nodeId: 'a',
			iteration: 0,
			status: 'queued',
		});

		expect(await store.suspendStep(id, 1, { resumeBinding: 'execution' })).toBe(false);

		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.status).toBe('queued');
		expect(found.waitDeclaration).toBeNull();
	});

	it.each<[ExecutionStatus, StepStatus, boolean]>([
		['running', 'waiting', true],
		['waiting', 'waiting', true],
		['completed', 'cancelled', false],
		['failed', 'cancelled', false],
		['cancelled', 'cancelled', false],
	])(
		'TypeOrmStepStore.suspendStep in a %s execution moves a running step to %s',
		async (executionStatus, stepStatus, recorded) => {
			const executionId = await createExecution({ status: executionStatus });
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
			const { id } = await seedStep({
				executionId,
				nodeId: 'a',
				iteration: 0,
				status: 'running',
				staleAfter: new Date('2099-01-01T00:00:00.000Z'),
			});

			const wait = { resumeAt: '2099-01-01T00:00:00.000Z', outputsAtDeadline: [] };
			expect(await store.suspendStep(id, 1, wait)).toBe(recorded);

			const found = await dataSource
				.getRepository(WorkflowStepExecution)
				.findOneOrFail({ where: { id } });
			expect(found.status).toBe(stepStatus);
			// the declaration of an unrecorded wait is not written
			expect(found.waitDeclaration !== null).toBe(recorded);
			expect(found.waitTill !== null).toBe(recorded);
			expect(found.staleAfter).toBeNull();
		},
	);

	it('TypeOrmStepStore.suspendStep waits out a concurrently committing cancellation and cancels the step', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'running' });

		// A cancelExecution mid-transaction, with the row lock held and the status
		// uncommitted. Without the lock, the suspension would read `running`.
		const cancellation = dataSource.createQueryRunner();
		await cancellation.connect();
		await cancellation.startTransaction();
		await cancellation.query("UPDATE workflow_execution SET status = 'cancelled' WHERE id = $1", [
			executionId,
		]);

		const suspend = store.suspendStep(id, 1, { resumeBinding: 'execution' });
		try {
			await waitUntilQueryBlocksOnLock('FOR SHARE');
			await cancellation.commitTransaction();
		} finally {
			// An open transaction keeps its lock, and `suspend` would never settle.
			if (cancellation.isTransactionActive) await cancellation.rollbackTransaction();
			await cancellation.release();
			await Promise.allSettled([suspend]);
		}

		expect(await suspend).toBe(false);
		expect((await store.loadStep(id)).status).toBe('cancelled');
	});

	it('TypeOrmStepStore.countFinishedGraphSteps does not count a waiting step', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'running' });
		await store.suspendStep(id, 1, { resumeBinding: 'execution' });

		// expected but pending: the execution stays open until the wait resolves
		expect(await store.countFinishedGraphSteps(executionId)).toBe(0);
	});

	it('TypeOrmStepStore.resumeStep queues a waiting step and records what resumed it', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const wait: WaitDeclaration = { resumeBinding: 'execution' };
		const { id } = await seedStep({
			executionId,
			nodeId: 'a',
			status: 'waiting',
			waitDeclaration: wait,
		});
		const resume: ResumeCause = { kind: 'request', outputs: [[{ json: { approved: true } }]] };

		expect(await store.resumeStep(id, resume)).toBe(true);

		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.status).toBe('queued');
		expect(found.resumeCause).toEqual(resume);
		// the declaration stays: the row is the only place it lives, and the
		// dispatch reads it after the claim
		expect(found.waitDeclaration).toEqual(wait);
	});

	it('TypeOrmStepStore.resumeStep only resumes a waiting step', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const resume: ResumeCause = { kind: 'deadline' };

		for (const status of ['queued', 'running', 'completed', 'cancelled'] as const) {
			const { id } = await seedStep({ executionId, nodeId: `n-${status}`, status });

			expect(await store.resumeStep(id, resume)).toBe(false);

			const found = await dataSource
				.getRepository(WorkflowStepExecution)
				.findOneOrFail({ where: { id } });
			expect(found.status).toBe(status);
			expect(found.resumeCause).toBeNull();
		}
	});

	it('TypeOrmStepStore.claimStep hands back the declaration and the resume of a resumed step', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const wait: WaitDeclaration = {
			resumeAt: '2099-01-01T00:00:00.000Z',
			outputsAtDeadline: [[{ json: { passed: 'through' } }]],
		};
		const { id } = await seedStep({
			executionId,
			nodeId: 'a',
			status: 'waiting',
			waitDeclaration: wait,
		});
		await store.resumeStep(id, { kind: 'deadline' });

		// the claim carries both, so dispatching a resumed step costs no extra read
		expect(await store.claimStep(id)).toMatchObject({
			id,
			status: 'running',
			waitDeclaration: wait,
			resumeCause: { kind: 'deadline' },
		});
	});

	/** A suspended row. A `waitTill` of `null` seeds a wait that only a request ends. */
	async function seedWaitingStep(
		executionId: string,
		nodeId: string,
		waitTill: Date | null,
	): Promise<{ id: string }> {
		return await seedStep({
			executionId,
			nodeId,
			status: 'waiting',
			waitDeclaration:
				waitTill === null
					? { resumeBinding: 'execution' }
					: {
							resumeAt: waitTill.toISOString(),
							outputsAtDeadline: [[{ json: { passed: 'through' } }]],
						},
			waitTill,
		});
	}

	it('TypeOrmStepStore.resumeDueSteps queues the waits that are due and leaves the rest', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedWaitingStep(executionId, 'a', new Date('2020-01-01T00:00:00.000Z'));
		// a second wait, still in the future at the instant the sweep asks about
		const { id: laterId } = await seedWaitingStep(
			executionId,
			'later',
			new Date('2020-01-03T00:00:00.000Z'),
		);

		expect(await store.resumeDueSteps(new Date('2020-01-02T00:00:00.000Z'), 10)).toEqual([
			{ id, executionId },
		]);

		const repo = dataSource.getRepository(WorkflowStepExecution);
		const found = await repo.findOneOrFail({ where: { id } });
		expect(found.status).toBe('queued');
		expect(found.resumeCause).toEqual({ kind: 'deadline' });
		// the declaration stays: the dispatch reads its captured outputs
		expect(found.waitDeclaration).not.toBeNull();

		const later = await repo.findOneOrFail({ where: { id: laterId } });
		expect(later.status).toBe('waiting');
		expect(later.resumeCause).toBeNull();
	});

	it('TypeOrmStepStore.resumeDueSteps ignores a wait that only a resume request ends', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedWaitingStep(executionId, 'a', null);

		// no deadline, so no instant makes it due. The sweep is instance-wide and
		// these cases share a database, so assert about this row rather than the
		// whole batch — a far-future instant also finds every other test's waits.
		const resumed = await store.resumeDueSteps(new Date('2099-01-01T00:00:00.000Z'), 10);
		expect(resumed.map((step) => step.id)).not.toContain(id);

		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.status).toBe('waiting');
	});

	it('TypeOrmStepStore.resumeDueSteps ignores a step that is not waiting', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		// a resumed step keeps its declaration and its past deadline, so only the
		// status keeps the sweep from resuming it twice
		const { id } = await seedWaitingStep(executionId, 'a', new Date('2020-01-01T00:00:00.000Z'));
		await store.resumeStep(id, { kind: 'deadline' });

		expect(await store.resumeDueSteps(new Date('2020-01-02T00:00:00.000Z'), 10)).toEqual([]);
	});

	it('TypeOrmStepStore.resumeDueSteps caps the batch at the limit, oldest deadline first', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id: oldest } = await seedWaitingStep(
			executionId,
			'oldest',
			new Date('2020-01-01T00:00:00.000Z'),
		);
		const { id: middle } = await seedWaitingStep(
			executionId,
			'middle',
			new Date('2020-01-02T00:00:00.000Z'),
		);
		await seedWaitingStep(executionId, 'newest', new Date('2020-01-03T00:00:00.000Z'));

		const resumed = await store.resumeDueSteps(new Date('2020-01-04T00:00:00.000Z'), 2);

		// a backlog drains in deadline order rather than starving its oldest waits.
		// Which rows are picked is ordered; the order they come back in is not —
		// `ORDER BY` sits in the subquery, and an UPDATE cannot order its RETURNING.
		expect(new Set(resumed.map(({ id }) => id))).toEqual(new Set([oldest, middle]));
	});

	/** Earlier than every other case's deadline, so only the rows seeded here are ever due. */
	const SWEEP_DUE = new Date('2019-06-01T00:00:00.000Z');

	async function seedBacklog(executionId: string, count: number): Promise<string[]> {
		const ids: string[] = [];
		for (let n = 1; n <= count; n++) {
			const { id } = await seedWaitingStep(
				executionId,
				`backlog-${n}`,
				new Date(`2019-01-0${n}T00:00:00.000Z`),
			);
			ids.push(id);
		}
		return ids;
	}

	// These two pin the concurrency contract that makes `resumeDueSteps` one
	// statement rather than a scan and a transition per row.
	it('TypeOrmStepStore.resumeDueSteps skips the rows another sweeper holds, taking the rest of the backlog', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const [first, second, third, fourth] = await seedBacklog(executionId, 4);

		// stand in for a concurrent sweeper mid-claim: hold the two oldest locked
		const other = dataSource.createQueryRunner();
		await other.connect();
		await other.startTransaction();
		const held = (await other.query(
			`SELECT id FROM workflow_step_execution
			 WHERE status = 'waiting' AND wait_till <= $1
			 ORDER BY wait_till
			 LIMIT 2
			 FOR UPDATE SKIP LOCKED`,
			[SWEEP_DUE],
		)) as Array<{ id: string }>;
		expect(held.map(({ id }) => id)).toEqual([first, second]);

		// SKIP LOCKED, so this sweep neither blocks on them nor takes them again:
		// it moves past the held head and drains the next two
		const resumed = await store.resumeDueSteps(SWEEP_DUE, 2);

		await other.commitTransaction();
		await other.release();

		expect(resumed.map(({ id }) => id).sort()).toEqual([third, fourth].sort());
	});

	it('TypeOrmStepStore.resumeDueSteps hands no step to two concurrent sweeps', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const backlog = await seedBacklog(executionId, 4);

		// both ask for more than the whole backlog at once
		const [left, right] = await Promise.all([
			store.resumeDueSteps(SWEEP_DUE, 10),
			store.resumeDueSteps(SWEEP_DUE, 10),
		]);
		const leftIds = left.map(({ id }) => id);
		const rightIds = right.map(({ id }) => id);

		// no step reached both sweeps, and between them they drained this backlog.
		// Restricted to the rows seeded here: the sweep is instance-wide, so an
		// earlier case's still-waiting rows are legitimately in the batch too.
		const seeded = (ids: string[]) => ids.filter((id) => backlog.includes(id));
		expect(leftIds.filter((id) => rightIds.includes(id))).toEqual([]);
		expect([...seeded(leftIds), ...seeded(rightIds)].sort()).toEqual([...backlog].sort());
	});

	/**
	 * `nextWaitDeadline` reads every waiting row in the instance, and these cases
	 * share a database. Deadlines sit in 2018, earlier than every other case's,
	 * so the minimum is always a row seeded here.
	 */
	it('TypeOrmStepStore.nextWaitDeadline returns the earliest waiting deadline', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const earliest = new Date('2018-01-01T00:00:00.000Z');
		await seedWaitingStep(executionId, 'later', new Date('2018-06-01T00:00:00.000Z'));
		await seedWaitingStep(executionId, 'earliest', earliest);

		expect(await store.nextWaitDeadline()).toEqual(earliest);
	});

	it('TypeOrmStepStore.nextWaitDeadline ignores rows the sweep cannot fire', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const waiting = new Date('2018-01-01T00:00:00.000Z');
		await seedWaitingStep(executionId, 'waiting', waiting);
		// a wait that only a request ends carries no deadline at all
		await seedWaitingStep(executionId, 'no-deadline', null);
		// a resumed row keeps an earlier deadline, but its status excludes it
		const { id } = await seedWaitingStep(
			executionId,
			'resumed',
			new Date('2017-01-01T00:00:00.000Z'),
		);
		await store.resumeStep(id, { kind: 'deadline' });

		expect(await store.nextWaitDeadline()).toEqual(waiting);
	});

	it('TypeOrmStepStore.cancelPendingSteps cancels queued and waiting steps and nothing else', async () => {
		const executionId = await createExecution();
		const otherExecutionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id: queuedId } = await createStep(store, executionId, {
			nodeId: 'a',
			iteration: 0,
			status: 'queued',
		});
		const { id: runningId } = await seedStep({
			executionId,
			nodeId: 'b',
			iteration: 0,
			status: 'running',
		});
		const { id: completedId } = await createStep(store, executionId, {
			nodeId: 'c',
			iteration: 0,
			status: 'completed',
			outputs: [{}],
		});
		const { id: waitingId } = await seedWaitingStep(
			executionId,
			'd',
			new Date('2099-01-01T00:00:00.000Z'),
		);
		// scoped to the execution: a sibling execution's queued work is untouched
		const { id: otherId } = await createStep(store, otherExecutionId, {
			nodeId: 'a',
			iteration: 0,
			status: 'queued',
		});

		await store.cancelPendingSteps(executionId);

		expect((await store.loadStep(queuedId)).status).toBe('cancelled');
		// a waiting step is pending too: nothing runs it, and nothing will resume it
		// once the execution is over
		expect((await store.loadStep(waitingId)).status).toBe('cancelled');
		// a running step keeps its claim: its worker still owns the outcome
		expect((await store.loadStep(runningId)).status).toBe('running');
		expect((await store.loadStep(completedId)).status).toBe('completed');
		expect((await store.loadStep(otherId)).status).toBe('queued');
	});

	it('TypeOrmStepStore.resumeDueSteps ignores a wait that cancelPendingSteps cancelled', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		// due long ago, so only the status can keep the sweep away from it
		const { id } = await seedWaitingStep(executionId, 'a', new Date('2019-02-01T00:00:00.000Z'));

		await store.cancelPendingSteps(executionId);

		const resumed = await store.resumeDueSteps(new Date('2019-06-01T00:00:00.000Z'), 10);
		expect(resumed.map((step) => step.id)).not.toContain(id);
		expect((await store.loadStep(id)).status).toBe('cancelled');
	});

	it('TypeOrmStepStore.cancelStep settles a running step and nothing else', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const running = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'running' });
		const queued = await createStep(store, executionId, {
			nodeId: 'b',
			iteration: 0,
			status: 'queued',
		});

		expect(await store.cancelStep(running.id, 1)).toBe(true);
		expect(await store.cancelStep(queued.id, 1)).toBe(false);

		expect((await store.loadStep(running.id)).status).toBe('cancelled');
		expect((await store.loadStep(queued.id)).status).toBe('queued');
	});

	it('TypeOrmStepStore.failStep persists the error and marks the step failed', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'running' });

		const error = {
			name: 'Error',
			message: 'node blew up',
			stack: 'Error: node blew up\n    at somewhere',
			details: { httpCode: '500' },
		};
		expect(await store.failStep(id, 1, error)).toBe(true);

		const found = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { id } });
		expect(found.status).toBe('failed');
		expect(found.error).toEqual(error);
	});

	it('TypeOrmStepStore.loadFailedGraphSteps orders the failed steps by settle time, not by node id', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const settledLater = await seedStep({ executionId, nodeId: 'a', status: 'running' });
		const settledFirst = await seedStep({ executionId, nodeId: 'z', status: 'running' });
		await seedStep({ executionId, nodeId: 'm', status: 'running' });
		await store.failStep(settledFirst.id, 1, { name: 'Error', message: 'z failed' });
		await store.failStep(settledLater.id, 1, { name: 'Error', message: 'a failed' });
		// Set the settle times, so that the order does not depend on the clock.
		const table = dataSource.getRepository(WorkflowStepExecution).metadata.tableName;
		const setSettledAt = async (id: string, at: string) =>
			await dataSource.query(`UPDATE ${table} SET updated_at = $1 WHERE id = $2`, [at, id]);
		await setSettledAt(settledFirst.id, '2026-01-01T00:00:00.100Z');
		await setSettledAt(settledLater.id, '2026-01-01T00:00:00.300Z');

		const steps = await store.loadFailedGraphSteps(executionId);

		expect(steps.map(({ id }) => id)).toEqual([settledFirst.id, settledLater.id]);
		expect(steps[0].error).toEqual({ name: 'Error', message: 'z failed' });
	});

	it('TypeOrmStepStore.loadFailedGraphSteps breaks a settle time tie by creation, as the view does', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const seeded = [
			await seedStep({ executionId, nodeId: 'a', status: 'running' }),
			await seedStep({ executionId, nodeId: 'z', status: 'running' }),
		];
		for (const { id } of seeded) await store.failStep(id, 1, { name: 'Error', message: id });
		// The same settle time for both, and the creation order opposite to the id
		// order, so that an order by id gives the other answer.
		const [lowerId, higherId] = seeded.map(({ id }) => id).sort();
		const table = dataSource.getRepository(WorkflowStepExecution).metadata.tableName;
		const setTimes = async (id: string, createdAt: string) =>
			await dataSource.query(
				`UPDATE ${table} SET created_at = $1, updated_at = '2026-01-01T00:00:01.000Z' WHERE id = $2`,
				[createdAt, id],
			);
		await setTimes(higherId, '2026-01-01T00:00:00.100Z');
		await setTimes(lowerId, '2026-01-01T00:00:00.300Z');

		const steps = await store.loadFailedGraphSteps(executionId);
		const view = await viewStore().loadExecutionWithStepsView(executionId);

		expect(steps.map(({ id }) => id)).toEqual([higherId, lowerId]);
		expect(steps.map(({ id }) => id)).toEqual(
			view.steps.filter(({ status }) => status === 'failed').map(({ id }) => id),
		);
	});

	it('TypeOrmStepStore.loadFailedGraphSteps returns no steps when no step failed', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await seedStep({ executionId, nodeId: 'a', status: 'running' });

		expect(await store.loadFailedGraphSteps(executionId)).toEqual([]);
	});

	it.each<[ExecutionStatus, StepStatus, boolean]>([
		['running', 'failed', true],
		['waiting', 'failed', true],
		['completed', 'cancelled', false],
		['failed', 'cancelled', false],
		['cancelled', 'cancelled', false],
	])(
		'TypeOrmStepStore.failWaitingStep in a %s execution moves a waiting step to %s',
		async (executionStatus, stepStatus, recorded) => {
			const executionId = await createExecution({ status: executionStatus });
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
			const { id } = await seedStep({
				executionId,
				nodeId: 'a',
				iteration: 0,
				status: 'waiting',
				waitDeclaration: { subExecutionId: 'exec-sub' },
			});

			const error = { name: 'Error', message: 'admittance rejected' };
			expect(await store.failWaitingStep(id, error)).toBe(recorded);

			const found = await dataSource
				.getRepository(WorkflowStepExecution)
				.findOneOrFail({ where: { id } });
			expect(found.status).toBe(stepStatus);
			expect(found.error).toEqual(recorded ? error : null);
		},
	);

	it('TypeOrmStepStore.failWaitingStep waits out a concurrently committing cancellation and cancels the step', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status: 'waiting' });

		const cancellation = dataSource.createQueryRunner();
		await cancellation.connect();
		await cancellation.startTransaction();
		await cancellation.query("UPDATE workflow_execution SET status = 'cancelled' WHERE id = $1", [
			executionId,
		]);

		const fail = store.failWaitingStep(id, { name: 'Error', message: 'x' });
		try {
			await waitUntilQueryBlocksOnLock('FOR SHARE');
			await cancellation.commitTransaction();
		} finally {
			if (cancellation.isTransactionActive) await cancellation.rollbackTransaction();
			await cancellation.release();
			await Promise.allSettled([fail]);
		}

		expect((await store.loadStep(id)).status).toBe('cancelled');
	});

	it.each(['queued', 'running'] as const)(
		'TypeOrmStepStore.failWaitingStep leaves a %s step alone',
		async (status) => {
			const executionId = await createExecution();
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
			const { id } = await seedStep({ executionId, nodeId: 'a', iteration: 0, status });

			expect(await store.failWaitingStep(id, { name: 'Error', message: 'x' })).toBe(false);

			const found = await dataSource
				.getRepository(WorkflowStepExecution)
				.findOneOrFail({ where: { id } });
			expect(found.status).toBe(status);
			expect(found.error).toBeNull();
		},
	);

	it('TypeOrmStepStore.loadGraphStepsByNodeIds returns every pass of the named nodes, with outputs', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await seedStep({
			executionId,
			nodeId: 'a',
			status: 'completed',
			outputs: [[{ json: { a: 0 } }]],
		});
		await seedStep({
			executionId,
			nodeId: 'b',
			status: 'completed',
			outputs: [[{ json: { b: 1 } }]],
			iteration: 1,
		});
		await seedStep({
			executionId,
			nodeId: 'b',
			status: 'completed',
			outputs: [[{ json: { b: 0 } }]],
		});
		await seedStep({
			executionId,
			nodeId: 'c',
			status: 'completed',
			outputs: [[{ json: { c: 0 } }]],
		});

		const steps = await store.loadGraphStepsByNodeIds(executionId, ['b', 'a']);

		expect(steps.map(({ nodeId, iteration, outputs }) => ({ nodeId, iteration, outputs }))).toEqual(
			[
				{ nodeId: 'a', iteration: 0, outputs: [[{ json: { a: 0 } }]] },
				{ nodeId: 'b', iteration: 0, outputs: [[{ json: { b: 0 } }]] },
				{ nodeId: 'b', iteration: 1, outputs: [[{ json: { b: 1 } }]] },
			],
		);
		expect(await store.loadGraphStepsByNodeIds(executionId, [])).toEqual([]);
	});

	it('TypeOrmStepStore.createGraphSteps persists a skipped step (settled at birth)', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));

		const { id } = await createStep(store, executionId, {
			nodeId: 'x',
			iteration: 0,
			status: 'skipped',
		});

		const step = await store.loadStep(id);
		expect(step.status).toBe('skipped');
		expect(step.outputs).toBeNull();
	});

	it('TypeOrmStepStore.loadGraphStepsByKeys returns rows keyed by step key, omitting absent keys', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id: aId } = await seedStep({
			executionId,
			nodeId: 'a',
			iteration: 0,
			status: 'running',
		});
		// a multi-slot output with a dead slot round-trips as stored
		await store.completeStep(aId, 1, [[{ json: { from: 'a' } }], null], null);
		const { id: bId } = await createStep(store, executionId, {
			nodeId: 'b',
			iteration: 0,
			status: 'skipped',
		});
		await createStep(store, executionId, { nodeId: 'c', iteration: 0, status: 'queued' });
		// scoped to the execution: a sibling execution's row for 'a' must not leak in
		const otherExecutionId = await createExecution();
		await createStep(store, otherExecutionId, { nodeId: 'a', iteration: 0, status: 'queued' });

		const steps = await store.loadGraphStepsByKeys(
			executionId,
			['a', 'b', 'c', 'd'].map((nodeId) => ({ nodeId, iteration: 0 })),
		);

		// 'd' has no row, so it has no key — absence means "not planned yet"
		expect(Object.keys(steps).sort()).toEqual(['a@0', 'b@0', 'c@0']);
		expect(steps['a@0']).toMatchObject({
			id: aId,
			iteration: 0,
			status: 'completed',
			outputs: [[{ json: { from: 'a' } }], null],
		});
		expect(steps['b@0']).toMatchObject({ id: bId, status: 'skipped', outputs: null });
		expect(steps['c@0']).toMatchObject({ status: 'queued', outputs: null });
	});

	it('TypeOrmStepStore.loadGraphStepSummariesByKeys reports per-slot liveness without payloads', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const { id: aId } = await seedStep({
			executionId,
			nodeId: 'a',
			iteration: 0,
			status: 'running',
		});
		// slot 0 has data, slot 1 was never fired, slot 2 ran but produced zero
		// items — [] is live, only JSON null marks a dead slot
		await store.completeStep(aId, 1, [[{ json: { big: 'payload' } }], null, []], null);
		const { id: bId } = await createStep(store, executionId, {
			nodeId: 'b',
			iteration: 0,
			status: 'skipped',
		});
		await createStep(store, executionId, { nodeId: 'c', iteration: 0, status: 'queued' });
		// scoped to the execution: a sibling execution's row for 'a' must not leak in
		const otherExecutionId = await createExecution();
		await createStep(store, otherExecutionId, { nodeId: 'a', iteration: 0, status: 'queued' });

		const summaries = await store.loadGraphStepSummariesByKeys(
			executionId,
			['a', 'b', 'c', 'd'].map((nodeId) => ({ nodeId, iteration: 0 })),
		);

		expect(Object.keys(summaries).sort()).toEqual(['a@0', 'b@0', 'c@0']);
		expect(summaries['a@0']).toEqual({
			id: aId,
			nodeId: 'a',
			iteration: 0,
			status: 'completed',
			filledOutputSlots: [true, false, true],
		});
		expect(summaries['b@0']).toEqual({
			id: bId,
			nodeId: 'b',
			iteration: 0,
			status: 'skipped',
			filledOutputSlots: [],
		});
		expect(summaries['c@0']).toMatchObject({ status: 'queued', filledOutputSlots: [] });
	});

	it('TypeOrmStepStore.loadGraphStepSummariesByKeys is a no-op for no keys', async () => {
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		expect(
			await store.loadGraphStepSummariesByKeys('00000000-0000-7000-8000-000000000000', []),
		).toEqual({});
	});

	it('TypeOrmStepStore.loadGraphStepsByKeys is a no-op for no keys', async () => {
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		expect(await store.loadGraphStepsByKeys('00000000-0000-7000-8000-000000000000', [])).toEqual(
			{},
		);
	});

	it('TypeOrmStepStore.countFinishedGraphSteps counts completed and skipped rows only, per execution', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await store.createGraphSteps(executionId, [
			{ nodeId: 'trigger', iteration: 0, status: 'completed', outputs: [{}] },
			{ nodeId: 'a', iteration: 0, status: 'skipped' },
			{ nodeId: 'c', iteration: 0, status: 'queued' },
		]);
		await seedStep({ executionId, nodeId: 'b', iteration: 0, status: 'cancelled' });
		await seedStep({ executionId, nodeId: 'd', iteration: 0, status: 'running' });
		const { id: eId } = await seedStep({
			executionId,
			nodeId: 'e',
			iteration: 0,
			status: 'running',
		});
		await store.failStep(eId, 1, { name: 'Error', message: 'node blew up' });
		// a sibling execution's settled rows must not count
		const otherExecutionId = await createExecution();
		await createStep(store, otherExecutionId, {
			nodeId: 'x',
			iteration: 0,
			status: 'completed',
			outputs: [{}],
		});

		// trigger, a — not b (cancelled), c (queued), d (running) or e (failed)
		expect(await store.countFinishedGraphSteps(executionId)).toBe(2);
	});

	it('rejects an invalid status (check constraint)', async () => {
		const executionId = await createExecution();
		const repo = dataSource.getRepository(WorkflowStepExecution);
		await expect(
			repo.save(
				repo.create({ executionId, nodeId: 'a', iteration: 0, status: 'bogus' as StepStatus }),
			),
		).rejects.toThrow();
	});

	// Planning leans on this: two workers that concurrently decide the same step is
	// ready both insert, and the loser is skipped rather than duplicating the node.
	it('TypeOrmStepStore.createGraphSteps skips a node already planned, keeping the rest', async () => {
		const executionId = await createExecution();
		const repo = dataSource.getRepository(WorkflowStepExecution);
		const store = new TypeOrmStepStore(repo);
		await createStep(store, executionId, { nodeId: 'a', iteration: 0, status: 'queued' });

		// 'a' is taken; 'b' is not, and must still land — the whole point of skipping
		// the conflict rather than failing the statement
		const created = await store.createGraphSteps(executionId, [
			{ nodeId: 'a', iteration: 0, status: 'queued' },
			{ nodeId: 'b', iteration: 0, status: 'queued' },
		]);

		expect(created).toEqual([{ id: expect.any(String) as string, nodeId: 'b', iteration: 0 }]);
		// `count({ where })`, not `countBy`, for the reason given in `loadStep`
		expect(await repo.count({ where: { executionId, nodeId: 'a' } })).toBe(1);
		expect(await repo.count({ where: { executionId, nodeId: 'b' } })).toBe(1);
	});

	it('scopes the one-step-per-node key to a single execution', async () => {
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const executionId = await createExecution();
		const otherExecutionId = await createExecution();
		await createStep(store, executionId, { nodeId: 'a', iteration: 0, status: 'queued' });

		const created = await store.createGraphSteps(otherExecutionId, [
			{ nodeId: 'a', iteration: 0, status: 'queued' },
		]);

		expect(created).toEqual([{ id: expect.any(String) as string, nodeId: 'a', iteration: 0 }]);
	});

	// The run dimension (CAT-2875): a loop member runs once per pass, one row
	// per run, so uniqueness holds per (execution, node, iteration).
	it('TypeOrmStepStore.createGraphSteps accepts the same node at a new iteration and dedups within one', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await createStep(store, executionId, { nodeId: 'b', iteration: 0, status: 'queued' });

		const created = await store.createGraphSteps(executionId, [
			// iteration 0 is taken; iteration 1 is a legitimately new row
			{ nodeId: 'b', iteration: 0, status: 'queued' },
			{ nodeId: 'b', iteration: 1, status: 'queued' },
		]);

		expect(created).toEqual([{ id: expect.any(String) as string, nodeId: 'b', iteration: 1 }]);
	});

	it('TypeOrmStepStore.createGraphSteps rejects a negative or fractional iteration at runtime', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));

		for (const iteration of [-1, 0.5]) {
			await expect(
				store.createGraphSteps(executionId, [{ nodeId: 'x', iteration, status: 'queued' }]),
			).rejects.toMatchObject({
				name: 'UnexpectedError',
				message: expect.stringContaining('non-negative integers') as string,
			});
		}
	});

	it('TypeOrmStepStore.loadGraphStepsByKeys and loadGraphStepSummariesByKeys distinguish iterations of one node', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await store.createGraphSteps(executionId, [
			{ nodeId: 'b', iteration: 0, status: 'completed', outputs: [null, [{ json: { n: 0 } }]] },
			{ nodeId: 'b', iteration: 1, status: 'queued' },
		]);

		const steps = await store.loadGraphStepsByKeys(executionId, [
			{ nodeId: 'b', iteration: 0 },
			{ nodeId: 'b', iteration: 1 },
			{ nodeId: 'b', iteration: 2 },
		]);
		expect(Object.keys(steps).sort()).toEqual(['b@0', 'b@1']);
		expect(steps['b@0']).toMatchObject({ status: 'completed' });
		expect(steps['b@1']).toMatchObject({ status: 'queued' });

		const summaries = await store.loadGraphStepSummariesByKeys(executionId, [
			{ nodeId: 'b', iteration: 0 },
			{ nodeId: 'b', iteration: 1 },
		]);
		expect(Object.keys(summaries).sort()).toEqual(['b@0', 'b@1']);
		expect(summaries['b@0']).toMatchObject({ iteration: 0, filledOutputSlots: [false, true] });
		expect(summaries['b@1']).toMatchObject({ iteration: 1, filledOutputSlots: [] });
	});

	it('TypeOrmStepStore.claimStep hands back the claimed iteration', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		const [step] = await store.createGraphSteps(executionId, [
			{ nodeId: 'b', iteration: 3, status: 'queued' },
		]);

		expect(await store.claimStep(step.id)).toMatchObject({
			id: step.id,
			nodeId: 'b',
			iteration: 3,
			status: 'running',
		});
	});

	it("TypeOrmStepStore.loadLatestGraphStepSummaries returns each node's highest-iteration row", async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await store.createGraphSteps(executionId, [
			{ nodeId: 'b', iteration: 0, status: 'completed', outputs: [null, [{ json: {} }]] },
			{ nodeId: 'b', iteration: 1, status: 'completed', outputs: [[{ json: {} }], null] },
		]);
		// a sibling execution's higher iteration must not leak in
		const otherExecutionId = await createExecution();
		await store.createGraphSteps(otherExecutionId, [
			{ nodeId: 'b', iteration: 5, status: 'queued' },
		]);

		await store.createGraphSteps(executionId, [
			{ nodeId: 'c', iteration: 0, status: 'completed', outputs: [[{ json: {} }]] },
		]);

		const latest = await store.loadLatestGraphStepSummaries(executionId, ['b', 'c', 'ghost']);

		expect(latest.b).toMatchObject({
			nodeId: 'b',
			iteration: 1,
			status: 'completed',
			filledOutputSlots: [true, false],
		});
		expect(latest.c).toMatchObject({ nodeId: 'c', iteration: 0 });
		expect(latest.ghost).toBeUndefined();

		expect(await store.loadLatestGraphStepSummaries(executionId, [])).toEqual({});
	});

	describe('stale_after', () => {
		const staleness = { queuedMs: 10_000, runningStepMs: 50_000 };

		function stalenessStore(): TypeOrmStepStore {
			return new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution), staleness);
		}

		async function loadStaleAfter(id: string): Promise<Date | null> {
			const row = await dataSource.getRepository(WorkflowStepExecution).findOneOrFail({
				where: { id },
			});
			return row.staleAfter;
		}

		/** Runs `write`, then checks that it set `stale_after` to its own time plus `thresholdMs`. */
		async function expectStaleAfter(
			id: () => string,
			thresholdMs: number,
			write: () => Promise<unknown>,
		): Promise<void> {
			const before = Date.now();
			await write();
			const after = Date.now();

			const staleAfter = await loadStaleAfter(id());
			expect(staleAfter?.getTime()).toBeGreaterThanOrEqual(before + thresholdMs);
			expect(staleAfter?.getTime()).toBeLessThanOrEqual(after + thresholdMs);
		}

		it.each(['queued', 'skipped', 'completed'])(
			'createGraphSteps writes the queue threshold on a step that is created %s',
			async (nodeId) => {
				const executionId = await createExecution();
				const store = stalenessStore();
				let created: Array<{ id: string; nodeId: string }> = [];

				// Each of the three rows has a message on a queue: `step:ready` for the
				// `queued` row, and `step:settled` for the rows that are created settled.
				await expectStaleAfter(
					() => created.find((step) => step.nodeId === nodeId)?.id ?? '',
					staleness.queuedMs,
					async () => {
						created = await store.createGraphSteps(executionId, [
							{ nodeId: 'queued', iteration: 0, status: 'queued' },
							{ nodeId: 'skipped', iteration: 0, status: 'skipped' },
							{ nodeId: 'completed', iteration: 0, status: 'completed', outputs: [] },
						]);
					},
				);
			},
		);

		it('claimStep writes the run threshold', async () => {
			const executionId = await createExecution();
			const store = stalenessStore();
			const { id } = await createStep(store, executionId, {
				nodeId: 'a',
				iteration: 0,
				status: 'queued',
			});

			await expectStaleAfter(
				() => id,
				staleness.runningStepMs,
				async () => await store.claimStep(id),
			);
		});

		it('resumeStep writes the queue threshold', async () => {
			const executionId = await createExecution();
			const { id } = await seedStep({ executionId, nodeId: 'a', status: 'waiting' });

			await expectStaleAfter(
				() => id,
				staleness.queuedMs,
				async () => await stalenessStore().resumeStep(id, { kind: 'deadline' }),
			);
		});

		it('resumeDueSteps writes the queue threshold', async () => {
			const executionId = await createExecution();
			const { id } = await seedStep({
				executionId,
				nodeId: 'a',
				status: 'waiting',
				waitTill: new Date('2020-01-01T00:00:00.000Z'),
			});

			await expectStaleAfter(
				() => id,
				staleness.queuedMs,
				async () =>
					await stalenessStore().resumeDueSteps(new Date('2020-01-02T00:00:00.000Z'), 500),
			);
		});

		it.each<[string, (store: TypeOrmStepStore, id: string) => Promise<boolean>]>([
			['completeStep', async (store, id) => await store.completeStep(id, 1, [], null)],
			[
				'failStep',
				async (store, id) => await store.failStep(id, 1, { name: 'Error', message: 'x' }),
			],
		])('%s writes the queue threshold on the settled step', async (_name, write) => {
			const executionId = await createExecution();
			const store = stalenessStore();
			const { id } = await createStep(store, executionId, {
				nodeId: 'a',
				iteration: 0,
				status: 'queued',
			});
			await store.claimStep(id);

			await expectStaleAfter(
				() => id,
				staleness.queuedMs,
				async () => expect(await write(store, id)).toBe(true),
			);
		});

		it('failWaitingStep writes the queue threshold on the settled step', async () => {
			const executionId = await createExecution();
			const { id } = await seedStep({ executionId, nodeId: 'a', status: 'waiting' });

			await expectStaleAfter(
				() => id,
				staleness.queuedMs,
				async () =>
					expect(await stalenessStore().failWaitingStep(id, { name: 'Error', message: 'x' })).toBe(
						true,
					),
			);
		});

		it.each<[string, (store: TypeOrmStepStore, id: string) => Promise<boolean>]>([
			[
				'suspendStep',
				async (store, id) =>
					await store.suspendStep(id, 1, {
						resumeAt: '2099-01-01T00:00:00.000Z',
						outputsAtDeadline: [],
					}),
			],
			['cancelStep', async (store, id) => await store.cancelStep(id, 1)],
		])('%s clears the value of a running step', async (_name, write) => {
			const executionId = await createExecution();
			const store = stalenessStore();
			const { id } = await createStep(store, executionId, {
				nodeId: 'a',
				iteration: 0,
				status: 'queued',
			});
			await store.claimStep(id);
			expect(await loadStaleAfter(id)).not.toBeNull();

			expect(await write(store, id)).toBe(true);

			expect(await loadStaleAfter(id)).toBeNull();
		});

		it('cancelPendingSteps clears the value of a queued step', async () => {
			const executionId = await createExecution();
			const store = stalenessStore();
			const { id } = await createStep(store, executionId, {
				nodeId: 'a',
				iteration: 0,
				status: 'queued',
			});
			expect(await loadStaleAfter(id)).not.toBeNull();

			await store.cancelPendingSteps(executionId);

			expect(await loadStaleAfter(id)).toBeNull();
		});

		it('findStaleQueuedSteps returns the queued steps whose time has passed, oldest first', async () => {
			const repo = dataSource.getRepository(WorkflowStepExecution);
			// The rows of the earlier tests share this table, so remove them from the search.
			await repo.update({ status: 'queued' }, { staleAfter: null });
			const executionId = await createExecution();
			const store = stalenessStore();
			const seed = async (nodeId: string, staleAfter: Date | null, claim = false) => {
				const { id } = await createStep(store, executionId, {
					nodeId,
					iteration: 0,
					status: 'queued',
				});
				if (claim) await store.claimStep(id);
				await repo.update({ id }, { staleAfter });
				return id;
			};
			const newer = await seed('newer', new Date('2020-01-01T00:02:00.000Z'));
			const older = await seed('older', new Date('2020-01-01T00:01:00.000Z'));
			// not returned: the time has not passed, the status is not `queued`, or no time exists
			await seed('later', new Date('2020-01-01T00:04:00.000Z'));
			await seed('running', new Date('2020-01-01T00:01:00.000Z'), true);
			await seed('no-time', null);
			const at = new Date('2020-01-01T00:03:00.000Z');

			expect(await store.findStaleQueuedSteps(at, 10)).toEqual([
				{ id: older, executionId, staleAfter: new Date('2020-01-01T00:01:00.000Z') },
				{ id: newer, executionId, staleAfter: new Date('2020-01-01T00:02:00.000Z') },
			]);
			expect(await store.findStaleQueuedSteps(at, 1)).toEqual([
				{ id: older, executionId, staleAfter: new Date('2020-01-01T00:01:00.000Z') },
			]);
		});

		it.each([
			{ elapsedMs: 0, expectedAdvanceMs: 1 },
			{ elapsedMs: 20_000, expectedAdvanceMs: 20_000 },
		])(
			'renewQueuedStep moves the deadline forward once for one observed value after $elapsedMs ms',
			async ({ elapsedMs, expectedAdvanceMs }) => {
				const executionId = await createExecution();
				const store = stalenessStore();
				const now = Date.now();
				const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
				onTestFinished(() => {
					clock.mockRestore();
				});

				const { id } = await createStep(store, executionId, {
					nodeId: 'a',
					iteration: 0,
					status: 'queued',
				});
				const observed = await loadStaleAfter(id);
				if (!observed) throw new Error('expected a stale_after value');
				clock.mockReturnValue(now + elapsedMs);

				expect(await store.renewQueuedStep(id, observed)).toBe(true);
				expect(await store.renewQueuedStep(id, observed)).toBe(false);
				expect(await loadStaleAfter(id)).toEqual(new Date(observed.getTime() + expectedAdvanceMs));
			},
		);

		it('findStaleRunningSteps returns the running steps whose time has passed, oldest first', async () => {
			const repo = dataSource.getRepository(WorkflowStepExecution);
			// The rows of the earlier tests share this table, so remove them from the search.
			await repo.update({ status: 'running' }, { staleAfter: null });
			const executionId = await createExecution();
			const store = stalenessStore();
			const seed = async (nodeId: string, staleAfter: Date | null, claim = true) => {
				const { id } = await createStep(store, executionId, {
					nodeId,
					iteration: 0,
					status: 'queued',
				});
				if (claim) await store.claimStep(id);
				await repo.update({ id }, { staleAfter });
				return id;
			};
			const newer = await seed('newer', new Date('2020-01-01T00:02:00.000Z'));
			const older = await seed('older', new Date('2020-01-01T00:01:00.000Z'));
			// not returned: the time has not passed, the status is not `running`, or no time exists
			await seed('later', new Date('2020-01-01T00:04:00.000Z'));
			await seed('queued', new Date('2020-01-01T00:01:00.000Z'), false);
			await seed('no-time', null);
			const at = new Date('2020-01-01T00:03:00.000Z');

			expect(await store.findStaleRunningSteps(at, 10)).toEqual([
				{ id: older, staleAfter: new Date('2020-01-01T00:01:00.000Z') },
				{ id: newer, staleAfter: new Date('2020-01-01T00:02:00.000Z') },
			]);
			expect(await store.findStaleRunningSteps(at, 1)).toEqual([
				{ id: older, staleAfter: new Date('2020-01-01T00:01:00.000Z') },
			]);
		});

		describe('failStaleRunningStep', () => {
			const error = { name: 'StaleRunningStepError', message: 'still running' };

			async function claimedStep(store: TypeOrmStepStore) {
				const executionId = await createExecution();
				const { id } = await createStep(store, executionId, {
					nodeId: 'a',
					iteration: 0,
					status: 'queued',
				});
				await store.claimStep(id);
				const observed = await loadStaleAfter(id);
				if (!observed) throw new Error('expected a stale_after value');
				return { id, observed };
			}

			it('fails the step once for one observed value, and writes the queue threshold', async () => {
				const store = stalenessStore();
				const { id, observed } = await claimedStep(store);

				await expectStaleAfter(
					() => id,
					staleness.queuedMs,
					async () => expect(await store.failStaleRunningStep(id, observed, error)).toBe(true),
				);

				expect(await store.loadStep(id)).toMatchObject({ status: 'failed', error });
				expect(await store.failStaleRunningStep(id, observed, error)).toBe(false);
			});

			it('changes nothing when the step completed after the read', async () => {
				const store = stalenessStore();
				const { id, observed } = await claimedStep(store);
				await store.completeStep(id, 1, [[]], null);

				expect(await store.failStaleRunningStep(id, observed, error)).toBe(false);

				expect(await store.loadStep(id)).toMatchObject({ status: 'completed', error: null });
			});

			it('changes nothing when the observed time is not the time of the row', async () => {
				const store = stalenessStore();
				const { id, observed } = await claimedStep(store);
				// The step waited, resumed and was claimed again, so it has a new time.
				const earlier = new Date(observed.getTime() - 1_000);

				expect(await store.failStaleRunningStep(id, earlier, error)).toBe(false);

				expect(await store.loadStep(id)).toMatchObject({ status: 'running' });
				expect(await loadStaleAfter(id)).toEqual(observed);
			});

			it('makes a late outcome write of the worker change nothing', async () => {
				const store = stalenessStore();
				const { id, observed } = await claimedStep(store);
				await store.failStaleRunningStep(id, observed, error);

				expect(await store.completeStep(id, 1, [[]], null)).toBe(false);
				expect(await store.failStep(id, 1, { name: 'Error', message: 'late' })).toBe(false);

				expect(await store.loadStep(id)).toMatchObject({ status: 'failed', error });
			});
		});

		describe('requeueStaleRunningStep', () => {
			async function claimedStep(store: TypeOrmStepStore, status: ExecutionStatus = 'running') {
				const executionId = await createExecution();
				const { id } = await createStep(store, executionId, {
					nodeId: 'a',
					iteration: 0,
					status: 'queued',
				});
				const claimed = await store.claimStep(id);
				// The execution ends after the claim, as it does when a sibling step fails.
				if (status !== 'running') {
					await dataSource.getRepository(WorkflowExecution).update({ id: executionId }, { status });
				}
				const observed = await loadStaleAfter(id);
				if (!claimed || !observed) throw new Error('expected a claimed step');
				return { id, observed, attempt: claimed.attempt };
			}

			it('queues the step again once for one observed value, with the next attempt', async () => {
				const store = stalenessStore();
				const { id, observed, attempt } = await claimedStep(store);
				expect(attempt).toBe(1);

				await expectStaleAfter(
					() => id,
					staleness.queuedMs,
					async () => expect(await store.requeueStaleRunningStep(id, observed)).toBe(true),
				);

				expect(await store.loadStep(id)).toMatchObject({ status: 'queued', attempt: 2 });
				expect(await store.requeueStaleRunningStep(id, observed)).toBe(false);
				expect(await store.loadStep(id)).toMatchObject({ status: 'queued', attempt: 2 });
			});

			it('changes nothing when the observed time is not the time of the row', async () => {
				const store = stalenessStore();
				const { id, observed } = await claimedStep(store);
				const earlier = new Date(observed.getTime() - 1_000);

				expect(await store.requeueStaleRunningStep(id, earlier)).toBe(false);

				expect(await store.loadStep(id)).toMatchObject({ status: 'running', attempt: 1 });
				expect(await loadStaleAfter(id)).toEqual(observed);
			});

			it.each<ExecutionStatus>(['completed', 'failed', 'cancelled'])(
				'changes nothing when the execution is %s',
				async (status) => {
					const store = stalenessStore();
					const { id, observed } = await claimedStep(store, status);

					expect(await store.requeueStaleRunningStep(id, observed)).toBe(false);

					expect(await store.loadStep(id)).toMatchObject({ status: 'running', attempt: 1 });
				},
			);

			it('gives the second claim the next attempt', async () => {
				const store = stalenessStore();
				const { id, observed } = await claimedStep(store);
				await store.requeueStaleRunningStep(id, observed);

				expect(await store.claimStep(id)).toMatchObject({ status: 'running', attempt: 2 });
			});

			it.each<[string, (store: TypeOrmStepStore, id: string, attempt: number) => Promise<boolean>]>(
				[
					[
						'completeStep',
						async (store, id, attempt) => await store.completeStep(id, attempt, [], null),
					],
					[
						'failStep',
						async (store, id, attempt) =>
							await store.failStep(id, attempt, { name: 'Error', message: 'late' }),
					],
					[
						'suspendStep',
						async (store, id, attempt) =>
							await store.suspendStep(id, attempt, { resumeBinding: 'execution' }),
					],
					['cancelStep', async (store, id, attempt) => await store.cancelStep(id, attempt)],
				],
			)('%s of the first worker changes nothing after the second claim', async (_name, write) => {
				const store = stalenessStore();
				const { id, observed, attempt: firstAttempt } = await claimedStep(store);
				await store.requeueStaleRunningStep(id, observed);
				const secondClaim = await store.claimStep(id);
				if (!secondClaim) throw new Error('expected a second claim');
				const afterSecondClaim = await loadStaleAfter(id);

				// The first worker was only slow. It returns now, with its own attempt.
				expect(await write(store, id, firstAttempt)).toBe(false);

				expect(await store.loadStep(id)).toMatchObject({
					status: 'running',
					attempt: 2,
					outputs: null,
					waitDeclaration: null,
				});
				expect(await loadStaleAfter(id)).toEqual(afterSecondClaim);
				// The second worker still holds the step.
				expect(await write(store, id, secondClaim.attempt)).toBe(true);
			});
		});

		describe('a settled step with no message', () => {
			const past = new Date('2020-01-01T00:01:00.000Z');

			it('findStaleSettledSteps returns the announced steps whose time has passed, oldest first', async () => {
				const repo = dataSource.getRepository(WorkflowStepExecution);
				// The rows of the earlier tests share this table, so remove them from the search.
				await repo.update({ staleAfter: Not(IsNull()) }, { staleAfter: null });
				const executionId = await createExecution();
				const seed = async (nodeId: string, status: StepStatus, staleAfter: Date | null) =>
					(await seedStep({ executionId, nodeId, status, staleAfter })).id;
				const newest = await seed('failed', 'failed', new Date('2020-01-01T00:02:30.000Z'));
				const middle = await seed('skipped', 'skipped', new Date('2020-01-01T00:02:00.000Z'));
				const oldest = await seed('completed', 'completed', past);
				// not returned: the time has not passed, the step is acknowledged, or the
				// status has no `step:settled` message
				await seed('later', 'completed', new Date('2020-01-01T00:04:00.000Z'));
				await seed('acknowledged', 'completed', null);
				await seed('cancelled', 'cancelled', past);
				await seed('queued', 'queued', past);
				await seed('running', 'running', past);
				const at = new Date('2020-01-01T00:03:00.000Z');
				const store = stalenessStore();

				expect(await store.findStaleSettledSteps(at, 10)).toEqual([
					{ id: oldest, executionId, staleAfter: past },
					{ id: middle, executionId, staleAfter: new Date('2020-01-01T00:02:00.000Z') },
					{ id: newest, executionId, staleAfter: new Date('2020-01-01T00:02:30.000Z') },
				]);
				expect(await store.findStaleSettledSteps(at, 1)).toEqual([
					{ id: oldest, executionId, staleAfter: past },
				]);
			});

			it('renewSettledStep moves the time forward once for one observed value', async () => {
				const executionId = await createExecution();
				const store = stalenessStore();
				const { id } = await seedStep({
					executionId,
					nodeId: 'a',
					status: 'completed',
					staleAfter: past,
				});

				await expectStaleAfter(
					() => id,
					staleness.queuedMs,
					async () => expect(await store.renewSettledStep(id, past)).toBe(true),
				);

				// a second caller that read the same value changes nothing
				const renewed = await loadStaleAfter(id);
				expect(await store.renewSettledStep(id, past)).toBe(false);
				expect(await loadStaleAfter(id)).toEqual(renewed);
			});

			it('renewSettledStep changes nothing once the step is acknowledged', async () => {
				const executionId = await createExecution();
				const store = stalenessStore();
				const { id } = await seedStep({
					executionId,
					nodeId: 'a',
					status: 'completed',
					staleAfter: past,
				});
				await store.acknowledgeSettledStep(id);

				expect(await store.renewSettledStep(id, past)).toBe(false);
				expect(await loadStaleAfter(id)).toBeNull();
			});

			it.each<StepStatus>(['completed', 'failed', 'skipped'])(
				'acknowledgeSettledStep clears the time of a %s step',
				async (status) => {
					const executionId = await createExecution();
					const store = stalenessStore();
					const { id } = await seedStep({ executionId, nodeId: 'a', status, staleAfter: past });

					await store.acknowledgeSettledStep(id);
					// a second call changes nothing
					await store.acknowledgeSettledStep(id);

					expect(await loadStaleAfter(id)).toBeNull();
				},
			);

			it('renewSettledStep and acknowledgeSettledStep keep the time the step settled', async () => {
				const repo = dataSource.getRepository(WorkflowStepExecution);
				const executionId = await createExecution();
				const store = stalenessStore();
				const { id } = await seedStep({
					executionId,
					nodeId: 'a',
					status: 'completed',
					staleAfter: past,
				});
				const settledAt = new Date('2020-01-01T00:00:30.000Z');
				await repo.update({ id }, { updatedAt: settledAt });

				expect(await store.renewSettledStep(id, past)).toBe(true);
				expect((await repo.findOneOrFail({ where: { id } })).updatedAt).toEqual(settledAt);

				await store.acknowledgeSettledStep(id);
				const row = await repo.findOneOrFail({ where: { id } });
				expect(row.staleAfter).toBeNull();
				expect(row.updatedAt).toEqual(settledAt);
			});

			it.each<StepStatus>(['queued', 'running'])(
				'acknowledgeSettledStep keeps the time of a %s step',
				async (status) => {
					const executionId = await createExecution();
					const { id } = await seedStep({ executionId, nodeId: 'a', status, staleAfter: past });

					await stalenessStore().acknowledgeSettledStep(id);

					expect(await loadStaleAfter(id)).toEqual(past);
				},
			);
		});

		it('renewQueuedStep changes nothing once the step left queued', async () => {
			const executionId = await createExecution();
			const store = stalenessStore();
			const { id } = await createStep(store, executionId, {
				nodeId: 'a',
				iteration: 0,
				status: 'queued',
			});
			const observed = await loadStaleAfter(id);
			if (!observed) throw new Error('expected a stale_after value');
			await store.claimStep(id);
			const afterClaim = await loadStaleAfter(id);

			expect(await store.renewQueuedStep(id, observed)).toBe(false);
			expect(await loadStaleAfter(id)).toEqual(afterClaim);
		});
	});

	it('carries the unique key and the partial indexes in the schema', async () => {
		const indexes: Array<{ indexname: string; indexdef: string }> = await dataSource.query(
			"SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'workflow_step_execution'",
		);
		const byName = Object.fromEntries(indexes.map((row) => [row.indexname, row.indexdef]));

		expect(byName.uniq_workflow_step_execution_execution_id_node_id_iteration).toContain(
			'UNIQUE INDEX',
		);
		expect(byName.uniq_workflow_step_execution_execution_id_node_id_iteration).toContain(
			'(execution_id, node_id, iteration)',
		);
		// graph steps only: spawned steps have their own key
		expect(byName.uniq_workflow_step_execution_execution_id_node_id_iteration).toContain(
			"WHERE ((kind)::text = 'graph'::text)",
		);
		// graph steps only: a failed spawned step does not fail the execution
		expect(byName.idx_workflow_step_execution_failed).toContain(
			"WHERE (((status)::text = 'failed'::text) AND ((kind)::text = 'graph'::text))",
		);
		// the sweep's index: due waits only, so it must not cover settled rows
		expect(byName.idx_workflow_step_execution_wait_till).toContain('(wait_till)');
		expect(byName.idx_workflow_step_execution_wait_till).toContain(
			"WHERE ((status)::text = 'waiting'",
		);
		expect(byName.idx_workflow_step_execution_unsettled).toContain('(execution_id, status)');
		expect(byName.idx_workflow_step_execution_unsettled).toContain('WHERE ((status)::text = ANY');
		expect(byName.idx_workflow_step_execution_stale_after).toContain('(status, stale_after)');
		// only the rows that have a time, so an acknowledged settled row is not in it
		expect(byName.idx_workflow_step_execution_stale_after).toContain(
			'WHERE (stale_after IS NOT NULL)',
		);

		const [column]: Array<{ is_nullable: string; column_default: string }> = await dataSource.query(
			`SELECT is_nullable, column_default FROM information_schema.columns
				 WHERE table_name = 'workflow_step_execution' AND column_name = 'iteration'`,
		);
		expect(column).toEqual({ is_nullable: 'NO', column_default: '0' });
	});

	it('the migration of the stale_after index changes a table that has rows, in both directions', async () => {
		const executionId = await createExecution();
		const past = new Date('2020-01-01T00:00:00.000Z');
		// Rows as an instance has them when it gets the migration.
		await seedStep({ executionId, nodeId: 'queued', status: 'queued', staleAfter: past });
		await seedStep({ executionId, nodeId: 'completed', status: 'completed', staleAfter: null });
		const staleAfterIndex = async (): Promise<string> => {
			const [row]: Array<{ indexdef: string }> = await dataSource.query(
				"SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_workflow_step_execution_stale_after'",
			);
			return row.indexdef;
		};
		const staleAfterComment = async (): Promise<string> => {
			const [row]: Array<{ comment: string }> = await dataSource.query(
				`SELECT col_description('workflow_step_execution'::regclass, attnum) AS comment
				 FROM pg_attribute
				 WHERE attrelid = 'workflow_step_execution'::regclass AND attname = 'stale_after'`,
			);
			return row.comment;
		};
		const migration = new WidenStepStaleAfterIndex1795050000000();
		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.connect();
		try {
			await migration.down(queryRunner);
			expect(await staleAfterIndex()).toContain('WHERE ((status)::text = ANY');
			expect(await staleAfterComment()).toContain('NULL in every other status');
		} finally {
			// The other tests need the schema of the newest migration.
			await migration.up(queryRunner);
			await queryRunner.release();
		}

		expect(await staleAfterIndex()).toContain('(status, stale_after)');
		expect(await staleAfterIndex()).toContain('WHERE (stale_after IS NOT NULL)');
		expect(await staleAfterComment()).toContain('NULL in every other case');
	});

	it('the migration of the attempt column changes a table that has rows, in both directions', async () => {
		const executionId = await createExecution();
		const { id } = await seedStep({ executionId, nodeId: 'a', status: 'running' });
		const attemptColumn = async () => {
			const rows: Array<{ is_nullable: string; column_default: string }> = await dataSource.query(
				`SELECT is_nullable, column_default FROM information_schema.columns
				 WHERE table_name = 'workflow_step_execution' AND column_name = 'attempt'`,
			);
			return rows;
		};
		const migration = new AddStepAttempt1795136400000();
		const queryRunner = dataSource.createQueryRunner();
		await queryRunner.connect();
		try {
			await migration.down(queryRunner);
			expect(await attemptColumn()).toEqual([]);
		} finally {
			// The other tests need the schema of the newest migration.
			await migration.up(queryRunner);
			await queryRunner.release();
		}

		expect(await attemptColumn()).toEqual([{ is_nullable: 'NO', column_default: '1' }]);
		// A row that was there before the migration has the first attempt.
		const [row]: Array<{ attempt: number }> = await dataSource.query(
			'SELECT attempt FROM workflow_step_execution WHERE id = $1',
			[id],
		);
		expect(row.attempt).toBe(1);
	});

	it.each([
		["status = 'queued'"],
		["status = 'running'"],
		["status IN ('completed', 'failed', 'skipped')"],
	])('the stale_after index serves the search for stuck steps with %s', async (statusFilter) => {
		// The filter of each search is `stale_after <= $1`. The planner must prove
		// from it that `stale_after IS NOT NULL`, which is the predicate of the index.
		const session = dataSource.createQueryRunner();
		await session.connect();
		try {
			// The table is small, so the planner reads all of it unless that choice is off.
			await session.query('SET enable_seqscan = off');
			const plan: unknown = await session.query(
				`EXPLAIN (FORMAT JSON)
				 SELECT id FROM workflow_step_execution
				 WHERE ${statusFilter} AND stale_after <= $1
				 ORDER BY stale_after LIMIT 10`,
				[new Date()],
			);

			expect(JSON.stringify(plan)).toContain('idx_workflow_step_execution_stale_after');
		} finally {
			await session.query('RESET enable_seqscan');
			await session.release();
		}
	});

	it('TypeOrmExecutionViewStore.loadExecutionWithStepsView returns every row of the execution, none of another', async () => {
		const executionId = await createExecution();
		const otherExecutionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await store.createGraphSteps(executionId, [
			{ nodeId: 'a', iteration: 0, status: 'completed', outputs: [[{ json: { ok: true } }]] },
			{ nodeId: 'b', iteration: 0, status: 'queued' },
		]);
		await store.createGraphSteps(otherExecutionId, [
			{ nodeId: 'c', iteration: 0, status: 'queued' },
		]);

		const { id, steps } = await viewStore().loadExecutionWithStepsView(executionId);

		expect(id).toBe(executionId);
		expect(steps.map((step) => step.nodeId).sort()).toEqual(['a', 'b']);
	});

	// The aggregate still has to report the execution itself.
	it('TypeOrmExecutionViewStore.loadExecutionWithStepsView returns [] for an execution with no steps', async () => {
		const executionId = await createExecution();

		const view = await viewStore().loadExecutionWithStepsView(executionId);

		expect(view.id).toBe(executionId);
		expect(view.steps).toEqual([]);
	});

	it('TypeOrmExecutionViewStore.loadExecutionWithStepsView reports the steps oldest first', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		// Separate calls, so the rows do not share a created_at and the order is
		// decided by time rather than by the tie-breakers.
		await store.createGraphSteps(executionId, [{ nodeId: 'a', iteration: 0, status: 'queued' }]);
		await store.createGraphSteps(executionId, [{ nodeId: 'b', iteration: 0, status: 'queued' }]);
		await store.createGraphSteps(executionId, [{ nodeId: 'c', iteration: 0, status: 'queued' }]);

		const { steps } = await viewStore().loadExecutionWithStepsView(executionId);

		expect(steps.map((step) => step.nodeId)).toEqual(['a', 'b', 'c']);
	});

	it('TypeOrmExecutionViewStore.loadExecutionWithStepsView carries outputs, error and timestamps', async () => {
		const executionId = await createExecution();
		const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
		await store.createGraphSteps(executionId, [
			{ nodeId: 'a', iteration: 0, status: 'completed', outputs: [[{ json: { ok: true } }]] },
		]);
		const [{ id: failedId }] = await store.createGraphSteps(executionId, [
			{ nodeId: 'b', iteration: 0, status: 'queued' },
		]);
		await store.claimStep(failedId);
		await store.failStep(failedId, 1, { name: 'Error', message: 'boom' });

		const { steps } = await viewStore().loadExecutionWithStepsView(executionId);

		const completed = steps.find((step) => step.nodeId === 'a');
		expect(completed).toMatchObject({
			status: 'completed',
			outputs: [[{ json: { ok: true } }]],
			error: null,
		});
		expect(completed?.createdAt).toEqual(expect.any(String));
		expect(completed?.updatedAt).toEqual(expect.any(String));
		const failed = steps.find((step) => step.nodeId === 'b');
		expect(failed).toMatchObject({
			status: 'failed',
			outputs: null,
			error: { name: 'Error', message: 'boom' },
		});
	});

	it('TypeOrmExecutionViewStore.loadLatestExecutionWithStepsView returns the newest match with its steps', async () => {
		const workflowId = generateId();
		const older = await createExecution({ workflowId, status: 'completed' });
		const newest = await createExecution({ workflowId, status: 'completed' });
		// Two inserts can share a millisecond, so make created_at decide explicitly.
		await dataSource.query(
			"UPDATE workflow_execution SET created_at = created_at - interval '1 minute' WHERE id = $1",
			[older],
		);
		await createExecution({ workflowId, status: 'failed' });
		await createExecution({ workflowId: generateId(), status: 'completed' });
		// Seeded directly: `createGraphSteps` creates nothing for an ended execution.
		await seedStep({ executionId: older, nodeId: 'old', status: 'queued' });
		await seedStep({
			executionId: newest,
			nodeId: 'a',
			status: 'completed',
			outputs: [[{ json: { ok: true } }]],
		});
		await seedStep({ executionId: newest, nodeId: 'b', status: 'queued' });

		const view = await viewStore().loadLatestExecutionWithStepsView({
			workflowIds: [workflowId],
			status: ['completed'],
		});

		expect(view).toMatchObject({ id: newest, workflowId, status: 'completed' });
		expect(view?.steps.map((step) => step.nodeId).sort()).toEqual(['a', 'b']);
	});

	it('TypeOrmExecutionViewStore.loadLatestExecutionWithStepsView still reports an execution with no steps', async () => {
		const workflowId = generateId();
		const executionId = await createExecution({ workflowId });

		const view = await viewStore().loadLatestExecutionWithStepsView({ workflowIds: [workflowId] });

		expect(view?.id).toBe(executionId);
		expect(view?.steps).toEqual([]);
	});

	it('TypeOrmExecutionViewStore.loadLatestExecutionWithStepsView returns undefined when nothing matches', async () => {
		const workflowId = generateId();
		await createExecution({ workflowId, status: 'failed' });

		await expect(
			viewStore().loadLatestExecutionWithStepsView({
				workflowIds: [workflowId],
				status: ['completed'],
			}),
		).resolves.toBeUndefined();
	});

	describe('TypeOrmStepStore.scheduleRetry', () => {
		const error = { name: 'NodeApiError', message: 'service unavailable' };
		const wait = { resumeAt: '2099-01-01T00:00:00.000Z', retry: true } as const;

		async function failedStep(executionId: string) {
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
			const { id } = await seedStep({ executionId, nodeId: 'a', status: 'running' });
			await store.failStep(id, 1, error);
			return { store, id };
		}

		it('moves the failed step to a retry wait, adds 1 to its attempt and clears the failed run', async () => {
			const executionId = await createExecution();
			const { store, id } = await failedStep(executionId);

			expect(await store.scheduleRetry(id, 1, wait)).toBe(true);

			expect(await store.loadStep(id)).toMatchObject({
				status: 'waiting',
				attempt: 2,
				waitDeclaration: wait,
				resumeCause: null,
				outputs: null,
				error: null,
			});
			// The sweep fires the wait from `wait_till`.
			const row = await dataSource.getRepository(WorkflowStepExecution).findOneOrFail({
				where: { id },
			});
			expect(row.waitTill).toEqual(new Date(wait.resumeAt));
		});

		it('gives one failure one more run, not two', async () => {
			const executionId = await createExecution();
			const { store, id } = await failedStep(executionId);

			const results = await Promise.all([
				store.scheduleRetry(id, 1, wait),
				store.scheduleRetry(id, 1, wait),
			]);

			expect(results.filter(Boolean)).toHaveLength(1);
			expect((await store.loadStep(id)).attempt).toBe(2);
		});

		it('writes nothing once the execution has ended', async () => {
			const executionId = await createExecution();
			const { store, id } = await failedStep(executionId);
			await dataSource.getRepository(WorkflowExecution).update(executionId, { status: 'failed' });

			expect(await store.scheduleRetry(id, 1, wait)).toBe(false);
			expect((await store.loadStep(id)).status).toBe('failed');
		});

		it('continues past the failure with the outputs that failStep recorded, and keeps the error', async () => {
			const executionId = await createExecution();
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
			const { id } = await seedStep({ executionId, nodeId: 'a', status: 'running' });
			const outputs = [[{ json: { passed: 'through' } }]];
			await store.failStep(id, 1, error, outputs);

			expect(await store.continueStep(id, 1)).toBe(true);
			expect(await store.continueStep(id, 1)).toBe(false);

			expect(await store.loadStep(id)).toMatchObject({ status: 'completed', outputs, error });
		});

		it('continues as a success when the node returned the outputs and did not throw', async () => {
			const executionId = await createExecution();
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
			const { id } = await seedStep({ executionId, nodeId: 'a', status: 'running' });
			const outputs = [[{ json: { error: 'quota exceeded' } }]];
			await store.failStep(id, 1, { ...error, returnedOutputs: true }, outputs);

			expect(await store.continueStep(id, 1)).toBe(true);

			expect(await store.loadStep(id)).toMatchObject({ status: 'completed', outputs, error: null });
		});

		it('keeps the step failed once the execution has ended', async () => {
			const executionId = await createExecution();
			const { store, id } = await failedStep(executionId);
			await dataSource.getRepository(WorkflowExecution).update(executionId, { status: 'failed' });

			expect(await store.continueStep(id, 1)).toBe(false);
			expect((await store.loadStep(id)).status).toBe('failed');
		});

		it('continues with no outputs when failStep recorded none', async () => {
			const executionId = await createExecution();
			const { store, id } = await failedStep(executionId);

			expect(await store.continueStep(id, 1)).toBe(true);

			expect(await store.loadStep(id)).toMatchObject({ status: 'completed', outputs: [] });
		});

		it('drops the outputs of an earlier run when a later run fails without any', async () => {
			const executionId = await createExecution();
			const store = new TypeOrmStepStore(dataSource.getRepository(WorkflowStepExecution));
			const { id } = await seedStep({ executionId, nodeId: 'a', status: 'running' });
			await store.failStep(id, 1, error, [[{ json: { run: 1 } }]]);
			await store.scheduleRetry(id, 1, { ...wait, resumeAt: '2020-01-01T00:00:00.000Z' });
			await store.resumeDueSteps(new Date(), 10);
			await store.claimStep(id);

			await store.failStep(id, 2, error);

			expect((await store.loadStep(id)).outputs).toBeNull();
		});

		it('lets the wait sweep queue the step at the deadline', async () => {
			const executionId = await createExecution();
			const { store, id } = await failedStep(executionId);
			await store.scheduleRetry(id, 1, { ...wait, resumeAt: '2020-01-01T00:00:00.000Z' });

			const due = await store.resumeDueSteps(new Date(), 10);

			expect(due.map((step) => step.id)).toContain(id);
			expect(await store.loadStep(id)).toMatchObject({
				status: 'queued',
				resumeCause: { kind: 'deadline' },
			});
		});
	});
});
