/**
 * Execution graph: step nodes connected by edges. The graph supports cycles
 * via back-edges (loop iteration), and is captured in the execution record at
 * start, immutable for the execution's lifetime.
 */

/**
 * `attached` is a sub-node (for example a chat model or a tool) that links to
 * the node that uses it through an attachment, not an edge. The engine never
 * plans it from edges, never uses it as a trigger and never creates a step for
 * it when the execution starts.
 */
export type StepType = 'trigger' | 'v1-node' | 'wait' | 'subworkflow' | 'batch' | 'attached';

/**
 * Per-step configuration. The engine persists it with the graph without
 * inspecting it. Left as `unknown` — a to-be-narrowed union — because it
 * becomes a discriminated union of concrete per-`StepType` configs as those
 * step types land, rather than an arbitrary JSON blob.
 */
export type StepConfig = unknown;

/**
 * A batch node's configuration. Unlike a `v1-node`, whose config the engine
 * carries without reading, the engine runs a batch node itself and so has to
 * understand this.
 */
export interface BatchStepConfig {
	/** How many items each pass takes. At least 1, so every pass makes progress. */
	batchSize: number;
}

export function isBatchStepConfig(config: unknown): config is BatchStepConfig {
	if (typeof config !== 'object' || config === null) return false;
	const { batchSize } = config as { batchSize?: unknown };
	return typeof batchSize === 'number' && Number.isInteger(batchSize) && batchSize >= 1;
}

/**
 * Which errors of a failed step a retry rule applies to. Only `everything`
 * exists for now. Later matchers name a class of error, for example one that a
 * node marks as recoverable.
 */
export type RetryMatcher = { kind: 'everything' };

/**
 * What the engine does when a step of the node fails. The engine applies the
 * first rule whose matcher matches the error, as a whole. A rule holds every
 * setting for the errors it matches, so it never inherits a setting from a
 * rule further down.
 */
export interface RetryRule {
	match: RetryMatcher;
	/** How many runs the step gets in total, the first one included. Absent means 1. */
	maxAttempts?: number;
	/** How long the step waits before each next run. Absent means no wait. */
	initialDelayMs?: number;
	/**
	 * What happens when the last run fails. `fail` ends the execution.
	 * `continue` completes the step with the outputs its executor gave for the
	 * error, keeps the error on the step, and the execution goes on. Absent
	 * means `fail`.
	 */
	afterLastAttempt?: 'fail' | 'continue';
}

export interface GraphNode {
	/** Deterministic from the source workflow, so re-converting yields the same graph. */
	id: string;
	/** Human-readable name (the v1 node name, for v1 workflows). */
	name: string;
	type: StepType;
	/** Step-type-specific configuration; some step types (e.g. trigger) carry none. */
	config?: StepConfig;
	/**
	 * True when a second run of the node has the same effect as one run. The
	 * caller that builds the graph sets it. The engine reads it only to decide
	 * if it can run a step again after the worker of the step stopped. Absent
	 * means false.
	 */
	idempotent?: boolean;
	/**
	 * The attachment kinds that this node accepts as action targets. A node
	 * that has them can also declare actions. The engine reads them only in
	 * `findActionTargetPath`. Absent means none.
	 */
	actionTargetKinds?: string[];
	/**
	 * The node's retry rules, in the order the engine tries them. The caller
	 * that builds the graph merges every source of retry policy into this list.
	 * Absent, or no matching rule, means a failed step fails its execution.
	 * Only a `v1-node` step can have rules.
	 */
	retry?: RetryRule[];
}

/**
 * Links a sub-node to the node that uses it. It is not an edge: no data flows
 * through it, and no algorithm that follows the edges reads it.
 */
export interface GraphAttachment {
	/** The `attached` node. */
	from: string;
	/** The node that `from` attaches to. */
	to: string;
	/** The v1 connection type, for example `ai_tool`. The engine does not interpret it. */
	kind: string;
	/** Which input of `to` of this kind the attachment feeds. */
	inputIndex: number;
}

export interface GraphEdge {
	/** Source node id. */
	from: string;
	/** Target node id. */
	to: string;
	/** Which output slot of `from` feeds this edge; `0` unless `from` has several outputs. */
	outputIndex: number;
	/** Which input slot of `to` this edge feeds; `0` unless `to` has several inputs (e.g. Merge). */
	inputIndex: number;
	/** Closes a cycle (loop iteration). `validateLoops` checks that it really does. */
	isBackEdge?: boolean;
}

export interface WorkflowGraph {
	/**
	 * The order decides how the items of several edges into one input slot
	 * concatenate: see `compareByConcatenationOrder`.
	 */
	nodes: GraphNode[];
	edges: GraphEdge[];
	/**
	 * The order decides which path `findActionTargetPath` takes when there are
	 * several. Absent means none, so graphs stored before attachments stay valid.
	 */
	attachments?: GraphAttachment[];
}

/**
 * The graph as stored with an execution: as sent, plus what the engine records
 * on it at start. A caller cannot set that part; the request type has none.
 */
export interface StoredWorkflowGraph extends WorkflowGraph {
	/**
	 * Ids of the nodes whose outputs the caller supplied, so the engine records
	 * each as completed with them instead of running it. The outputs live in
	 * their own table.
	 */
	seeded: string[];
}
