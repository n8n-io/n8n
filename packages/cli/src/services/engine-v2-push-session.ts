import type { JsonValue } from '@n8n/engine';
import { isV1Action, toToolSource } from '@n8n/node-engine-compatibility';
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
	/**
	 * The node and the run index of this run in the editor. The calls of the
	 * run show under it.
	 */
	nodeRun?: ParentRun;
	/** The call of a tool step, if the event of its start carried it. */
	action?: V1Action;
	/** The source of the run. TODO(CAT-4265): add input lineage for graph steps. */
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
	private sequenceNumber = 0;
	/** Next `ITaskData.executionIndex` to hand out. */
	private nextExecutionIndex = 0;
	/** Step runs keyed by the engine's step id. */
	readonly steps = new Map<string, EngineV2StepRun>();
	/** The number of opened runs of each sub-node: tool calls, chat model and memory calls. */
	private readonly subNodeRuns = new Map<string, number>();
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

	nextSequenceNumber(): number {
		return this.sequenceNumber++;
	}

	/** A run that no step tracks, such as the trigger's run. */
	openRun(startTime: number): EngineV2StepRun {
		return new EngineV2StepRun(this.nextExecutionIndex++, startTime);
	}

	/**
	 * A run of a tool call, under its sub-node and the run of the agent that
	 * called it. `undefined` when the start carries no tool call, or when the
	 * agent's run is not known.
	 */
	openToolCallRun(step: {
		stepId: string;
		at: string;
		actionContext?: JsonValue;
		spawnedBy?: { stepId: string };
	}): EngineV2StepRun | undefined {
		const action = isV1Action(step.actionContext) ? step.actionContext : undefined;
		const parent = step.spawnedBy && this.steps.get(step.spawnedBy.stepId)?.nodeRun;
		if (!action || !parent) return undefined;

		const source = toToolSource(parent, action, this.subNodeRuns);
		const run = this.openSubNodeRun(action.nodeName, Date.parse(step.at), source);
		run.action = action;
		this.steps.set(step.stepId, run);
		return run;
	}

	/** A run of a graph step, or of a tool step whose call is not known. */
	openStepRun(
		step: { stepId: string; nodeName: string; iteration: number },
		startTime: number,
	): EngineV2StepRun {
		const run = this.openRun(startTime);
		run.nodeRun = { name: step.nodeName, run: step.iteration };
		this.steps.set(step.stepId, run);
		return run;
	}

	/**
	 * A run of a sub-node. Its run index is the number of runs of the sub-node
	 * that opened before it.
	 *
	 * Accepted risk: the editor adds runs in the order that they report, not in
	 * the order that they open. An agent can use a different agent as a tool. If
	 * parallel runs of that tool end in a different order, the live logs show
	 * their model, memory and tool calls under the wrong run.
	 *
	 * We accept this for now, because only the live logs are affected: the
	 * editor replaces them with the saved execution at the end. If the editor
	 * cannot load a saved execution, the wrong order stays. CET-1582 tracks the
	 * fix.
	 */
	openSubNodeRun(subNode: string, startTime: number, source: ISourceData): EngineV2StepRun {
		const run = this.openRun(startTime);
		const index = this.subNodeRuns.get(subNode) ?? 0;
		this.subNodeRuns.set(subNode, index + 1);
		run.nodeRun = { name: subNode, run: index };
		run.source = [source];
		return run;
	}
}
