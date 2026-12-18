import type { ParentRun, V1Action } from '@n8n/node-engine-compatibility';
import type {
	INodeExecutionData,
	ISourceData,
	WorkflowExecuteMode,
	WorkflowExecutionSource,
} from 'n8n-workflow';

/**
 * A step run reported to the editor. Kept after it settles so a redelivered
 * event is ignored instead of appending a duplicate.
 */
export class EngineV2StepRun {
	/** Whether the step's outcome has been reported. */
	settled = false;
	/** Whether the step is reported as waiting and has not resumed since. */
	waiting = false;
	/** The node and the run index that the sub-node runs of this step show under. */
	parent?: ParentRun;
	/** The call of a tool step, when the relay read it. */
	action?: V1Action;
	/** The source of the run. No input lineage to report for a graph step. See CAT-4265. */
	source: ISourceData[] = [];

	constructor(
		/** Pairs this run's `nodeExecuteAfter` with its `nodeExecuteAfterData`. */
		readonly executionIndex: number,
		readonly startTime: number,
	) {}
}

/** What `executionStarted` reports about the run, prepared at dispatch. */
export type EngineV2RunStart = {
	/** The host's execution mode; the event only carries it as a string. */
	mode: WorkflowExecuteMode;
	/** The run data the run starts from, as v1's `flattedRunData`. */
	flattedRunData: string;
	source?: WorkflowExecutionSource;
	workflowName?: string;
};

/** State needed to relay one execution's lifecycle events to the editor. */
export class EngineV2PushSession {
	/** Ordering counter for `nodeExecuteBefore`/`nodeExecuteAfter`; starts at 0. */
	sequenceNumber = 0;
	/** Next `ITaskData.executionIndex` to hand out. */
	nextExecutionIndex = 0;
	/** Step runs keyed by the engine's step id. */
	readonly steps = new Map<string, EngineV2StepRun>();
	/** The ids of the journal entries whose chat model or memory call is reported. */
	readonly journalRuns = new Set<string>();
	/** The number of reported runs of each sub-node: tool calls, chat model and memory calls. */
	readonly subNodeRuns = new Map<string, number>();
	/**
	 * The events of this execution that are not relayed yet, as one chain. An
	 * event that needs a read waits on it, so the editor gets the messages in
	 * the order of the events. `undefined` when nothing waits.
	 */
	pending?: Promise<void>;
	/** When the last lifecycle event for this execution arrived. */
	lastSeenAt = Date.now();

	constructor(
		/** The only routing key {@link Push.send} accepts. */
		readonly pushRef: string,
		readonly workflowId: string,
		/**
		 * The trigger's outputs, since the engine never announces it as a step.
		 * Cleared once emitted — pinned data can be large.
		 */
		public trigger?: { nodeName: string; outputs: INodeExecutionData[][] },
		/** The user who owns `pushRef`. */
		readonly userId?: string,
		/** Cleared once emitted — the run data can be large. */
		public start?: EngineV2RunStart,
	) {}
}
