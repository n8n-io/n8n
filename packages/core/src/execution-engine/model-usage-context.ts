import type {
	IHttpRequestMethods,
	INode,
	INodeCredentials,
	IRunExecutionData,
	IWorkflowExecuteAdditionalData,
	ModelUsageNodeContext,
	ModelUsageNodeSink,
	Workflow,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { AsyncLocalStorage } from 'node:async_hooks';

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
	/**
	 * The full URL, without login details and without the query string. Some providers name the
	 * model only in the URL.
	 */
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
 *
 * It gets only successful responses from the provider. A failed request, an error status that the
 * node asked to get, an answer of an eval mock or a request guard, or a language model sub-node
 * gets no call, so the inspector must hold no shared state before a response.
 */
export interface ModelUsageResponseInspector {
	/** A whole response body: parsed JSON, a string or a Buffer. */
	onResponse(body: unknown): void;
	/** Whether to read a streamed response with this content type. Other streams stay as they are. */
	readsStream(contentType: string): boolean;
	/** One chunk of a streamed response, as the node reads it. */
	onStreamChunk(chunk: Buffer): void;
	/**
	 * The streamed response ended. Called once, after the last chunk. `complete` is true when the
	 * node read the whole response, and false when the stream stopped early: an error, or the node
	 * stopped reading. A stream that the node never reads and never closes does not end.
	 */
	onStreamEnd(complete: boolean): void;
}

/**
 * Hooks of the model usage module on `additionalData['model-usage']`. Core does not read model
 * calls: it only asks the module which requests to show it, and passes their responses on.
 */
export interface ModelUsageHooks {
	/** Returns an inspector for a request that is a model call, else `undefined`. */
	inspectRequest?(request: ModelUsageRequest): ModelUsageResponseInspector | undefined;
	/** Takes the model calls that model nodes report themselves, such as LangChain nodes. */
	sink?: ModelUsageNodeSink;
}

/** The model call that a request helper sends in this async context. */
interface CapturedCall {
	/** False once the request settled. Later code in the same context makes new calls. */
	active: boolean;
	/** An eval mock or a request guard answered the request in place of the provider. */
	simulated: boolean;
}

const capturedCall = new AsyncLocalStorage<CapturedCall>();

/**
 * Whether a captured model call is sent in this async context. A helper can send through another
 * helper (OAuth signing sends through `request`), and only the outer one captures the call.
 */
export function isSendingCapturedCall(): boolean {
	return capturedCall.getStore()?.active === true;
}

/** Sends a captured model call, and tells whether a mock or a guard answered it. */
export async function sendCapturedCall<T>(
	send: () => Promise<T>,
): Promise<{ response: T; simulated: boolean }> {
	const call: CapturedCall = { active: true, simulated: false };
	try {
		const response = await capturedCall.run(call, send);
		return { response, simulated: call.simulated };
	} finally {
		// A listener of the response stream runs in this context too, and its requests are new calls.
		call.active = false;
	}
}

/** Marks the captured call of this async context as answered in place of the provider. */
export function markSimulatedResponse(): void {
	const call = capturedCall.getStore();
	if (call?.active) call.simulated = true;
}
