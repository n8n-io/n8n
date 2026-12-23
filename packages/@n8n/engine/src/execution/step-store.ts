import type { JsonValue } from '../common';
import type {
	ActionsDeclaration,
	StepError,
	StepKey,
	StepKeyId,
	ResumeCause,
	RetryWaitDeclaration,
	StepSlots,
	StepStatus,
	WaitDeclaration,
	StepOutputSources,
} from './execution.types';

/**
 * A new step to persist. `id` and timestamps are assigned by the store.
 *
 * Creation statuses only: a row becomes `running`, `waiting`, `failed`, or
 * `cancelled` solely through `claimStep`, `suspendStep`, `recordRound`,
 * `failStep`, `scheduleRetry`, `cancelStep`, or `cancelPendingSteps`, so it cannot bypass the
 * checks and locking those transitions enforce.
 *
 * A step created `completed` (the trigger) must carry its slot list, even
 * `[]`: a missing one persists as SQL NULL, which liveness reads as every
 * output slot dead.
 */
export type NewStepRecord = { nodeId: string; iteration: number } & (
	| { status: Extract<StepStatus, 'queued' | 'skipped'>; outputs?: never }
	| { status: Extract<StepStatus, 'completed'>; outputs: StepSlots }
);

/**
 * A spawned step to persist: `queued` to run its target node, or `completed`
 * with the seeded outputs of that node, as `NewStepRecord`.
 */
export type NewSpawnedStep = { nodeId: string } & (
	| { status: Extract<StepStatus, 'queued'>; outputs?: never }
	| { status: Extract<StepStatus, 'completed'>; outputs: StepSlots }
);

/**
 * The spawned steps of one round to persist, one for each action, at the
 * iteration of the declaring step. Each step runs the target node of its
 * action, or is `completed` with the seeded outputs of that node.
 */
export interface NewSpawnedSteps {
	executionId: string;
	declaringStepId: string;
	/** The iteration of the declaring step. */
	iteration: number;
	round: number;
	/** One step for each action, in declared order. The index is the position. */
	steps: NewSpawnedStep[];
}

/**
 * A round as the round table holds it. The actions are not checked against
 * `ActionDeclaration`: each reader checks the fields it reads.
 */
export interface RoundRecord {
	actions: JsonValue[];
	payload: Exclude<JsonValue, null>;
}

export interface RoundProgress {
	actionCount: number;
	/** Spawned steps of the round that completed or failed. */
	settledCount: number;
}

export interface NumberedRoundRecord extends RoundRecord {
	/** The first round of a step is 0. */
	round: number;
}

export interface SpawnedStepOutcome {
	round: number;
	position: number;
	/** Only `completed` and `failed` give an outcome. */
	status: StepStatus;
	outputs: StepSlots | null;
	error: StepError | null;
}

/** What running and settling a step needs of its row. */
export type StepRecord = GraphStepRecord | SpawnedStepRecord;

/** A step that runs a node of the workflow graph. */
export interface GraphStepRecord extends StepRecordBase {
	kind: 'graph';
}

/** A step that another step declared as one of its actions. */
export interface SpawnedStepRecord extends StepRecordBase {
	kind: 'spawned';
	/** The step that declared the action. */
	declaringStepId: string;
	/** The round of the declaring step in which the step was declared. */
	round: number;
	/** Where the step is among the actions of its round. */
	position: number;
}

/** The fields that every kind of step has. */
export interface StepRecordBase {
	id: string;
	executionId: string;
	nodeId: string;
	iteration: number;
	status: StepStatus;
	/** Outputs of a completed step, indexed by output slot; `null` until it completes. */
	outputs: StepSlots | null;
	/** Where the outputs' items came from. Only a loop node that ran states it. Otherwise `null`. */
	outputSources: StepOutputSources | null;
	/** The wait this step declared; `null` unless it has suspended. */
	waitDeclaration: WaitDeclaration | null;
	/** What resumed this step's current dispatch; `null` on a first run. */
	resumeCause: ResumeCause | null;
	/**
	 * How many times the engine queued the step to run it from the start. It is 1
	 * until `requeueStaleRunningStep` adds 1. The worker that claimed the step
	 * passes it to each outcome write.
	 */
	attempt: number;
	/** Why the step failed; absent unless it did. */
	error?: StepError | null;
}

