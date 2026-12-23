import type { JsonObject, JsonValue } from '../common';

/**
 * Lifecycle status of an execution. A resume does not update it, so it can
 * read `waiting` while the resumed step runs. See
 * `ExecutionStore.refreshLiveStatus`.
 */
export type ExecutionStatus =
	| 'queued'
	| 'running'
	| 'waiting'
	| 'completed'
	| 'failed'
	| 'cancelled';

/**
 * Started and not ended. `queued` is not live: it has no step rows yet. The SQL
 * in `TypeOrmExecutionStore.refreshLiveStatus` repeats this list.
 */
export const LIVE_EXECUTION_STATUSES = ['running', 'waiting'] as const;

export type LiveExecutionStatus = (typeof LIVE_EXECUTION_STATUSES)[number];

export function isLiveExecutionStatus(status: ExecutionStatus): boolean {
	return (LIVE_EXECUTION_STATUSES as readonly ExecutionStatus[]).includes(status);
}

/** Ended for good. Every other status is `queued` or live. */
export const ENDED_EXECUTION_STATUSES = ['completed', 'failed', 'cancelled'] as const;

export type EndedExecutionStatus = (typeof ENDED_EXECUTION_STATUSES)[number];

export function isEndedExecutionStatus(status: ExecutionStatus): boolean {
	return (ENDED_EXECUTION_STATUSES as readonly ExecutionStatus[]).includes(status);
}

/** How an execution was initiated. */
export type ExecutionMode = 'production' | 'manual';

/**
 * Facts about the caller, supplied by the host at start and stored with the
 * execution. The engine never reads them: it passes them to the step executor,
 * which needs them to act on the caller's behalf, for example to resolve a
 * credential.
 *
 * This is caller-supplied, opaque data. It is distinct from any per-request
 * context the engine builds for its own use (database handle, request id,
 * principal), which is never persisted and never given to a step executor.
 */
export interface CallerContext {
	/** The user on whose behalf the execution runs. */
	userId?: string;
	/** The project that owns the workflow. */
	projectId?: string;
	/**
	 * The host's own execution mode, which is finer than `ExecutionMode`. Opaque
	 * to the engine; a v1 host stores its `WorkflowExecuteMode` here.
	 */
	hostMode: string;
}

/**
 * The parent execution and the parent step that asked for this execution.
 * Only the engine's own start path sets it: a caller over HTTP cannot claim a
 * parent.
 */
export interface ParentLink {
	executionId: string;
	stepId: string;
	/** Whether the parent step waits for this execution to end. */
	awaited: boolean;
}

/**
 * The failed execution that an error execution reports on. Only
 * the engine's own error start sets it: a caller over HTTP cannot claim one.
 * The workflow id is stored too, because the source row can be pruned first.
 */
export interface ErrorSourceLink {
	executionId: string;
	workflowId: string;
}

/**
 * Lifecycle status of a single step within an execution. `skipped` is terminal
 * at birth: the step was considered and decided against (no live input), so it
 * never runs. `waiting` is the other extreme: the step ran, but it produced no
 * outcome. It still owes the execution one.
 */
export const STEP_STATUSES = [
	'queued',
	'running',
	'waiting',
	'completed',
	'failed',
	'skipped',
	'cancelled',
] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

/**
 * Why a step row exists. A `graph` step runs a node of the graph. A `spawned`
 * step runs an action that its declaring step declared in a round. Only graph
 * steps follow from the graph, so the completion count, fail-fast and planning
 * read graph steps only.
 */
export const STEP_KINDS = ['graph', 'spawned'] as const;

export type StepKind = (typeof STEP_KINDS)[number];

/**
 * A settled step has stopped running, and its worker is done with it.
 *
 * Only the orchestrator decides what a `failed` step means for its execution,
 * when it handles the step's settled event. So planning reads ended steps
 * only (`isEndedStepStatus`).
 */
export const SETTLED_STEP_STATUSES = ['completed', 'failed', 'skipped', 'cancelled'] as const;

export type SettledStepStatus = (typeof SETTLED_STEP_STATUSES)[number];

