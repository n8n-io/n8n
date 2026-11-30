import type { ExecutionSecurityContext } from '@n8n/engine';
import type { ExecutionSecurityContextV2, LivePushWorkflowNodeV2 } from '@n8n/hooks-api';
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
	/** When the last lifecycle event for this execution arrived. */
	lastSeenAt = Date.now();
	/** Serializes async Control Plane push hooks per execution to preserve frame order. */
	relayQueue: Promise<void> = Promise.resolve();
	/** Count of in-flight async relay tasks queued for this session. */
	pendingAsyncTasks = 0;
	/** True once the session is removed from the registry (released or evicted). */
	released = false;
	/** True when `executionFinished` is draining already-queued frames before closing. */
	terminating = false;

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
		/** Host execution mode, kept after `start` is cleared for push hooks. */
		readonly mode: WorkflowExecuteMode = start?.mode ?? 'manual',
		/** Sealed execution security context propagated from admission. */
		readonly securityContext?: ExecutionSecurityContext | ExecutionSecurityContextV2,
		/** Workflow settings needed by Control Plane push hooks (e.g. redaction policy). */
		readonly workflowSettings?: Record<string, unknown>,
		/** Workflow node metadata needed by Control Plane push hooks. */
		readonly workflowNodes?: readonly LivePushWorkflowNodeV2[],
	) {}
}