/**
 * Planning view of a step row: everything a settlement decision needs, and no
 * payloads — outputs can dominate row size, and planning only ever asks
 * whether a slot holds data, not what.
 */
export interface StepSummary {
	id: string;
	nodeId: string;
	iteration: number;
	status: StepStatus;
	/** Per output slot: whether the completed step put data there. Empty unless completed. */
	filledOutputSlots: boolean[];
}

/** Thrown by `loadStep` when no step exists for the given id. */
export class StepNotFoundError extends Error {
	constructor(readonly stepId: string) {
		super(`Step not found: ${stepId}`);
		this.name = 'StepNotFoundError';
	}
}

/** A wait the sweep resumed: what `step:ready` needs, and nothing more. */
export interface DueStep {
	id: string;
	executionId: string;
}

/** A step that is still `queued` after its `stale_after` time. */
export interface StaleQueuedStep {
	id: string;
	executionId: string;
	staleAfter: Date;
}

/** A step that is still `running` after its `stale_after` time. */
export interface StaleRunningStep {
	id: string;
	staleAfter: Date;
}

/**
 * A settled step that still has its `stale_after` time after that time: the
 * orchestration worker did not handle its `step:settled` message.
 */
export interface StaleSettledStep {
	id: string;
	executionId: string;
	staleAfter: Date;
}

/** A step that waits on a round whose spawned steps the orchestrator has not created yet. */
export interface StaleRoundStep {
	id: string;
	executionId: string;
	staleAfter: Date;
}

/**
 * Persistence interface for step records.
 *
 * Every transition into `queued` or `running` also records when the engine
 * treats the step as stuck in that status (see `StalenessThresholds`).
 *
 * Every transition into `completed`, `failed` or `skipped` records when the
 * engine treats the `step:settled` message of the step as lost. That time
 * stays on the row until `acknowledgeSettledStep` clears it.
 *
 * `recordRound` records when the engine treats the `round:recorded` message as
 * lost. That time stays on the row until `acknowledgeStartedRound` clears it.
 *
 * Every other transition clears the time.
 *
 * Each outcome write of a step worker takes the `attempt` that `claimStep`
 * returned, and changes the row only while the row has that attempt. A worker
 * of an earlier attempt, which the engine treated as stopped, writes nothing.
 *
 * A method with `Graph` in its name reads or writes graph steps only. Spawned
 * steps do not follow from the graph, so the completion count, fail-fast and
 * planning must not see them. The filter on the kind lives in these methods,
 * so no caller writes it. The lifecycle methods take a step of any kind.
 */
export interface StepStore {
	/**
	 * Persist new graph steps for one execution, batched so planning a fan-out
	 * costs a single round trip. Returns the rows actually created.
	 *
	 * If a step for a given `(executionId, nodeId, iteration)` already exists, it
	 * is skipped and not returned. This allows multiple planners to race to enqueue
	 * the same step without erroring or duplicating work. A further iteration of
	 * the same node is a new row, not a duplicate. We return the actually created rows
	 * so the caller knows which step creations it needs to publish.
	 *
	 * Creates nothing once the execution has ended (serialized with the write
	 * that ends it), so a planning insert cannot land after the end's
	 * cancellation sweep and strand rows `queued` forever.
	 */
	createGraphSteps(
		executionId: string,
		records: NewStepRecord[],
	): Promise<Array<{ id: string } & StepKey>>;

	/** Load a single step by id. Throws `StepNotFoundError` if absent. */
	loadStep(id: string): Promise<StepRecord>;

