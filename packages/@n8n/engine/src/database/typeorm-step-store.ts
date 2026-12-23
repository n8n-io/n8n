import {
	In,
	IsNull,
	LessThanOrEqual,
	Not,
	type EntityManager,
	type Repository,
} from '@n8n/typeorm';

import { WorkflowStepExecution, WorkflowStepRound } from './entities';
import { generateId } from './generate-id';
import { KEEP_UPDATED_AT } from './keep-updated-at';
import { UnexpectedError, type JsonValue } from '../common';
import {
	ANNOUNCED_STEP_STATUSES,
	FINISHED_STEP_STATUSES,
	isAnnouncedStatus,
	isLiveExecutionStatus,
	stepKeyId,
	type ActionsDeclaration,
	type ExecutionStatus,
	type ResumeCause,
	type RetryWaitDeclaration,
	type WaitDeclaration,
	type StepError,
	type StepKey,
	type StepKeyId,
	type StepKind,
	type StepSlots,
	type StepOutputSources,
	type StepStatus,
} from '../execution/execution.types';
import {
	DEFAULT_STALENESS_THRESHOLDS,
	nextQueuedStaleAfter,
	type StalenessThresholds,
} from '../execution/staleness';
import {
	StepNotFoundError,
	type DueStep,
	type GraphStepRecord,
	type NewSpawnedSteps,
	type NewStepRecord,
	type RoundProgress,
	type RoundRecord,
	type NumberedRoundRecord,
	type SpawnedStepOutcome,
	type StaleQueuedStep,
	type StaleRunningStep,
	type StaleRoundStep,
	type StaleSettledStep,
	type StepRecord,
	type StepRecordBase,
	type StepStore,
	type StepSummary,
} from '../execution/step-store';

/**
 * Reports which output slots a step filled, without fetching what it put in them.
 */
const FILLED_OUTPUT_SLOTS = `COALESCE(
	(SELECT array_agg(jsonb_typeof(slot.value) <> 'null' ORDER BY slot.ordinality)
	 FROM jsonb_array_elements(step.outputs) WITH ORDINALITY AS slot),
	'{}'
)`;

type StepSummaryRow = {
	id: string;
	nodeId: string;
	iteration: number;
	status: StepStatus;
	filledOutputSlots: boolean[];
};

/** RETURNING rows come back keyed by database column name (snake_case). */
type InsertedStepRow = { id: string; node_id: string; iteration: number };
type ClaimedStepRow = {
	id: string;
	execution_id: string;
	node_id: string;
	iteration: number;
	kind: StepKind;
	declaring_step_id: string | null;
	round: number | null;
	position: number | null;
	wait_declaration: WaitDeclaration | null;
	resume_cause: ResumeCause | null;
	attempt: number;
};
type DueStepRow = { id: string; execution_id: string };

/** A step row as the table holds it; `toStepRecord` narrows it by `kind`. */
type StepRow = StepRecordBase & {
	kind: StepKind;
	declaringStepId: string | null;
	round: number | null;
	position: number | null;
};

/**
 * Maps a row to a `StepRecord`. Only the fields of `StepRecord` are copied, so
 * a caller gets no column it does not need. The check constraint on the table
 * guarantees the kind columns; the test here gives the type system the same.
 */
function toStepRecord(row: StepRow): StepRecord {
	const fields: StepRecordBase = {
		id: row.id,
		executionId: row.executionId,
		nodeId: row.nodeId,
		iteration: row.iteration,
		status: row.status,
		outputs: row.outputs,
		outputSources: row.outputSources,
		waitDeclaration: row.waitDeclaration,
		resumeCause: row.resumeCause,
		attempt: row.attempt,
		error: row.error,
	};
	if (row.kind === 'graph') {
		return { ...fields, kind: 'graph' };
	} else if (row.kind === 'spawned') {
		const { kind, declaringStepId, round, position } = row;
		if (declaringStepId === null || round === null || position === null) {
			throw new UnexpectedError(
				`step ${row.id} is a ${kind} step without a declaring step, round and position`,
			);
		}
		return { ...fields, kind, declaringStepId, round, position };
	} else {
		throw new UnexpectedError(`step ${row.id} has an unknown kind: ${String(row.kind)}`);
	}
}

function toGraphStepRecord(row: StepRow): GraphStepRecord {
	const record = toStepRecord(row);
	if (record.kind !== 'graph') {
		throw new UnexpectedError(`step ${row.id} is a ${record.kind} step, not a graph step`);
	}
	return record;
}

