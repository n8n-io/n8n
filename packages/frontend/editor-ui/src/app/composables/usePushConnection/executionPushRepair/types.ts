import type { Ref } from 'vue';
import type { IConnections, IRunData, ITaskData, ITaskStartedData } from 'n8n-workflow';
import type { RunInFlight } from '@/app/composables/useExecutingNode';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import type { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';

export type ExecutionPushRepairTrigger = 'reconnect' | 'sequence_gap' | 'child_started' | 'silence';

export type WorkflowExecutionState = ReturnType<typeof useWorkflowExecutionStateStore>;

export type StartedRun = Pick<ITaskStartedData, 'executionIndex' | 'startTime'>;

export type ExecutionPushRepairInput = {
	/** Runs in flight before the fetch. */
	rememberedRuns: RunInFlight[];
	/** Runs in flight now. */
	runsInFlight: RunInFlight[];
	liveRunData: IRunData;
	fetchedRunData: IRunData;
	/** Start data of each run from `nodeExecuteBefore`, by node name. */
	startedRuns: Readonly<Record<string, readonly StartedRun[]>>;
};

export type ExecutionPushRepairTask = {
	nodeName: string;
	task: ITaskData;
};

export type ExecutionPushRepairPlan = {
	runsToStop: RunInFlight[];
	tasksToWrite: ExecutionPushRepairTask[];
};

export type ExecutionPushRepairOptions = {
	workflowDocumentStore: Readonly<Ref<WorkflowDocumentStore>>;
	/** Ends the tracked run when the server does not know it or reports a final status. */
	settle: (
		executionState: WorkflowExecutionState,
		execution: IExecutionResponse | undefined,
	) => void;
};

export type ApplyRepairPlanOptions = {
	executionId: string;
	executionState: WorkflowExecutionState;
	rememberedRuns: RunInFlight[];
	/** The runs that the server reports, by node name. */
	fetchedRunData: IRunData;
};

export type SequenceMark = {
	executionId: string;
	sequenceNumber: number;
};

export type RunningParentOptions = {
	connectionsByDestination: IConnections;
	nodeName: string;
	isNodeExecuting: (nodeName: string) => boolean;
};

export type ExecutionPushSilenceTimerOptions = {
	/** The run to watch, or `undefined` when no run needs the timer. */
	getExecutionId: () => string | undefined;
	onSilence: () => void;
};
