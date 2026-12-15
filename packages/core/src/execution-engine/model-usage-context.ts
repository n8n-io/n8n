import type {
	IHttpRequestMethods,
	INode,
	INodeCredentials,
	IRunExecutionData,
	IWorkflowExecuteAdditionalData,
	ModelUsageNodeContext,
	Workflow,
	WorkflowExecuteMode,
} from 'n8n-workflow';

/** What a node's run adds to the context of its model calls. */
export interface ModelUsageRun {
	runExecutionData?: IRunExecutionData | null;
	mode?: WorkflowExecuteMode;
}

/** The context of a model call that a node makes: its workflow, execution, node, project and user. */
export function buildModelUsageNodeContext(
	workflow: Workflow,
	node: INode,
	additionalData: IWorkflowExecuteAdditionalData,
	{ runExecutionData, mode }: ModelUsageRun = {},
): ModelUsageNodeContext {
	return {
		callerType: 'node',
		workflowId: workflow.id,
		executionId: additionalData.executionId,
		// A sub-workflow reports the mode of the run that started it.
		executionMode: additionalData.rootExecutionMode ?? mode,
		nodeName: node.name,
		nodeType: node.type,
		projectId: additionalData.projectId,
		// Workers do not get the user in additionalData; manual runs keep it in the run data.
		userId: additionalData.userId ?? runExecutionData?.manualData?.userId,
	};
}

/** A request that a node sends through the request helpers. */
export interface ModelUsageRequest {
	/** Who sends the request: the workflow, execution, node, project and user. */
	context: ModelUsageNodeContext;
	/** The full URL. Some providers name the model only in the URL. */
	url: string;
	method?: IHttpRequestMethods;
	/** The request body as the node gave it. */
	requestBody: unknown;
	/** The credential types of the node. A provider credential names the provider. */
	credentialTypes: string[];
	/** The credential slots of the node, to record which credential pays for the call. */
	credentials?: INodeCredentials;
	/** The credential type that the helper authenticates with, when it is known. */
	credentialType?: string;
}

/**
 * Reads the response of one model call. The request helpers ignore its errors, so a failing
 * inspector never fails a request. It runs on each chunk of a stream, so it must be fast.
 */
export interface ModelUsageResponseInspector {
	/** A whole response body: parsed JSON, a string or a Buffer. */
	onResponse(body: unknown): void;
	/** Whether to read a streamed response with this content type. Other streams stay as they are. */
	readsStream(contentType: string): boolean;
	/** One chunk of a streamed response, as the node gets it. */
	onStreamChunk(chunk: Buffer): void;
	/** The streamed response ended. */
	onStreamEnd(): void;
}

/**
 * Hooks of the model usage module on `additionalData['model-usage']`. Core does not read model
 * calls: it only asks the module which requests to show it, and passes their responses on.
 */
export interface ModelUsageHooks {
	/** Returns an inspector for a request that is a model call, else `undefined`. */
	inspectRequest?(request: ModelUsageRequest): ModelUsageResponseInspector | undefined;
}