/**
 * `(node_id, iteration) IN ((:n0, :i0), ...)` as a fragment + parameters, since
 * the key filter is a row-value comparison no query-builder helper covers.
 */
function stepKeyFilter(keys: StepKey[]): {
	fragment: string;
	parameters: Record<string, string | number>;
} {
	const tuples: string[] = [];
	const parameters: Record<string, string | number> = {};
	keys.forEach(({ nodeId, iteration }, index) => {
		tuples.push(`(:n${index}, :i${index})`);
		parameters[`n${index}`] = nodeId;
		parameters[`i${index}`] = iteration;
	});
	return { fragment: `(step.node_id, step.iteration) IN (${tuples.join(', ')})`, parameters };
}

/** TypeORM-backed `StepStore` adapter. */
export class TypeOrmStepStore implements StepStore {
	constructor(
		private readonly repo: Repository<WorkflowStepExecution>,
		private readonly staleness: StalenessThresholds = DEFAULT_STALENESS_THRESHOLDS,
	) {}

	/** The `stale_after` value of a step whose message waits on a queue from now. */
	private staleAfterForMessage(): Date {
		return new Date(Date.now() + this.staleness.queuedMs);
	}

	/** The `stale_after` value of a step that enters `status` now. */
	private staleAfterFor(status: StepStatus): Date | null {
		if (status === 'running') return new Date(Date.now() + this.staleness.runningStepMs);
		// A `queued` step waits for its `step:ready` message on the step queue. An
		// announced step waits for its `step:settled` message on the orchestration
		// queue.
		if (status === 'queued' || isAnnouncedStatus(status)) return this.staleAfterForMessage();
		return null;
	}

	async createGraphSteps(
		executionId: string,
		records: NewStepRecord[],
	): Promise<Array<{ id: string } & StepKey>> {
		if (records.length === 0) return [];

		for (const record of records) assertCreatableRecord(record);

		// The execution-row lock orders this insert with the write that ends the
		// execution. Rows land before the end, and its sweep cancels them, or
		// not at all. Otherwise rows inserted after the sweep would stay `queued`
		// forever.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				'SELECT status FROM workflow_execution WHERE id = $1 FOR SHARE',
				[executionId],
			);
			if (!execution || !isLiveExecutionStatus(execution.status)) return [];

			// Ids are assigned here because the entity's insert hook only runs on class
			// instances, and these are plain values. `stale_after` is computed after
			// the lock, so the wait for the lock does not shorten the threshold.
			const rows = records.map((record) => ({
				...record,
				executionId,
				id: generateId(),
				kind: 'graph' as const,
				staleAfter: this.staleAfterFor(record.status),
			}));

			// `orIgnore` is the unique key doing its job: a node another planner already
			// queued is skipped, leaving the rest of the batch to land. RETURNING emits
			// exactly the rows that were inserted, keyed by database column name.
			const result = await manager
				.createQueryBuilder()
				.insert()
				.into(WorkflowStepExecution)
				.values(rows)
				.orIgnore()
				.returning(['id', 'nodeId', 'iteration'])
				.execute();