export function isSettledStatus(status: StepStatus): status is SettledStepStatus {
	return (SETTLED_STEP_STATUSES as readonly StepStatus[]).includes(status);
}

/**
 * An ended step has settled, and its status does not change again. Planning
 * decisions are made over ended predecessors only, so they hold no matter
 * when they're computed.
 *
 * A `failed` step has settled, but has not ended: its handler can still give
 * it another run, so planning waits for that handler. If the failure ends the
 * execution, nothing after the step is planned.
 */
export const ENDED_STEP_STATUSES = ['completed', 'skipped', 'cancelled'] as const;

export function isEndedStepStatus(status: StepStatus): boolean {
	return (ENDED_STEP_STATUSES as readonly StepStatus[]).includes(status);
}

/**
 * The statuses that count towards completing an execution. For an execution to
 * complete, all graph steps must eventually end up in one of these states.
 * Failed graph steps either retry and end in one of these states, or fail the
 * execution. A failed spawned step goes to its declaring step instead.
 */
export const FINISHED_STEP_STATUSES = ['completed', 'skipped'] as const;

/**
 * The settled statuses that have a `step:settled` message on the orchestration
 * queue. A `cancelled` step has no message, because its execution already ended.
 */
export const ANNOUNCED_STEP_STATUSES = ['completed', 'failed', 'skipped'] as const;

export type AnnouncedStepStatus = (typeof ANNOUNCED_STEP_STATUSES)[number];

export function isAnnouncedStatus(status: StepStatus): status is AnnouncedStepStatus {
	return (ANNOUNCED_STEP_STATUSES as readonly StepStatus[]).includes(status);
}

/**
 * A step's data on one side of a connection, indexed by slot: outputs by
 * output slot, inputs by input slot. An edge copies one output slot into one
 * input slot. A slot's contents are step-type-specific. Several live edges
 * into one input slot must each deliver a list: the engine concatenates them.
 *
 * `null` marks a slot without data: on outputs, the step didn't fire the slot
 * (a branch not taken); on inputs, nothing arrived (a dead edge). `[]` is not
 * the same thing — a step that ran and produced zero items is still live.
 */
export type StepSlots = JsonValue[];

/**
 * Where `itemCount` consecutive items came from: another step's output slot,
 * read from `offset`. The v1 shim translates this into paired items.
 */
export interface ItemSource {
	/** The node of the source step. */
	nodeId: string;
	/** The output slot of the source step. */
	outputIndex: number;
	/** The iteration of the source step. */
	iteration: number;
	/** The index of the first item in the source slot. */
	offset: number;
	/** How many consecutive items come from this source; 1 for a value that is not a list. */
	itemCount: number;
}

/**
 * Per output slot, in item order, the sources that fill it; `null` for a slot
 * the step did not fill. A loop node emits items it did not make, so it states
 * their origin in engine terms. Every other step type states nothing.
 */
export type StepOutputSources = Array<ItemSource[] | null>;

/**
 * The trigger step's outputs, supplied by whoever starts the execution: one
 * entry per output slot, `null` for a slot the trigger didn't fire. Same shape
 * and same opacity as any other step's `StepSlots` — a v1 host puts JSON-shaped
 * `INodeExecutionData[]` in each slot.
 */
export type TriggerOutputs = StepSlots;

/**
 * The full workflow the run came from, supplied by CP. Opaque: the engine
 * never reads a field out of it. Different from WorkflowGraph, which
 * is only the graph that is executed (e.g. without disabled nodes).
 */
export type WorkflowDocument = JsonObject;

/** Slots recorded for a trigger that fired without a payload: no slots at all. */
export const DEFAULT_TRIGGER_OUTPUTS: TriggerOutputs = [];

/**
 * Steps the caller already holds the outputs of, by node id: a partial manual
 * run that reuses earlier results, or a node with pinned data. The engine does
 * not run such a node. When the run reaches it, the engine records it as
 * completed with these outputs instead, so everything before it has settled
 * first, as it would have had the node run. Same opacity as `TriggerOutputs`.
 *
 * Each node maps to the outputs of each of its passes, iteration 0 first. A
 * node outside a loop has one pass. A node inside a loop has one per pass.
 * A node without edges runs only as a spawned step, so it has one pass, and
 * every spawned step of it completes with that pass.
 */
