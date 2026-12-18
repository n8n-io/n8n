import type { LifecycleEvent } from '@n8n/engine';
import type {
	INodeExecutionData,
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

	constructor(
		/** Pairs this run's `nodeExecuteAfter` with its `nodeExecuteAfterData`. */
		readonly executionIndex: number,
		readonly startTime: number,
	) {}
}

/** The outcome of a step, as the engine announces it. */
export type EngineV2StepOutcome = Extract<
	LifecycleEvent,
	{ type: 'step:completed' | 'step:failed' }
>;

/**
 * Which journal entries of a step are final. The entries of a round are final
 * when the step recorded the round, and all entries are final when the run of
 * the step ended. Before that, a later attempt can replace them.
 */
export class EngineV2JournalProgress {
	/** The number of rounds that the step recorded. */
	rounds = 0;
	/** Whether the last run of the step ended: it completed, failed or waits. */
	ended = false;

	isFinal(round: number): boolean {
		return this.ended || round < this.rounds;
	}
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
	/** Chat model and memory calls keyed by the id of their journal entry. */
	readonly journalRuns = new Map<string, EngineV2StepRun>();
	/** For each step that sent an event, which of its journal entries are final. */
	readonly journalProgress = new Map<string, EngineV2JournalProgress>();
	/**
	 * The outcomes of spawned steps that no read reported yet. A read reports
	 * the outcome with the input of the call and its source. If no read does,
	 * the outcome goes out as is before the execution ends.
	 */
	readonly heldOutcomes = new Map<string, EngineV2StepOutcome>();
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