			return (result.raw as InsertedStepRow[]).map(({ id, node_id: nodeId, iteration }) => ({
				id,
				nodeId,
				iteration,
			}));
		});
	}

	async loadStep(id: string): Promise<StepRecord> {
		// NOTE: `findOne({ where })`, not `findOneBy`: the latter's overload exceeds
		// TypeScript's instantiation depth on the recursive `outputs` column type.
		const row = await this.repo.findOne({ where: { id } });
		if (!row) throw new StepNotFoundError(id);
		return toStepRecord(row);
	}

	async claimStep(id: string): Promise<StepRecord | null> {
		// The one transition that hands the row back, so the claimant doesn't
		// need a second query to learn which node it now runs. `outputs` is not
		// among the returned columns: a step claimed out of `queued` can't have
		// an outcome yet, so it is `null` by the lifecycle.
		//
		// `wait_declaration` and `resume_cause` are returned, because a resumed step
		// is also claimed
		// out of `queued` and carries both. A deadline resume reads its captured
		// outputs straight off the claim, so dispatching one costs no extra read.
		//
		// The execution-row lock orders the claim with the write that ends the
		// execution, so no step starts running once its execution has ended.
		// Claims don't block each other (shared lock).
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				`SELECT status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution || !isLiveExecutionStatus(execution.status)) return null;

			const result = await manager
				.createQueryBuilder()
				.update(WorkflowStepExecution)
				.set({ status: 'running', staleAfter: this.staleAfterFor('running') })
				.where({ id, status: 'queued' })
				.returning([
					'id',
					'executionId',
					'nodeId',
					'iteration',
					'kind',
					'declaringStepId',
					'round',
					'position',
					'waitDeclaration',
					'resumeCause',
					'attempt',
				])
				.execute();

			const [row] = result.raw as ClaimedStepRow[];
			if (!row) return null;

			return toStepRecord({
				id: row.id,
				executionId: row.execution_id,
				nodeId: row.node_id,
				iteration: row.iteration,
				kind: row.kind,
				declaringStepId: row.declaring_step_id,
				round: row.round,
				position: row.position,
				status: 'running',
				outputs: null,
				outputSources: null,
				waitDeclaration: row.wait_declaration,
				resumeCause: row.resume_cause,
				attempt: row.attempt,
			});
		});
	}

	async completeStep(
		id: string,
		attempt: number,
		outputs: StepSlots,
		outputSources: StepOutputSources | null,
	): Promise<boolean> {
		return await this.transition(
			id,
			'running',
			'completed',
			{ outputs, outputSources },
			{ attempt },
		);
	}

	async suspendStep(
		id: string,
		attempt: number,
		waitDeclaration: WaitDeclaration,
	): Promise<boolean> {
		// `wait_till` is derived from the declaration in the same statement that
		// writes it, so the column the sweep reads can never disagree with the
		// declaration it fires.
		//
		// The execution-row lock orders the suspension with the write that ends
		// the execution. A wait that lands first is cancelled by
		// `cancelPendingSteps`, which runs after the end. A wait that comes after
		// the end cancels the step here, because nothing resumes a wait in an
		// ended execution.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				`SELECT status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution) return false;

			if (!isLiveExecutionStatus(execution.status)) {
				await this.transition(id, 'running', 'cancelled', {}, { attempt, manager });
				return false;
			}

			return await this.transition(
				id,
				'running',
				'waiting',
				{
					waitDeclaration,
					waitTill:
						waitDeclaration.resumeAt === undefined ? null : new Date(waitDeclaration.resumeAt),
				},
				{ attempt, manager },
			);
		});
	}

	async recordRound(
		id: string,
		attempt: number,
		{ actions, payload }: ActionsDeclaration,
	): Promise<number | null> {
		// The execution-row lock orders the round with the end of the execution, as
		// in `suspendStep`.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ id: string; status: ExecutionStatus }>>(
				`SELECT id, status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution) return null;

			if (!isLiveExecutionStatus(execution.status)) {
				await this.transition(id, 'running', 'cancelled', {}, { attempt, manager });
				return null;
			}

			const round = await manager.count(WorkflowStepRound, { where: { stepId: id } });
			const suspended = await this.transition(
				id,
				'running',
				'waiting',
				{ waitDeclaration: { round }, waitTill: null, staleAfter: this.staleAfterForMessage() },
				{ attempt, manager },
			);
			if (!suspended) return null;
			await manager.insert(WorkflowStepRound, {
				stepId: id,
				round,
				executionId: execution.id,
				actions,
				payload,
			});
			return round;
		});
	}

	async hasRounds(id: string): Promise<boolean> {
		return await this.repo.manager.exists(WorkflowStepRound, { where: { stepId: id } });
	}

	async findStaleRoundSteps(at: Date, limit: number): Promise<StaleRoundStep[]> {
		// Served by the partial index on `status` and `stale_after`.
		const rows = await this.repo.find({
			select: { id: true, executionId: true, staleAfter: true },
			where: { status: 'waiting', staleAfter: LessThanOrEqual(at) },
			order: { staleAfter: 'ASC' },
			take: limit,
		});
		return rows.flatMap(({ id, executionId, staleAfter }) =>
			staleAfter ? [{ id, executionId, staleAfter }] : [],
		);
	}

	async renewRoundStep(id: string, staleAfter: Date): Promise<boolean> {
		const result = await this.repo.update(
			{ id, status: 'waiting', staleAfter },
			{ staleAfter: this.staleAfterForMessage(), ...KEEP_UPDATED_AT },
		);
		return result.affected === 1;
	}

	async acknowledgeStartedRound(id: string, round: number): Promise<void> {
		await this.repo
			.createQueryBuilder()
			.update(WorkflowStepExecution)
			.set({ staleAfter: null, ...KEEP_UPDATED_AT })
			.where({ id, status: 'waiting', staleAfter: Not(IsNull()) })
			.andWhere('wait_declaration @> :wait::jsonb', { wait: JSON.stringify({ round }) })
			.execute();
	}

	async loadRound(stepId: string, round: number): Promise<RoundRecord | null> {
		// NOTE: no `select`: its type exceeds TypeScript's instantiation depth on the
		// recursive JSON column types, as in `loadStep`.
		const row = await this.repo.manager.findOne(WorkflowStepRound, { where: { stepId, round } });
		return row ? { actions: row.actions, payload: row.payload } : null;
	}

	async loadAction(stepId: string, round: number, position: number): Promise<JsonValue | null> {
		// `->` on a jsonb array reads one element, so a spawned step does not load
		// the actions of the other spawned steps or the payload. A negative index
		// counts from the end in Postgres, so it is refused first.
		if (position < 0) return null;
		const [row] = await this.repo.manager.query<Array<{ action: JsonValue | null }>>(
			`SELECT actions -> $3::int AS action FROM workflow_step_round
			 WHERE step_id = $1 AND round = $2`,
			[stepId, round, position],
		);
		return row?.action ?? null;
	}

	async createSpawnedSteps({
		executionId,
		declaringStepId,
		iteration,
		round,
		steps,
	}: NewSpawnedSteps): Promise<Array<{ id: string; position: number }>> {
		if (steps.length === 0) return [];

		for (const step of steps) assertCreatableRecord({ ...step, iteration });

		// The execution-row lock orders the insert with the write that ends the
		// execution, as in `createGraphSteps`. Rows that land first are cancelled by
		// `cancelPendingSteps`, which runs after the end.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				'SELECT status FROM workflow_execution WHERE id = $1 FOR SHARE',
				[executionId],
			);
			if (!execution || !isLiveExecutionStatus(execution.status)) return [];

			const rows = steps.map((step, position) => ({
				...step,
				id: generateId(),
				executionId,
				iteration,
				kind: 'spawned' as const,
				declaringStepId,
				round,
				position,
				staleAfter: this.staleAfterFor(step.status),
			}));

			// `orIgnore` skips a step that an earlier call already created.
			const result = await manager
				.createQueryBuilder()
				.insert()
				.into(WorkflowStepExecution)
				.values(rows)
				.orIgnore()
				.returning(['id', 'position'])
				.execute();

			return (result.raw as Array<{ id: string; position: number }>)
				.map(({ id, position }) => ({ id, position }))
				.sort((a, b) => a.position - b.position);
		});
	}

	async loadRoundProgress(stepId: string, round: number): Promise<RoundProgress | null> {
		const [row] = await this.repo.manager.query<RoundProgress[]>(
			`SELECT jsonb_array_length(r.actions) AS "actionCount",
				(count(s.id) FILTER (WHERE s.status IN ('completed', 'failed')))::int AS "settledCount"
			 FROM workflow_step_round r
			 LEFT JOIN workflow_step_execution s
				ON s.kind = 'spawned' AND s.declaring_step_id = r.step_id AND s.round = r.round
			 WHERE r.step_id = $1 AND r.round = $2
			 GROUP BY r.step_id, r.round`,
			[stepId, round],
		);
		return row ?? null;
	}

	async loadRounds(stepId: string): Promise<NumberedRoundRecord[]> {
		return await this.repo.manager.query<NumberedRoundRecord[]>(
			`SELECT round, actions, payload
			 FROM workflow_step_round WHERE step_id = $1 ORDER BY round`,
			[stepId],
		);
	}

	async loadSpawnedStepOutcomes(declaringStepId: string): Promise<SpawnedStepOutcome[]> {
		return await this.repo.manager.query<SpawnedStepOutcome[]>(
			`SELECT round, position, status, outputs, error FROM workflow_step_execution
			 WHERE declaring_step_id = $1 ORDER BY round, position`,
			[declaringStepId],
		);
	}

	async resumeAfterRound(id: string, round: number): Promise<boolean> {
		// The execution-row lock orders the wake with the write that ends the
		// execution. A wake that lands first is cancelled by `cancelPendingSteps`,
		// which runs after the end. A wake that comes after the end changes
		// nothing: a late result of a spawned step must not touch its declaring
		// step, and `cancelPendingSteps` cancels the step that still waits.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				`SELECT status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution || !isLiveExecutionStatus(execution.status)) return false;

			const result = await manager
				.createQueryBuilder()
				.update(WorkflowStepExecution)
				.set({
					status: 'queued',
					resumeCause: { kind: 'round', round },
					staleAfter: this.staleAfterFor('queued'),
				})
				.where({ id, status: 'waiting' })
				.andWhere('wait_declaration @> :wait::jsonb', { wait: JSON.stringify({ round }) })
				.execute();
			return result.affected === 1;
		});
	}

	async resumeStep(id: string, resumeCause: ResumeCause): Promise<boolean> {
		// `wait_till` stays as it was, so the status is the only thing that keeps
		// the sweep from firing this row again.
		return await this.transition(id, 'waiting', 'queued', { resumeCause });
	}

	async resumeDueSteps(due: Date, limit: number): Promise<DueStep[]> {
		// `SKIP LOCKED` so two sweepers split a backlog instead of one waiting out
		// the other's batch. The subquery carries the `wait_till` test, so the row
		// that is updated is the row that was found due.
		//
		// Through the query builder, not `manager.query`: a raw UPDATE resolves to
		// `[rows, rowCount]`, whereas `.execute()` puts the RETURNING rows in
		// `result.raw` — as `claimStep` and `createGraphSteps` also rely on.
		const result = await this.repo
			.createQueryBuilder()
			.update(WorkflowStepExecution)
			.set({
				status: 'queued',
				resumeCause: { kind: 'deadline' },
				staleAfter: this.staleAfterFor('queued'),
			})
			.where(
				`id IN (
					SELECT id FROM workflow_step_execution
					WHERE status = 'waiting' AND wait_till <= :due
					ORDER BY wait_till
					LIMIT :limit
					FOR UPDATE SKIP LOCKED
				)`,
				{ due, limit },
			)
			.returning(['id', 'executionId'])
			.execute();

		return (result.raw as DueStepRow[]).map(({ id, execution_id: executionId }) => ({
			id,
			executionId,
		}));
	}

	async nextWaitDeadline(): Promise<Date | null> {
		// Served by the partial index on `wait_till`, so this stays a cheap read
		// even with a large backlog.
		const [row] = await this.repo
			.createQueryBuilder('step')
			.select('MIN(step.wait_till)', 'next')
			.where("step.status = 'waiting'")
			.andWhere('step.wait_till IS NOT NULL')
			.getRawMany<{ next: Date | null }>();

		return row?.next ?? null;
	}

	async findStaleQueuedSteps(at: Date, limit: number): Promise<StaleQueuedStep[]> {
		// Served by the partial index on `status` and `stale_after`.
		const rows = await this.repo
			.createQueryBuilder('step')
			.select(['step.id', 'step.executionId', 'step.staleAfter'])
			.where("step.status = 'queued'")
			.andWhere('step.staleAfter <= :at', { at })
			.orderBy('step.staleAfter', 'ASC')
			.limit(limit)
			.getMany();
		return rows.flatMap(({ id, executionId, staleAfter }) =>
			staleAfter ? [{ id, executionId, staleAfter }] : [],
		);
	}

	async renewQueuedStep(id: string, staleAfter: Date): Promise<boolean> {
		const result = await this.repo.update(
			{ id, status: 'queued', staleAfter },
			{ staleAfter: nextQueuedStaleAfter(staleAfter, Date.now(), this.staleness.queuedMs) },
		);
		return result.affected === 1;
	}

	async findStaleRunningSteps(at: Date, limit: number): Promise<StaleRunningStep[]> {
		// Served by the partial index on `status` and `stale_after`.
		const rows = await this.repo.find({
			select: { id: true, staleAfter: true },
			where: { status: 'running', staleAfter: LessThanOrEqual(at) },
			order: { staleAfter: 'ASC' },
			take: limit,
		});
		return rows.flatMap(({ id, staleAfter }) => (staleAfter ? [{ id, staleAfter }] : []));
	}

	async failStaleRunningStep(id: string, staleAfter: Date, error: StepError): Promise<boolean> {
		return await this.failStepFrom('running', id, error, { staleAfter });
	}

	async requeueStaleRunningStep(id: string, staleAfter: Date): Promise<boolean> {
		// The execution-row lock orders the requeue with the write that ends the
		// execution, as in `suspendStep`. A requeue that is first is cancelled by
		// `cancelPendingSteps`, which runs after the end. A requeue after the end
		// would leave a `queued` step that nothing cancels, so it is refused.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				`SELECT status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution || !isLiveExecutionStatus(execution.status)) return false;

			const result = await manager
				.createQueryBuilder()
				.update(WorkflowStepExecution)
				.set({
					status: 'queued',
					attempt: () => 'attempt + 1',
					staleAfter: this.staleAfterFor('queued'),
				})
				.where({ id, status: 'running', staleAfter })
				.execute();
			return result.affected === 1;
		});
	}

	async findStaleSettledSteps(at: Date, limit: number): Promise<StaleSettledStep[]> {
		// Served by the partial index on `status` and `stale_after`. A settled step
		// is in that index only until `acknowledgeSettledStep` clears its time.
		const rows = await this.repo.find({
			select: { id: true, executionId: true, staleAfter: true },
			where: { status: In([...ANNOUNCED_STEP_STATUSES]), staleAfter: LessThanOrEqual(at) },
			order: { staleAfter: 'ASC' },
			take: limit,
		});
		return rows.flatMap(({ id, executionId, staleAfter }) =>
			staleAfter ? [{ id, executionId, staleAfter }] : [],
		);
	}

	async renewSettledStep(id: string, staleAfter: Date): Promise<boolean> {
		const result = await this.repo.update(
			{ id, status: In([...ANNOUNCED_STEP_STATUSES]), staleAfter },
			{ staleAfter: this.staleAfterForMessage(), ...KEEP_UPDATED_AT },
		);
		return result.affected === 1;
	}

	async acknowledgeSettledStep(id: string): Promise<void> {
		// The test on `stale_after` makes a second call write no row version.
		await this.repo.update(
			{ id, status: In([...ANNOUNCED_STEP_STATUSES]), staleAfter: Not(IsNull()) },
			{ staleAfter: null, ...KEEP_UPDATED_AT },
		);
	}

	async cancelPendingSteps(executionId: string): Promise<void> {
		await this.repo.update(
			{ executionId, status: In(['queued', 'waiting'] satisfies StepStatus[]) },
			{ status: 'cancelled', staleAfter: null },
		);
	}

	async cancelStep(id: string, attempt: number): Promise<boolean> {
		return await this.transition(id, 'running', 'cancelled', {}, { attempt });
	}

	async failStep(
		id: string,
		attempt: number,
		error: StepError,
		continueOutputs?: StepSlots,
	): Promise<boolean> {
		// Written also when absent, so no outputs of an earlier run stay on the row.
		return await this.failStepFrom('running', id, error, { attempt }, continueOutputs ?? null);
	}

	async failWaitingStep(id: string, error: StepError): Promise<boolean> {
		// The execution-row lock orders the failure with the write that ends the
		// execution, as in `suspendStep`. An ended execution cancels its waiting
		// steps, so the step is cancelled, not failed.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				`SELECT status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution) return false;

			if (!isLiveExecutionStatus(execution.status)) {
				await this.transition(id, 'waiting', 'cancelled', {}, { manager });
				return false;
			}

			return await this.transition(id, 'waiting', 'failed', { error }, { manager });
		});
	}

	async scheduleRetry(id: string, attempt: number, wait: RetryWaitDeclaration): Promise<boolean> {
		// The execution-row lock orders this write with the write that ends the
		// execution, as in `suspendStep`. A wait that lands first is cancelled by
		// `cancelPendingSteps`, which runs after the end.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				`SELECT status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution || !isLiveExecutionStatus(execution.status)) return false;

			const result = await manager
				.createQueryBuilder()
				.update(WorkflowStepExecution)
				.set({
					status: 'waiting',
					attempt: () => 'attempt + 1',
					waitDeclaration: wait,
					waitTill: new Date(wait.resumeAt),
					// No `resume_cause` from a run before, so the deadline that fires
					// this wait is the only one on the row.
					resumeCause: null,
					// The run before is over. As in v1, a step that waits for its
					// next run shows neither its outputs nor its error.
					outputs: null,
					error: null,
					staleAfter: this.staleAfterFor('waiting'),
				})
				.where({ id, status: 'failed', attempt })
				.execute();
			return result.affected === 1;
		});
	}

	/** `observed` adds a test on the values that the caller read or holds. */
	async continueStep(id: string, attempt: number): Promise<boolean> {
		// The execution-row lock orders this write with the write that ends the
		// execution, as in `scheduleRetry`. A failed step of an ended execution stays failed.
		return await this.repo.manager.transaction(async (manager) => {
			const [execution] = await manager.query<Array<{ status: ExecutionStatus }>>(
				`SELECT status FROM workflow_execution
				 WHERE id = (SELECT execution_id FROM workflow_step_execution WHERE id = $1)
				 FOR SHARE`,
				[id],
			);
			if (!execution || !isLiveExecutionStatus(execution.status)) return false;

			const result = await manager
				.createQueryBuilder()
				.update(WorkflowStepExecution)
				.set({
					status: 'completed',
					// A step without continue outputs has no live output, so its branch ends.
					outputs: () => "COALESCE(outputs, '[]'::jsonb)",
					// The node did not throw, so the step completes as a success, as v1 shows it.
					error: () => "CASE WHEN error->>'returnedOutputs' IS NULL THEN error END",
					staleAfter: this.staleAfterFor('completed'),
				})
				.where({ id, status: 'failed', attempt })
				.execute();
			return result.affected === 1;
		});
	}

	/** `observed` adds a test on the values that the caller read or holds. */
	private async failStepFrom(
		from: StepStatus,
		id: string,
		error: StepError,
		observed: { staleAfter?: Date; attempt?: number } = {},
		continueOutputs?: StepSlots | null,
	): Promise<boolean> {
		// A failed step does not end its execution by itself. The orchestrator
		// decides that when it handles the step's settled event.
		const result = await this.repo.update(
			{ id, status: from, ...observed },
			{
				error,
				status: 'failed',
				staleAfter: this.staleAfterFor('failed'),
				...(continueOutputs === undefined ? {} : { outputs: continueOutputs }),
			},
		);
		return result.affected === 1;
	}

	/**
	 * Compare-and-set on `status`, writing any result columns in the same
	 * statement so a step's status and its outcome can't be observed apart.
	 * The same statement writes `stale_after` for the new status, unless `fields`
	 * sets it. `attempt` adds a test on the attempt that the caller holds.
	 */
	private async transition(
		id: string,
		from: StepStatus,
		to: StepStatus,
		fields: {
			outputs?: StepSlots;
			outputSources?: StepOutputSources | null;
			error?: StepError;
			waitDeclaration?: WaitDeclaration;
			waitTill?: Date | null;
			resumeCause?: ResumeCause;
			staleAfter?: Date | null;
		} = {},
		{ attempt, manager = this.repo.manager }: { attempt?: number; manager?: EntityManager } = {},
	): Promise<boolean> {
		const result = await manager.update(
			WorkflowStepExecution,
			{ id, status: from, ...(attempt === undefined ? {} : { attempt }) },
			{ staleAfter: this.staleAfterFor(to), ...fields, status: to },
		);
		return result.affected === 1;
	}

	async loadGraphStepsByKeys(
		executionId: string,
		keys: StepKey[],
	): Promise<Record<StepKeyId, GraphStepRecord>> {
		if (keys.length === 0) return {};

		const { fragment, parameters } = stepKeyFilter(keys);
		const rows = await this.repo
			.createQueryBuilder('step')
			.where('step.execution_id = :executionId', { executionId })
			.andWhere("step.kind = 'graph'")
			.andWhere(fragment, parameters)
			.getMany();
		return Object.fromEntries(rows.map((row) => [stepKeyId(row), toGraphStepRecord(row)]));
	}

	async loadGraphStepSummariesByKeys(
		executionId: string,
		keys: StepKey[],
	): Promise<Record<StepKeyId, StepSummary>> {
		if (keys.length === 0) return {};

		const { fragment, parameters } = stepKeyFilter(keys);
		const rows: StepSummaryRow[] = await this.repo
			.createQueryBuilder('step')
			.select('step.id', 'id')
			.addSelect('step.node_id', 'nodeId')
			.addSelect('step.iteration', 'iteration')
			.addSelect('step.status', 'status')
			.addSelect(FILLED_OUTPUT_SLOTS, 'filledOutputSlots')
			.where('step.execution_id = :executionId', { executionId })
			.andWhere("step.kind = 'graph'")
			.andWhere(fragment, parameters)
			.getRawMany();

		return Object.fromEntries(rows.map((row) => [stepKeyId(row), row]));
	}

	async loadLatestGraphStepSummaries(
		executionId: string,
		nodeIds: string[],
	): Promise<Record<string, StepSummary>> {
		if (nodeIds.length === 0) return {};

		const rows: StepSummaryRow[] = await this.repo
			.createQueryBuilder('step')
			.distinctOn(['step.node_id'])
			.select('step.id', 'id')
			.addSelect('step.node_id', 'nodeId')
			.addSelect('step.iteration', 'iteration')
			.addSelect('step.status', 'status')
			.addSelect(FILLED_OUTPUT_SLOTS, 'filledOutputSlots')
			.where('step.execution_id = :executionId', { executionId })
			.andWhere("step.kind = 'graph'")
			.andWhere('step.node_id IN (:...nodeIds)', { nodeIds })
			.orderBy('step.node_id')
			.addOrderBy('step.iteration', 'DESC')
			.getRawMany();

		return Object.fromEntries(rows.map((row) => [row.nodeId, row]));
	}

	async loadAllGraphSteps(executionId: string): Promise<GraphStepRecord[]> {
		const rows = await this.repo.find({
			where: { executionId, kind: 'graph' },
			order: { nodeId: 'ASC', iteration: 'ASC' },
		});
		return rows.map((row) => toGraphStepRecord(row));
	}

	async loadGraphStepsByNodeIds(
		executionId: string,
		nodeIds: string[],
	): Promise<GraphStepRecord[]> {
		if (nodeIds.length === 0) return [];
		const rows = await this.repo.find({
			where: { executionId, kind: 'graph', nodeId: In(nodeIds) },
			order: { nodeId: 'ASC', iteration: 'ASC' },
		});
		return rows.map((row) => toGraphStepRecord(row));
	}

	async loadWaitingSteps(executionId: string): Promise<StepRecord[]> {
		const rows = await this.repo.find({ where: { executionId, status: 'waiting' } });
		return rows.map((row) => toStepRecord(row));
	}

	async countFinishedGraphSteps(executionId: string): Promise<number> {
		return await this.repo.count({
			where: { executionId, kind: 'graph', status: In([...FINISHED_STEP_STATUSES]) },
		});
	}

	async loadFailedGraphSteps(executionId: string): Promise<GraphStepRecord[]> {
		// `updated_at` stops changing when a step settles (later writes keep it, see
		// `KEEP_UPDATED_AT`). Keep this order in sync with `toV1RunExecutionData` in
		// @n8n/node-engine-compatibility: steps by creation, then a stable sort by
		// `updatedAt`, so a tie keeps the creation order.
		const rows = await this.repo.find({
			where: { executionId, kind: 'graph', status: 'failed' },
			order: { updatedAt: 'ASC', createdAt: 'ASC', nodeId: 'ASC', iteration: 'ASC' },
		});
		return rows.map((row) => toGraphStepRecord(row));
	}
}