export type SeededSteps = Record<string, StepSlots[]>;

/**
 * A step's declaration that it is not done: instead of outputs, it says when
 * to resume. The engine persists it on the step row, and whatever resumes the
 * step reads it back — the engine never interprets what a resume means to the
 * node.
 *
 * The executor produces the first two variants (`ExecutorWaitDeclaration`). A
 * deadline can end the wait. A resume request can end it. A declaration can
 * name both, and then the first of the two ends it. Such a deadline comes
 * paired with the slots it emits, because the step is not run again. The
 * engine writes the other variants itself: when it suspends a step on a
 * sub-execution or on the actions of a round, and between two runs of a step
 * that failed (`RetryWaitDeclaration`).
 */
export type WaitDeclaration =
	| {
			/** Deadline, ISO-8601. */
			resumeAt: string;
			/** The slots the step emits when the deadline fires. */
			outputsAtDeadline: StepSlots;
			/** Which resume request may end the wait early. If absent, none can. */
			resumeBinding?: ResumeBinding;
			retry?: never;
	  }
	| {
			/** No deadline, so only a resume request ends this wait. */
			resumeAt?: never;
			outputsAtDeadline?: never;
			resumeBinding: ResumeBinding;
			retry?: never;
	  }
	| {
			/**
			 * The sub-execution this step waits for. Only the sub-execution's end resumes
			 * the step: the engine does that itself when the sub-execution finishes.
			 */
			subExecutionId: string;
			resumeAt?: never;
			outputsAtDeadline?: never;
			resumeBinding?: never;
			retry?: never;
	  }
	| {
			/**
			 * The round whose actions this step waits for. It has no deadline and no
			 * resume binding, so only the engine ends this wait.
			 */
			round: number;
			subExecutionId?: never;
			resumeAt?: never;
			outputsAtDeadline?: never;
			resumeBinding?: never;
			retry?: never;
	  }
	| RetryWaitDeclaration;

/**
 * The wait of a failed step before its next run. The orchestrator writes it
 * when it decides that the step runs again. Its deadline runs the node again,
 * so it captures no outputs, and no resume request can end it.
 */
export interface RetryWaitDeclaration {
	/** The next run, ISO-8601. */
	resumeAt: string;
	retry: true;
	outputsAtDeadline?: never;
	resumeBinding?: never;
	subExecutionId?: never;
	round?: never;
}

export function isRetryWaitDeclaration(
	wait: WaitDeclaration | null | undefined,
): wait is RetryWaitDeclaration {
	return wait?.retry === true;
}

/**
 * The waits an executor may declare. A wait on a sub-execution or on a round,
 * and the wait before a retry, are the engine's own: an executor asks for the
 * first two with a sub-execution or an actions declaration, and for the third
 * by failing.
 */
export type ExecutorWaitDeclaration = Exclude<
	WaitDeclaration,
	{ subExecutionId: string } | { round: number } | RetryWaitDeclaration
>;

/**
 * One action of a round: a request to run the target node as a spawned step.
 * The declaring step writes `context` for the spawned step, which gets it as
 * `actionContext`, and for its own continuation. The engine does not read it.
 */
export type ActionDeclaration = {
	nodeId: string;
	inputs: ActionInput;
	context: JsonValue;
};

/**
 * The input of a spawned step. `inputItem`: item `itemIndex` of input slot 0
 * of the declaring step. The engine reads that item and its source when
 * the spawned step runs, so the round stores no copy of it.
 */
export type ActionInput = { kind: 'inputItem'; itemIndex: number };

/**
 * A step's declaration that it needs actions to run before it continues. The
 * engine stores it as one round and suspends the step.
 * Outcomes of actions are later returned in the order of the declared actions.
 * The payload is passed back to the node in later rounds. Nodes can use it to
 * store round state that is needed for their continuation. The engine does not
 * read it.
 */
export type ActionsDeclaration = {
	actions: ActionDeclaration[];
	payload: Exclude<JsonValue, null>;
};

