import type { StoredWorkflowGraph } from '../graph';
import type {
	ExecutionMode,
	ExecutionStatus,
	LiveExecutionStatus,
	ErrorSourceLink,
	ParentLink,
	StepError,
	StepSlots,
	StepStatus,
	WorkflowDocument,
	StepOutputSources,
} from './execution.types';

/**
 * Timestamps come back however the store's driver reports them: the only
 * consumer serializes them to JSON, where `Date` and an ISO string are the
 * same value, so there is no point parsing or formatting them in between.
 */
export interface ExecutionListItemView {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	mode: ExecutionMode;
	/** The host's finer execution mode. */
	hostMode: string;
	/** The parent link, or `null` for a top-level execution. */
	parent: ParentLink | null;
	/** The execution this error execution reports on, or `null`. */
	errorSource: ErrorSourceLink | null;
	createdAt: Date;
	updatedAt: Date;
	finishedAt: Date | null;
}

/** The filter half of a list query: which executions, with no say in how many or from where. */
export interface ExecutionListFilter {
	workflowIds: readonly string[] | 'all';
	status?: ExecutionStatus[];
	hostMode?: string;
	/** Only the sub-executions of this execution. */
	parentExecutionId?: string;
	/** `true` for sub-executions only, `false` for top-level executions only. */
	hasParent?: boolean;
	createdAfter?: string;
	createdBefore?: string;
}

export interface ExecutionListQuery extends ExecutionListFilter {
	before?: { createdAt: string; id: string };
	/** Required at this layer; the API's default lives on the request schema. */
	limit: number;
	includeTotal?: boolean;
	/** Same shape the control plane's `ExecutionSummaries.Query` uses. */
	order?: { top?: ExecutionStatus; startedAt?: 'DESC' };
}

/**
 * Read view of an execution: what a caller is shown, which is not what running
 * one needs. It carries the timing the execution path never reads, and omits
 * `triggerOutputs`, which only the start handler consumes.
 */
export interface ExecutionView {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	mode: ExecutionMode;
	/** The host's finer execution mode. */
	hostMode: string;
	/** The graph captured at start, immutable for the execution's lifetime. */
	graph: StoredWorkflowGraph;
	/** The workflow captured at start, alongside the graph and just as immutable. */
	workflow: WorkflowDocument;
	/** The parent link, or `null` for a top-level execution. */
	parent: ParentLink | null;
	/** The execution this error execution reports on, or `null`. */
	errorSource: ErrorSourceLink | null;
	createdAt: Date;
	updatedAt: Date;
	finishedAt: Date | null;
}

/**
 * Read view of a step. It carries the timing and the error the execution path
 * writes but never reads back, and omits `executionId`: a step is only ever
 * read under the execution that owns it.
 *
 * `createdAt`/`updatedAt` are ISO 8601 strings, not `Date`: the store reads
 * them out of a JSON aggregate, and the only consumer re-serializes them to
 * JSON, so there is no point parsing them in between.
 */
export interface StepView {
	id: string;
	nodeId: string;
	iteration: number;
	status: StepStatus;
	/** Outputs of a completed step, indexed by output slot; `null` until it completes. */
	outputs: StepSlots | null;
	/** Where the outputs' items came from. Only a loop node that ran states it. Otherwise `null`. */
	outputSources: StepOutputSources | null;
	/** The error that failed the step; `null` unless it failed. */
	error: StepError | null;
	createdAt: string;
	updatedAt: string;
}

/** An execution that a step of another execution started. */
export interface SubExecutionView {
	executionId: string;
	workflowId: string;
	/** The step that started it. */
	stepId: string;
}

/** An execution with its steps, read as one query so the two cannot disagree. */
export interface ExecutionWithStepsView extends ExecutionView {
	/** Every step of the execution, oldest first. Empty if it has run none yet. */
	steps: StepView[];
	/** The workflow of the parent execution, or `null` for a top-level execution. */
	parentWorkflowId: string | null;
	/** The executions that the steps started, oldest first. */
	subExecutions: SubExecutionView[];
}

/**
 * Status view of a step: what a caller needs to know where the step stands,
 * with none of what the step produced. A row of this view costs the same for
 * a step that produced nothing and a step that produced megabytes.
 */
export interface StepStatusView {
	id: string;
	nodeId: string;
	iteration: number;
	status: StepStatus;
	createdAt: string;
	updatedAt: string;
}

/**
 * Status view of an execution and its steps. It omits `graph` and `workflow`,
 * which grow with the workflow, and every step payload, which grows with the
 * data.
 */
export interface ExecutionStatusView {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	mode: ExecutionMode;
	/** The host's finer execution mode. */
	hostMode: string;
	/** The parent link, or `null` for a top-level execution. */
	parent: ParentLink | null;
	createdAt: Date;
	finishedAt: Date | null;
	/** Every graph step of the execution, oldest first. */
	steps: StepStatusView[];
	/** The executions that the steps started, oldest first. */
	subExecutions: SubExecutionView[];
}

/** What a settled step produced: its outputs, or the error that failed it. */
export interface StepResultView {
	id: string;
	outputs: StepSlots | null;
	outputSources: StepOutputSources | null;
	error: StepError | null;
}

/**
 * The results of some steps of one execution, with the workflow the run came
 * from: a reader needs it to decide what of the results a caller may see.
 */
export interface StepResultsView {
	workflow: WorkflowDocument;
	steps: StepResultView[];
}

/**
 * Persistence interface for the read path, held apart from `ExecutionStore` and
 * `StepStore` so a reader cannot reach a transition, and so read concerns
 * (projection, pagination) can grow without widening the interfaces the engine
 * runs on.
 *
 * A projection is only as real as the SQL behind it: these types are
 * structural, so an adapter returning whole rows still type-checks. Name the
 * columns in the query.
 */
export interface ExecutionViewStore {
	listExecutionViews(query: ExecutionListQuery): Promise<ExecutionListItemView[]>;
	countExecutionViews(query: ExecutionListQuery): Promise<number>;
	/** How many executions are in each live status. A plain read: it locks no row. */
	countLiveExecutions(): Promise<Record<LiveExecutionStatus, number>>;
	/** Read view of one execution. Throws `ExecutionNotFoundError` if absent. */
	loadExecutionView(id: string): Promise<ExecutionView>;

	/**
	 * Read view of one execution and its steps. One query, so the status a caller
	 * reports cannot predate the steps it reports beside it. Throws
	 * `ExecutionNotFoundError` if absent.
	 */
	loadExecutionWithStepsView(id: string): Promise<ExecutionWithStepsView>;

	/**
	 * Read view of the newest execution matching `filter`, with its steps, or
	 * `undefined` when none matches. Newest by `(created_at, id)`, the same
	 * order the list walks.
	 */
	loadLatestExecutionWithStepsView(
		filter: ExecutionListFilter,
	): Promise<ExecutionWithStepsView | undefined>;

	/**
	 * Status view of one execution and its steps. One query, as for
	 * `loadExecutionWithStepsView`. It reads no step payload, and neither `graph`
	 * nor `workflow`. Throws `ExecutionNotFoundError` if absent.
	 */
	loadExecutionStatusView(id: string): Promise<ExecutionStatusView>;

	/**
	 * The results of the named steps of one execution. A step id that belongs to
	 * another execution is not reported. Throws `ExecutionNotFoundError` if the
	 * execution is absent.
	 */
	loadStepResultsView(executionId: string, stepIds: readonly string[]): Promise<StepResultsView>;
}
