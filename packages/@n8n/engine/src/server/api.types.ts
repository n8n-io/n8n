import type { JsonValue } from '../common';
import type {
	ErrorSourceLink,
	ExecutionMode,
	ExecutionStatus,
	ParentLink,
	StepError,
	StepKind,
	StepSlots,
	StepOutputSources,
	StepStatus,
	WorkflowDocument,
} from '../execution';
import type { ExecutionListFilter, ExecutionListQuery } from '../execution/execution-view-store';
import type { StoredWorkflowGraph } from '../graph';

/** A read-only search. The control plane supplies the visibility decision. */
export type SearchExecutionsRequest = ExecutionListQuery;

/**
 * `POST /search/latest` body: the search filter without its paging. The
 * response is the newest match as `GET /:id?includeSteps=true` reports it.
 */
export type FindLatestExecutionRequest = ExecutionListFilter;

/**
 * `POST /:id/cancel` response. Only ever `cancelled`: any other status answers
 * with a `not_cancellable` error instead.
 */
export interface CancelExecutionResponse {
	executionId: string;
	status: 'cancelled';
	/** When the execution ended, ISO-8601. The same time on a repeated cancel. */
	finishedAt: string;
}

/** `T` without its `K` fields. */
type Without<T, K extends keyof T> = Omit<T, K>;

/** The list omits the deadline: only the read of one execution reports why it was cancelled. */
export type ExecutionListItem = Without<
	ExecutionSnapshot,
	'graph' | 'workflow' | 'steps' | 'deadline'
>;

export interface SearchExecutionsResponse {
	items: ExecutionListItem[];
	/** The `before` cursor for the next page, or `null` on the last page. */
	nextCursor: { createdAt: string; id: string } | null;
	total?: number;
}

/**
 * `GET /:id` response. Timestamps go out as ISO strings, since `Date` has no
 * JSON form.
 *
 * TODO(CET-304): report real run timing. `createdAt`/`updatedAt` are row
 * timestamps, the only timing available today.
 */
export interface ExecutionSnapshot {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	mode: ExecutionMode;
	/** The host's finer execution mode. */
	hostMode: string;
	/** The graph captured at start, immutable for the execution's lifetime. */
	graph: StoredWorkflowGraph;
	/**
	 * The workflow the run came from, captured at start. Reported so a caller can
	 * render the execution against the workflow that ran, not the current one.
	 */
	workflow: WorkflowDocument;
	/** The parent link, or `null` for a top-level execution. */
	parent: ParentLink | null;
	/** The execution this error execution reports on, or `null`. */
	errorSource: ErrorSourceLink | null;
	createdAt: string;
	updatedAt: string;
	finishedAt: string | null;
	/**
	 * When the engine cancels the execution if it has not ended, or `null`. A
	 * cancelled execution that finished at or after it timed out.
	 */
	deadline: string | null;
	/** Only set when the request asked for steps. Oldest first. */
	steps?: StepDetail[];
	/** Only set when the request asked for steps. `null` for a top-level execution. */
	parentWorkflowId?: string | null;
	/** Only set when the request asked for steps. The executions the steps started, oldest first. */
	subExecutions?: SubExecutionDetail[];
	/** Only set when the request asked for steps. The journal entries of the steps, in the order of the writes. */
	journal?: StepJournalEntryDetail[];
}

/**
 * One entry of the step journal, as `GET /:id?includeSteps=true` reports it.
 * The engine does not read `payload`. The executor that wrote it gives it
 * its meaning.
 */
export interface StepJournalEntryDetail {
	id: string;
	stepId: string;
	/** The attempt of the step that wrote the entry. */
	attempt: number;
	/** The zero-based round of the step in which the entry was written. */
	round: number;
	payload: JsonValue;
	createdAt: string;
}

/**
 * `GET /:id/steps/:stepId/journal` response: the journal entries of one step
 * that match the query, in the order of the writes.
 */