/** How one action ended: the outputs of its spawned step, or the error that failed it. */
export type ActionOutcome =
	| { status: 'completed'; outputs: StepSlots }
	| { status: 'failed'; error: StepError };

/** One earlier round: its payload, and each action with its outcome, in declared order. */
export type ContinuationRound = {
	payload: ActionsDeclaration['payload'];
	actions: Array<ActionDeclaration & { outcome: ActionOutcome }>;
};

/** Every earlier round of a declaring step, in order. */
export type Continuation = ContinuationRound[];

/** What a resume request for a wait must name (ADR-20260904-a-derived-token-authorizes-a-resume-request). */
export type ResumeBinding = 'execution' | 'step';

/**
 * What a sub-execution hands back to the step that waited for it: the
 * outputs of every terminal step that completed, in graph order and then by
 * pass. Kept apart per step, so the consumer decides how to combine them, and
 * the engine never reads into a slot.
 */
export type SubExecutionResult = Array<{ nodeId: string; iteration: number; outputs: StepSlots }>;

/**
 * A sub-execution ended, so its awaiting parent step resumes. Like a round
 * resume, this one runs the node again: the shim answers the node's
 * `executeWorkflow` call from `result`, or throws `error`, instead of starting
 * a sub-execution again. A sub-execution that failed carries the error of the step that
 * failed it; a cancelled one carries an error that says so.
 */
export type SubExecutionResumeCause = {
	kind: 'subExecution';
	executionId: string;
} & SubExecutionOutcome;

/** How a sub-execution ended, and what it hands back. */
export type SubExecutionOutcome =
	| { status: 'completed'; result: SubExecutionResult }
	| { status: 'failed' | 'cancelled'; error: StepError };

/**
 * What ended a step's wait, recorded on the row when it resumed.
 *
 * - `deadline`: carries nothing. After an executor's wait, the engine emits the
 *   outputs in the declaration, and no node code runs. After a retry wait, the
 *   node runs again.
 * - `request`: carries the outputs that the node's resume path produced where
 *   the request arrived. The engine emits them unread, and no node code runs.
 * - `round`: every action of `round` settled. The node runs again with the
 *   continuation.
 * - `subExecution`: the sub-execution ended. The node runs again, see
 *   `SubExecutionResumeCause`.
 */
export type ResumeCause =
	| { kind: 'deadline' }
	| { kind: 'request'; outputs: StepSlots }
	| { kind: 'round'; round: number }
	| SubExecutionResumeCause;

/**
 * An executor's wait with no deadline and no resume request would never end,
 * and would strand the execution. The union above makes that unrepresentable.
 * This function catches only a declaration that an executor built outside the
 * type system, as `assertCreatableRecord` does for step creation.
 */
export function hasResumeCondition(wait: ExecutorWaitDeclaration): boolean {
	return (
		wait.resumeBinding === 'execution' ||
		wait.resumeBinding === 'step' ||
		wait.resumeAt !== undefined
	);
}

/**
 * The error that failed a step, as persisted on its row. Shared: the execution
 * path writes it, the read path reports it.
 */
export interface StepError {
	name: string;
	message: string;
	stack?: string;
	/**
	 * Step-type-specific error detail, persisted without inspection — the engine
	 * owns only `name`/`message`/`stack`. An executor supplies it with
	 * `attachStepErrorDetails`.
	 */
	details?: JsonValue;
	/**
	 * `engine` when the engine wrote the error itself and the node did not
	 * throw it: the worker of the step stopped, or a sub-execution could not
	 * start. Such a step never runs again.
	 *
	 * TODO(BLOX-7161): replace this with better error information.
	 */
	origin?: 'engine';
	/**
	 * True when the node did not throw, and the executor reported its outputs
	 * as a failure so that the engine can run the node again. If the engine
	 * continues past the failure, the step completes without this error.
	 */
	returnedOutputs?: true;
}

export interface StepKey {
	nodeId: string;
	iteration: number;
}

/** A step key in the string form that keys instance-keyed lookups. */
export type StepKeyId = string;

export function stepKeyId({ nodeId, iteration }: StepKey): StepKeyId {
	return `${nodeId}@${iteration}`;
}