	/**
	 * Claim a queued step for execution (`queued -> running`). A compare-and-set,
	 * so it returns the claimed step for at most one caller — `null` means the
	 * claim was lost and duplicate/redelivered events are handled idempotently.
	 *
	 * The claim also refuses once the execution has ended (serialized with the
	 * write that ends it), so fail-fast holds even for a `step:ready` published
	 * before the end. The claimed step can be of any kind.
	 *
	 * Transitions are exposed one named method at a time rather than as a generic
	 * `(from, to)` pair, so the interface can't express a transition the
	 * lifecycle doesn't allow.
	 */
	claimStep(id: string): Promise<StepRecord | null>;

	/**
	 * Record a successful run: persist `outputs` and mark the step completed.
	 * A compare-and-set on `running` and on `attempt`, so it returns `false` if
	 * the caller no longer holds the claim. The outcome and the status are
	 * written together, so they can't be observed apart. `outputSources` is what
	 * the step states about where its items came from; `null` when it states
	 * nothing.
	 */
	completeStep(
		id: string,
		attempt: number,
		outputs: StepSlots,
		outputSources: StepOutputSources | null,
	): Promise<boolean>;

	/**
	 * Record a wait: persist `wait_declaration` and move the step to `waiting`. A
	 * compare-and-set on `running` and on `attempt`, as `completeStep`. But
	 * `waiting` is no outcome, so nothing plans behind the step and nothing
	 * counts it settled. If the execution has ended, the step is cancelled
	 * instead and the call returns `false`: nothing resumes a wait in an ended
	 * execution.
	 */
	suspendStep(id: string, attempt: number, waitDeclaration: WaitDeclaration): Promise<boolean>;

	/**
	 * Record a round: store the actions and the payload as the step's next round,
	 * and move the step to `waiting` on that round. One transaction, with the
	 * same compare-and-set as `suspendStep`. A step that is no longer `running`
	 * with `attempt` gets no round, so a repeated write adds no row. In an ended
	 * execution, no round is written and the step is cancelled as in
	 * `suspendStep`.
	 *
	 * Returns the number of the round it wrote, or `null` when it wrote no round.
	 */
	recordRound(id: string, attempt: number, round: ActionsDeclaration): Promise<number | null>;

	hasRounds(id: string): Promise<boolean>;

	/**
	 * The steps that are `waiting` and whose `stale_after` time is `at` or
	 * earlier, oldest first, at most `limit`. Only `recordRound` gives a waiting
	 * step that time. A plain read: it locks no row.
	 */
	findStaleRoundSteps(at: Date, limit: number): Promise<StaleRoundStep[]>;

	/**
	 * Gives a waiting step a new `stale_after` time. A compare-and-set on the
	 * `staleAfter` value that the caller read, as `renewQueuedStep`.
	 */
	renewRoundStep(id: string, staleAfter: Date): Promise<boolean>;

	/**
	 * Clears the `stale_after` time of a step that waits on `round`. The
	 * orchestration worker calls this after it created the spawned steps of the
	 * round. A step that waits on another round is not changed.
	 */
	acknowledgeStartedRound(id: string, round: number): Promise<void>;

	/** Load a round of a step, or `null` when the step has no such round. */
	loadRound(stepId: string, round: number): Promise<RoundRecord | null>;

	/**
	 * Load one action of a round of a step, or `null` when the step has no such
	 * round or the round has no action at `position`. It reads only that action,
	 * not the other actions or the payload. The action is not checked against
	 * `ActionDeclaration`, as in `RoundRecord`.
	 */
	loadAction(stepId: string, round: number, position: number): Promise<JsonValue | null>;

	/**
	 * Persist the spawned steps of a round, one for each action. Returns the
	 * rows actually created, in the order of their positions.
	 *
	 * A step that already exists for a `(declaringStepId, round, position)` is
	 * skipped and not returned, so a repeated call creates nothing and the caller
	 * announces each step once.
	 *
	 * Creates nothing in an ended execution, or once any graph step in the
	 * execution has failed. The check and the insert are serialized with the
	 * write that ends the execution, as in `createGraphSteps`, so the
	 * cancellation sweep cancels a step that lands first.
	 */
	createSpawnedSteps(steps: NewSpawnedSteps): Promise<Array<{ id: string; position: number }>>;

