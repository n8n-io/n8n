import type {
	IConnections,
	INodeExecutionData,
	WorkflowExecuteMode,
	WorkflowExecutionSource,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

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

/**
 * The nodes of a workflow that take part in an agent run. A sub-node, such as
 * a tool, connects to its parent node by a connection that is not `main`.
 */
export interface EngineV2AgentNodes {
	/** The nodes that connect to a parent node, such as tools and chat models. */
	subNodes: ReadonlySet<string>;
	/** The nodes that sub-nodes connect to, such as agents. */
	parents: ReadonlySet<string>;
}

/** The connection type of each connection comes from the workflow. */
export function toAgentNodes(connections: IConnections): EngineV2AgentNodes {
	const subNodes = new Set<string>();
	const parents = new Set<string>();
	for (const [source, byType] of Object.entries(connections)) {
		for (const [connectionType, outputs] of Object.entries(byType)) {
			if (connectionType === NodeConnectionTypes.Main) continue;
			for (const connection of (outputs ?? []).flat()) {
				if (!connection) continue;
				subNodes.add(source);
				parents.add(connection.node);
			}
		}
	}
	return { subNodes, parents };
}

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
		readonly agentNodes: EngineV2AgentNodes = { subNodes: new Set(), parents: new Set() },
	) {}
}