export interface StepJournalResponse {
	entries: StepJournalEntryDetail[];
}

/**
 * `GET /:id/progress` response: where the execution and its steps stand,
 * without the graph, the workflow, or what the steps produced.
 */
export interface ExecutionProgressSnapshot {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	createdAt: string;
	finishedAt: string | null;
	/** Every step of the execution, oldest first. */
	steps: StepProgressDetail[];
	/** The executions the steps started, oldest first. */
	subExecutions: SubExecutionDetail[];
}

/** A step as `GET /:id/progress` reports it. See `StepDetail` for the timestamps. */
export interface StepProgressDetail {
	id: string;
	nodeId: string;
	iteration: number;
	status: StepStatus;
	/**
	 * Whether the step holds an error: a failed step, or one the execution went
	 * on past. Absent from a data plane that predates it.
	 */
	hasError?: boolean;
	/**
	 * True when the step is `waiting` only for the actions of its round, such as
	 * the tool calls of an agent. The step still runs.
	 */
	awaitsActions: boolean;
	createdAt: string;
	updatedAt: string;
}

/** An execution that a step started, as `GET /:id?includeSteps=true` reports it. */
export interface SubExecutionDetail {
	executionId: string;
	workflowId: string;
	/** The step that started it. */
	stepId: string;
}

/**
 * A step's detail as `GET /:id?includeSteps=true` reports it.
 *
 * No `input`: step inputs are re-derived at run time from predecessor outputs
 * and never persisted, so there's nothing to return. No `attempt`: the step row
 * has one, but this API does not report it yet.
 */
export interface StepDetail {
	id: string;
	nodeId: string;
	iteration: number;
	/**
	 * `graph` for a step of a graph node. `spawned` for a step that runs one
	 * action of its declaring step, such as one tool call of an agent. A data
	 * plane older than spawned steps does not send it.
	 */
	kind?: StepKind;
	/** The step that declared the action. `null` for a graph step. */
	declaringStepId?: string | null;
	/** The round of the declaring step that declared the action. `null` for a graph step. */
	round?: number | null;
	/** The place of the action in its round. `null` for a graph step. */
	position?: number | null;
	/** The context of the action, as the declaring step wrote it. `null` for a graph step. */
	actionContext?: JsonValue | null;
	status: StepStatus;
	/** See `StepProgressDetail.awaitsActions`. */
	awaitsActions: boolean;
	outputs: StepSlots | null;
	/** Where the outputs' items came from. Only a loop node that ran states it. Otherwise `null`. */
	outputSources: StepOutputSources | null;
	error: StepError | null;
	createdAt: string;
	updatedAt: string;
}

/**
 * Body of `POST /resume-requests/locate`, phase one of every kind of resume
 * request. `id` is the id in the resume URL or in the approval callback. The
 * token says whether it names an execution or a step. The control plane
 * forwards the token unread.
 */
export interface ResumeLocateRequest {
	id: string;
	token: string;
	/**
	 * The path and query of the resume URL as the caller sent them, without the
	 * token parameter, for example
	 * `/webhook-waiting/<step id>/<node id>?approved=true`. A step-bound token
	 * accepts the request only if this equals the string that it holds.
	 */
	pathAndQuery?: string;
}

/**
 * The execution a resume request addresses, and the one step of it that
 * accepts a request. `target` is `null` when no step does: `execution.status`
 * says whether the execution ended or has not reached its wait yet.
 */
export interface ResumeTargetResponse {
	execution: ExecutionSnapshot;
	target: { stepId: string; nodeId: string } | null;
}

/** Body of `POST /step-executions/:id/resolve`. */
export interface ResolveStepRequest {
	token: string;
	/** What the node's resume method produced, one entry for each output slot. */
	outputs: StepSlots;
}

export interface ResolveStepResponse {
	executionId: string;
	stepId: string;
}