	/**
	 * Count the actions of a round of a step, and its spawned steps that are
	 * `completed` or `failed`. Returns `null` when the step has no such round.
	 */
	loadRoundProgress(stepId: string, round: number): Promise<RoundProgress | null>;

	/** Every round of a step, in round order. */
	loadRounds(stepId: string): Promise<NumberedRoundRecord[]>;

	/** Every spawned step of a declaring step, ordered by round and position. */
	loadSpawnedStepOutcomes(declaringStepId: string): Promise<SpawnedStepOutcome[]>;

	/**
	 * Wake a step after every action of `round` settled: persist the resume cause
	 * of the round and return the step to `queued`, as `resumeStep`. A
	 * compare-and-set on `waiting` and on a wait on `round`, so a step that runs
	 * or waits on a later round is not woken again. The `attempt` stays.
	 * Does not wake a step of an ended execution, so a late result of a
	 * spawned step changes no row of its declaring step.
	 */
	resumeAfterRound(id: string, round: number): Promise<boolean>;

	/**
	 * Resume a wait: persist `resume_cause` and return the step to `queued`, from
	 * where the normal worker path re-dispatches it. A compare-and-set on
	 * `waiting`, so a doubled resume — a webhook retry, a sweep racing a
	 * request — resolves the wait once. The declaration stays on the row: a
	 * deadline resume reads its captured outputs after the claim.
	 *
	 * Whether a given resume is allowed against a given wait is checked by
	 * whoever accepts it, not here.
	 */
	resumeStep(id: string, resumeCause: ResumeCause): Promise<boolean>;

	/**
	 * Resume every waiting step whose deadline has passed, up to `limit`, and
	 * return the rows resumed. The oldest deadlines are taken first. The order
	 * of the returned rows is not defined.
	 *
	 * One statement, unlike `resumeStep`, and that is the point: a second
	 * sweeper cannot take a step this one already claimed, and a step resolved
	 * by request and re-suspended with a later deadline cannot be fired early.
	 * Reading the rows and then transitioning them one by one leaves a window
	 * for both.
	 *
	 * `limit` bounds the batch, so a backlog cannot turn one sweep into a single
	 * long-running update.
	 *
	 * A due wait whose execution has ended is cancelled instead of resumed, and
	 * is not returned. A step that suspends after the execution's cancellation
	 * sweep ran is the one case that reaches here.
	 */
	resumeDueSteps(due: Date, limit: number): Promise<DueStep[]>;

	/**
	 * The earliest deadline any waiting step still holds, or `null` when no step
	 * waits on one.
	 *
	 * The sweep reads this to decide when to look next, so that a wait fires at
	 * its deadline rather than at the end of a fixed interval. The answer is a
	 * hint and never an authority: `resumeDueSteps` still decides what may
	 * resume, so a stale or lost answer costs precision and nothing else.
	 */
	nextWaitDeadline(): Promise<Date | null>;

	/**
	 * The steps that are `queued` and whose `stale_after` time is `at` or
	 * earlier, oldest first, at most `limit`. A plain read: it locks no row.
	 */
	findStaleQueuedSteps(at: Date, limit: number): Promise<StaleQueuedStep[]>;

	/**
	 * Gives a `queued` step a new `stale_after` time. A compare-and-set on the
	 * status and on the `staleAfter` value that the caller read, so only one of
	 * several concurrent callers gets `true`.
	 */
	renewQueuedStep(id: string, staleAfter: Date): Promise<boolean>;

	/**
	 * The steps that are `running` and whose `stale_after` time is `at` or
	 * earlier, oldest first, at most `limit`. A plain read: it locks no row.
	 */
	findStaleRunningSteps(at: Date, limit: number): Promise<StaleRunningStep[]>;

