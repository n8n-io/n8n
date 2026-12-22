import type {
	JsonValue,
	StepExecutionContext,
	StepSlots,
	StepOutputSources,
	SubExecutionResumeCause,
	TriggerOutputs,
	WorkflowDocument,
	WorkflowGraph,
} from '@n8n/engine';

import type { ItemLinks } from './item-links';
import type { SubWorkflowCalls } from './sub-workflow-calls';
import type { DurableWaitExecuteContext } from './v1-adapters';
import type {
	EngineResponse,
	INode,
	INodeCredentials,
	INodeExecutionData,
	INodeParameters,
	INodeType,
	INodeTypes,
	IRunData,
	ISourceData,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	NodeConnectionType,
	Workflow,
	WorkflowExecuteMode,
} from 'n8n-workflow';

/** The v1 identity of a trigger node, kept so expressions can read it back. */
export interface TriggerStepConfig {
	nodeType: string;
	typeVersion: number;
	parameters: INodeParameters;
}

export interface V1NodeStepConfig {
	nodeType: string;
	typeVersion: number;
	parameters: INodeParameters;
	continueOnFail: boolean;
	/** Set when the node has Always Output Data on. Absent otherwise. */
	alwaysOutputData?: true;
	/** Set when the node has Execute Once on. Absent otherwise. */
	executeOnce?: true;
	/** The credential references of the v1 node, kept so a step can resolve them at run time. */
	credentials?: INodeCredentials;
	subNodes?: SubNode[];
}

/**
 * A node connected to its parent over a connection other than `main`, such
 * as a chat model or a tool of an AI Agent. This config gets passed opaquely to the node
 */
export interface SubNode {
	id: string;
	name: string;
	connectionType: NodeConnectionType;
	/** The input slot of that type on the parent node. */
	connectionIndex: number;
	config: V1NodeStepConfig;
}

/**
 * One call of a chat model or memory sub-node, as v1 records it in the run data
 * of the sub-node, without its input. The shim writes it to the journal of the
 * step that made the call, so a read can show the call as v1 does.
 */
export type SubNodeRunJournalEntry = {
	type: 'sub-node-run';
	node: string;
	/** The node that made this call, as one sub-node can serve more than one parent. */
	parentNode: string;
	connectionType: 'ai_languageModel' | 'ai_memory';
	startTime: number;
	executionTime: number;
} & (
	| {
			status: 'success';
			/** A chat model call holds its token usage here. */
			output: JsonValue;
	  }
	| {
			status: 'error';
			/** `details`: what a v1 execution error serializes besides its name and message. */
			error: { name: string; message: string; details: JsonValue };
	  }
);

export interface V1Execution extends Pick<IWorkflowBase, 'nodes' | 'connections'> {
	runData: IRunData;
}

export interface StepData {
	graph: WorkflowGraph;
	/** Completed step outputs, by node id then by iteration. */
	outputsByNode: Record<string, Record<number, StepSlots>>;
	/** Where a loop node's outputs came from, by node id then by iteration; absent for every other step. */
	outputSourcesByNode?: Record<string, Record<number, StepOutputSources>>;
}

export type StepDataLoader = (context: StepExecutionContext) => Promise<StepData>;

/**
 * The facts about an execution that the host needs to build the v1
 * `additionalData` for one of its steps: who runs it, and in which v1 mode.
 */
export interface AdditionalDataContext {
	executionId: string;
	workflowId: string;
	mode: WorkflowExecuteMode;
	userId?: string;
	projectId?: string;
}

/**
 * What the host needs to resolve a sub-workflow a node calls: which workflow,
 * who calls it, and the items the sub-workflow's trigger receives.
 */
export interface SubWorkflowResolveRequest {
	workflowId: string;
	/** The sub-execution's id, minted by the caller, so the trigger runs under it. */
	executionId: string;
	parent: {
		executionId: string;
		workflowId: string;
		mode: WorkflowExecuteMode;
		/** The calling node, named in a policy denial. */
		node: { id: string; name: string; type: string; typeVersion: number };
	};
	context: { userId?: string; projectId?: string };
	items: INodeExecutionData[];
}

/** The sub-execution as the engine starts it. */
export interface SubWorkflowResolveResult {
	workflowId: string;
	graph: WorkflowGraph;
	workflow: WorkflowDocument;
	triggerOutputs: TriggerOutputs | null;
	/** The sub-execution's own deadline, ISO-8601, from its workflow's settings. `null` means none. */
	deadline?: string | null;
	/**
	 * Whether a failure of the sub-execution resolves an error workflow. The
	 * host decides, because the engine does not read the workflow settings.
	 */
	resolveErrorWorkflowOnFailure: boolean;
}

/** The options of `executeWorkflow` that the shim reads. */
export interface CallOptions {
	doNotWaitToFinish?: boolean;
	returnLastRunOnly?: boolean;
}

export type SubWorkflowResolver = (
	request: SubWorkflowResolveRequest,
) => Promise<SubWorkflowResolveResult>;

export interface V1StepExecutorDeps {
	nodeTypes: INodeTypes;
	additionalDataFactory: (
		context: AdditionalDataContext,
	) => Promise<IWorkflowExecuteAdditionalData>;
	loadStepData: StepDataLoader;
	/**
	 * Mints the token that `$execution.resumeUrl` and `$execution.resumeFormUrl`
	 * carry. The host supplies it because the host holds the resume secret.
	 * Without it, the URLs carry a random token that the engine cannot verify.
	 */
	resumeToken?: (context: { executionId: string }) => string;
	/** Resolves the sub-workflow a node calls. */
	resolveSubWorkflow: SubWorkflowResolver;
	/**
	 * Mints the token of a resume URL that a node builds with
	 * `getSignedResumeUrl`. `binding` is the path and query of the URL without
	 * the token. Without it, `getSignedResumeUrl` throws.
	 */
	stepBoundResumeToken?: (context: { stepId: string; binding: string }) => string;
	/**
	 * Mints the reference that `getApprovalCallbackReference` returns for an
	 * approval button. Without it, `getApprovalCallbackReference` throws.
	 */
	approvalCallback?: (context: { stepId: string; decision: 'a' | 'd' }) => string;
}

export type StepResumeMinters = Pick<
	V1StepExecutorDeps,
	'stepBoundResumeToken' | 'approvalCallback'
>;

export type ExecutableNodeType = INodeType & { execute: NonNullable<INodeType['execute']> };

export type NodeRunResult = { ok: true; value: unknown } | { ok: false; error: unknown };

export interface CreateExecuteContextParams {
	node: INode;
	workflow: Workflow;
	execution: V1Execution;
	source: Array<ISourceData | null>;
	additionalData: IWorkflowExecuteAdditionalData;
	itemsByConnection: INodeExecutionData[][];
	/** The links `itemLinks` made for `itemsByConnection`. */
	itemLinks: ItemLinks;
	stepContext: StepExecutionContext;
	resumeToken?: string;
	subWorkflowCalls: SubWorkflowCalls;
	subExecutionResume?: SubExecutionResumeCause;
	resumeMinters?: StepResumeMinters;
}

export interface RunNodeParams {
	nodeType: ExecutableNodeType;
	context: DurableWaitExecuteContext;
	stepConfig: V1NodeStepConfig;
	response?: EngineResponse;
}

export type V1Action = EngineResponse['actionResponses'][number]['action'];

/** What the expressions of a node see, and the items it runs on. */
export interface ExpressionContext {
	execution: V1Execution;
	source: Array<ISourceData | null>;
	items: INodeExecutionData[][];
	links: ItemLinks;
}