const CREATION_STATUSES: readonly StepStatus[] = ['queued', 'completed', 'skipped'];

/**
 * Re-checks `NewStepRecord`'s union at runtime for callers outside the type
 * system. The widened parameter keeps the checks from narrowing to `never`.
 */
function assertCreatableRecord(record: {
	nodeId: string;
	iteration: number;
	status: StepStatus;
	outputs?: StepSlots;
}): void {
	if (!Number.isInteger(record.iteration) || record.iteration < 0) {
		throw new UnexpectedError(
			`step for node ${record.nodeId} is created with iteration ${record.iteration}; iterations are non-negative integers`,
		);
	}
	if (!CREATION_STATUSES.includes(record.status)) {
		throw new UnexpectedError(
			`step for node ${record.nodeId} is created ${record.status}, a status only reachable through its transition method`,
		);
	}
	if (record.outputs !== undefined && record.status !== 'completed') {
		throw new UnexpectedError(
			`step for node ${record.nodeId} is created ${record.status} with outputs, which only a step created completed may carry`,
		);
	}
	if (record.status === 'completed' && !Array.isArray(record.outputs)) {
		throw new UnexpectedError(
			`step for node ${record.nodeId} is created completed without a slot list, which persists as NULL and reads as every slot dead (pass [] for a step that fired nothing)`,
		);
	}
}