	/**
	 * Fail a step that no worker settled in time. As `failStep`, but the
	 * compare-and-set also tests the `staleAfter` value that the caller read. A
	 * step that settled, or that was claimed again, after that read is not
	 * changed.
	 */
	failStaleRunningStep(id: string, staleAfter: Date, error: StepError): Promise<boolean>;

	/**
	 * Queue a step again that no worker settled in time (`running -> queued`),
	 * and add 1 to its `attempt`. A compare-and-set on the `staleAfter` value
	 * that the caller read, as `failStaleRunningStep`. Only for a step that is
	 * safe to run a second time.
	 *
	 * Returns `false` and changes nothing when the execution has ended, because
	 * no worker runs a step of an ended execution. The test and the write are
	 * serialized with the write that ends the execution, so
	 * `cancelPendingSteps` cancels a step that this call queued first.
	 */
	requeueStaleRunningStep(id: string, staleAfter: Date): Promise<boolean>;

	/**
	 * The steps that are `completed`, `failed` or `skipped`, and whose
	 * `stale_after` time is `at` or earlier, oldest first, at most `limit`. A
	 * plain read: it locks no row.
	 */
	findStaleSettledSteps(at: Date, limit: number): Promise<StaleSettledStep[]>;

	/**
	 * Gives a settled step a new `stale_after` time. As `renewQueuedStep`, a
	 * compare-and-set on the `staleAfter` value that the caller read. A step that
	 * `acknowledgeSettledStep` cleared after that read is not changed.
	 */
	renewSettledStep(id: string, staleAfter: Date): Promise<boolean>;

	/**
	 * Clears the `stale_after` time of a settled step. The orchestration worker
	 * calls this after it handled the `step:settled` message of the step, so
	 * `findStaleSettledSteps` does not return the step. A second call changes
	 * nothing.
	 */
	acknowledgeSettledStep(id: string): Promise<void>;

	/**
	 * Record a failed run: persist `error` and mark the step failed. As
	 * `completeStep`. `continueOutputs` are the outputs that the step emits if
	 * the orchestrator continues past the failure (see `continueStep`).
	 */
	failStep(
		id: string,
		attempt: number,
		error: StepError,
		continueOutputs?: StepSlots,
	): Promise<boolean>;

	/**
	 * Fail a step that waits on a sub-execution the engine could not start. As
	 * `failStep`, but a compare-and-set on `waiting`: the step suspended before
	 * the start was attempted, so no worker owns it. In an ended execution it
	 * cancels the step instead and returns `false`.
	 */
	failWaitingStep(id: string, error: StepError): Promise<boolean>;

	/**
	 * Give a failed step another run: `failed -> waiting` with a retry wait,
	 * whose deadline runs the node again, and `attempt` plus 1. A
	 * compare-and-set on `failed` and on the attempt of the failed run, so two
	 * handlers of one failure give the step one more run, not two. It clears
	 * the outputs and the error of the failed run.
	 *
	 * Writes nothing once the execution has ended (serialized with the write
	 * that ends it), because nothing resumes a wait in an ended execution.
	 *
	 * NOTE: this shares the attempt budget with reconciliation.
	 */
	scheduleRetry(id: string, attempt: number, wait: RetryWaitDeclaration): Promise<boolean>;

	/**
	 * Continue past a failed step: `failed -> completed`, with the outputs that
	 * `failStep` recorded, or none. The step keeps its error, unless the node
	 * returned the outputs and did not throw (`returnedOutputs`). A
	 * compare-and-set on `failed` and on the attempt of the failed run, as
	 * `scheduleRetry`. Writes nothing once the execution has ended.
	 */
	continueStep(id: string, attempt: number): Promise<boolean>;

	/**
	 * Settle a claimed step that will not run, because its execution ended
	 * between the claim and the run. As `completeStep`, a compare-and-set on
	 * `running` and on `attempt`, so a worker that lost the claim writes nothing.
	 */
	cancelStep(id: string, attempt: number): Promise<boolean>;

