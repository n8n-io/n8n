import type {
	ExecutionError,
	IDestinationNode,
	IExecuteContextData,
	IExecuteData,
	IExecutionContext,
	IPinData,
	IRedactedErrorInfo,
	IRunData,
	ITaskMetadata,
	IWaitingForExecution,
	IWaitingForExecutionSource,
	IWorkflowExecutionDataProcess,
	RelatedAgentRun,
	RelatedExecution,
	StartNodeData,
	WorkflowExecuteMode,
} from '..';
import type { FailedBeforeStartMarker } from '../execution-blocked-reason';
import type { IRunExecutionDataV0 } from './run-execution-data.v0';
import type { SubWorkflowOutputPolicy } from '../sub-workflow-output';

export interface RedactionInfo {
	isRedacted: boolean;
	reason: string;
	canReveal: boolean;
	/**
	 * With the `credential_inaccessible` reason: the credentials the viewer cannot
	 * use, so the editor can point to where access is granted.
	 */
	credentialIds?: string[];
	/**
	 * True when the info is synthesized from live push markers before the
	 * authoritative executionFinished metadata arrives. `canReveal` is a
	 * pessimistic guess while this is set.
	 */
	provisional?: boolean;
	/**
	 * True when workflow redaction rules replaced some values with `[redacted]`.
	 * The rest of the data is real, so `isRedacted` stays false.
	 */
	partial?: boolean;
}

// DIFF: switches startData.destinationNode to a structured object, rather than just the name of the string.
export interface IRunExecutionDataV1 {
	version: 1;
	startData?: {
		/** Trigger selected for this execution. Null means it starts without a trigger. */
		triggerNodeType?: string | null;
		startNodes?: StartNodeData[];
		destinationNode?: IDestinationNode;
		originalDestinationNode?: IDestinationNode;
		runNodeFilter?: string[];
	};
	resultData: {
		error?: ExecutionError;
		/**
		 * When present, indicates `error` was redacted.
		 * Contains only non-PII technical metadata from the original error.
		 */
		redactedError?: IRedactedErrorInfo;
		runData: IRunData;
		pinData?: IPinData;
		lastNodeExecuted?: string;
		metadata?: Record<string, string>;
		/** Set when the run stopped before its first node. Holds the reason. */
		failedBeforeStart?: FailedBeforeStartMarker;
	};
	executionData?: {
		contextData: IExecuteContextData;
		runtimeData?: IExecutionContext;
		nodeExecutionStack: IExecuteData[];
		metadata: {
			// node-name: metadata by runIndex
			[key: string]: ITaskMetadata[];
		};
		waitingExecution: IWaitingForExecution;
		waitingExecutionSource: IWaitingForExecutionSource | null;
	};
	parentExecution?: RelatedExecution;
	/** Binary IDs that an authorized caller passed into this execution. */
	binaryDataAccess?: string[];
	/** Keep the caller's output policy when a child execution resumes. */
	subWorkflowOutput?: SubWorkflowOutputPolicy;
	/** Keep the mode of the top-level execution when a child execution resumes. */
	rootExecutionMode?: WorkflowExecuteMode;
	/** Suspended agent tool call to resume once this execution finishes. */
	parentAgentRun?: RelatedAgentRun;
	/**
	 * Random token used to validate waiting webhook/form requests.
	 * Generated when execution starts. Presence signals validation is required.
	 */
	resumeToken?: string;
	waitTill?: Date;
	/**
	 * Why the execution is waiting, when the last node did not pause it itself.
	 * Absent: the head of `nodeExecutionStack` already executed and was pushed
	 * back (Wait node, Form, send-and-wait), so resume disables it to pass its
	 * input through and pops its duplicate runData entry. 'suspended': the
	 * engine parked the run at a node boundary, so the head has not executed yet
	 * and must run normally. The WaitTracker ignores this field and resumes
	 * every due waiting execution; the resume endpoints refuse a suspended one.
	 */
	waitReason?: 'suspended';
	pushRef?: string;
	/** The user who owns `pushRef`, used only to route push messages on resume. */
	pushRefUserId?: string;

	/** Data needed for a worker to run a manual execution. */
	manualData?: Pick<
		IWorkflowExecutionDataProcess,
		| 'dirtyNodeNames'
		| 'triggerToStartFrom'
		| 'userId'
		| 'evaluationRunId'
		| 'source'
		| 'suppressErrorWorkflow'
		// A run of a single tool node carries the agent request that supplies the
		// tool's arguments. Without it a worker runs the tool on empty arguments.
		| 'agentRequest'
	>;

	/** Metadata about whether and how this execution's data was redacted. */
	redactionInfo?: RedactionInfo;
}

export function runExecutionDataV0ToV1(data: IRunExecutionDataV0): IRunExecutionDataV1 {
	const destinationNodeV0 = data.startData?.destinationNode;
	const originalDestinationNodeV0 = data.startData?.originalDestinationNode;

	return {
		...data,
		version: 1,
		startData: {
			...data.startData,
			destinationNode: destinationNodeV0
				? {
						nodeName: destinationNodeV0,
						mode: 'inclusive',
					}
				: undefined,
			originalDestinationNode: originalDestinationNodeV0
				? {
						nodeName: originalDestinationNodeV0,
						mode: 'inclusive',
					}
				: undefined,
		},
	};
}