	/**
	 * Cancel every pending step of the execution (`-> cancelled`). A pending step
	 * is `queued` or `waiting`. No worker runs either one, and nothing starts
	 * either one again after the execution ends.
	 *
	 * A `waiting` step must be included. Nothing resumes a request-only wait
	 * after the execution ends, so the step would stay `waiting` for ever. The
	 * sweep would also resume a deadline wait inside an execution that already
	 * failed. `resumeDueSteps` reads the status, so a cancelled row is invisible
	 * to it.
	 *
	 * A `running` step keeps its status. Its worker still owns the outcome, and
	 * `completeStep` and `failStep` compare-and-set on `running`.
	 */
	cancelPendingSteps(executionId: string): Promise<void>;

	/**
	 * Graph step rows of the given keys within an execution, keyed by
	 * `stepKeyId`. A key with no row yet is absent from the result — absence
	 * always means "not planned yet", never "forgotten".
	 *
	 * Full rows, outputs included — for gathering a ready step's inputs from its
	 * direct predecessors. Planning reads `loadGraphStepSummariesByKeys` instead.
	 */
	loadGraphStepsByKeys(
		executionId: string,
		keys: StepKey[],
	): Promise<Record<StepKeyId, GraphStepRecord>>;

	/**
	 * Planning view of the given keys' graph step rows, keyed by `stepKeyId`;
	 * absent as in `loadGraphStepsByKeys`. The per-slot booleans are computed in
	 * the database, so planning never pulls the potentially large outputs over
	 * the wire.
	 */
	loadGraphStepSummariesByKeys(
		executionId: string,
		keys: StepKey[],
	): Promise<Record<StepKeyId, StepSummary>>;

	/**
	 * Planning view of each named node's highest-iteration graph step row, keyed
	 * by node id, omitting the nodes with no row. For a batch node this is the
	 * row that says whether its loop has ended.
	 *
	 * One query for every node asked about, since a settlement can span several
	 * loops. The row ending a loop holds everything that loop accumulated, so
	 * this returns the same slim view as `loadGraphStepSummariesByKeys`, not the
	 * whole row.
	 */
	loadLatestGraphStepSummaries(
		executionId: string,
		nodeIds: string[],
	): Promise<Record<string, StepSummary>>;

	/**
	 * Every graph step of the execution, at every iteration.
	 *
	 * For the v1 shim, which resolves expressions against whatever the execution
	 * has produced so far and cannot know in advance which steps a given
	 * expression names. TODO(CAT-3017): load selectively instead.
	 */
	loadAllGraphSteps(executionId: string): Promise<GraphStepRecord[]>;

	/** The graph steps of the given nodes, every pass of each, with their outputs. */
	loadGraphStepsByNodeIds(executionId: string, nodeIds: string[]): Promise<GraphStepRecord[]>;

	/**
	 * Every step of the execution in the `waiting` status, of any kind, with its
	 * wait declaration, whatever that declaration says. The caller decides which
	 * waits it can act on.
	 */
	loadWaitingSteps(executionId: string): Promise<StepRecord[]>;

	/**
	 * How many of the execution's graph steps are completed or skipped. Graph
	 * rows are unique per `(node, iteration)`, only exist for reachable nodes,
	 * and never leave these statuses, so comparing this against the number of
	 * rows the execution owes answers "has everything finished?" exactly. A loop
	 * makes that number more than the node count, so the comparison runs
	 * against `countExpectedSettledSteps` rather than against the graph.
	 */
	countFinishedGraphSteps(executionId: string): Promise<number>;

	/**
	 * The execution's failed graph steps by settle time, the first to settle
	 * first. The read path and the error workflow report the first one as the
	 * failure of the execution.
	 */
	loadFailedGraphSteps(executionId: string): Promise<GraphStepRecord[]>;
}
