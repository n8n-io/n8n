import {
	NodeConnectionTypes,
	NodeHelpers,
	type IHttpRequestMethods,
	type INode,
	type IWorkflowExecuteAdditionalData,
	type Workflow,
} from 'n8n-workflow';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable } from 'node:stream';

import {
	buildModelUsageNodeContext,
	type ModelUsageResponseInspector,
	type ModelUsageRun,
} from '../../../model-usage-context';

/** The node that sends a request, and its run. */
export interface ModelUsageCaptureTarget {
	workflow: Workflow;
	node: INode;
	additionalData: IWorkflowExecuteAdditionalData;
	modelUsageRun?: ModelUsageRun;
	/** The credential type that the helper authenticates with, when it is known. */
	credentialType?: string;
}

/** The request that a helper sends. */
export interface ModelUsageCaptureRequest {
	url: string;
	method?: IHttpRequestMethods;
	body: unknown;
}

const isFullResponse = (
	value: unknown,
): value is { body: unknown; statusCode: number; headers?: Record<string, unknown> } =>
	typeof value === 'object' && value !== null && 'body' in value && 'statusCode' in value;

/**
 * Set while a captured request is sent. A helper can send through another helper (OAuth signing
 * sends through `request`), and only the outer one shows the call to the module.
 */
const captureInProgress = new AsyncLocalStorage<true>();

/** Runs `fn` and ignores its errors: capture must never fail a request. */
const safely = (fn: () => void) => {
	try {
		fn();
	} catch {}
};

/**
 * Returns true for a language model sub-node. The LangChain capture already records the calls of
 * these nodes, so this capture skips them. `getNodeOutputs` also resolves outputs that an
 * expression defines.
 */
function outputsLanguageModel(workflow: Workflow, node: INode) {
	const description = workflow.nodeTypes.getByNameAndVersion(
		node.type,
		node.typeVersion,
	)?.description;
	if (!description) return false;
	return NodeHelpers.getNodeOutputs(workflow, node, description).some(
		(output) =>
			(typeof output === 'string' ? output : output.type) === NodeConnectionTypes.AiLanguageModel,
	);
}

function startInspection(
	{ workflow, node, additionalData, modelUsageRun, credentialType }: ModelUsageCaptureTarget,
	request: ModelUsageCaptureRequest,
): ModelUsageResponseInspector | undefined {
	try {
		const hooks = additionalData['model-usage'];
		// An evaluation run with mocked model responses makes no real model calls.
		if (!hooks?.inspectRequest || additionalData.evalLlmMockHandler) return undefined;
		const inspector = hooks.inspectRequest({
			context: buildModelUsageNodeContext(workflow, node, additionalData, modelUsageRun),
			url: request.url,
			method: request.method,
			requestBody: request.body,
			credentialTypes: Object.keys(node.credentials ?? {}),
			credentials: node.credentials,
			credentialType,
		});
		// Checked only for model calls, because resolving the outputs can evaluate an expression.
		return inspector && !outputsLanguageModel(workflow, node) ? inspector : undefined;
	} catch {
		// An error here means "do not capture", never "do not send".
		return undefined;
	}
}

/**
 * Sends a node's HTTP request. When the model usage module says that the request is a model call,
 * it gets the response. The context comes from the arguments, not from a scope, because helper
 * calls from a task runner run outside the async context of the node.
 *
 * Known gap: a Code node that calls `fetch` or `axios` directly does not use the request helpers,
 * so its model calls are not seen.
 */
export async function withModelUsageCapture<T>(
	target: ModelUsageCaptureTarget,
	request: ModelUsageCaptureRequest,
	send: () => Promise<T>,
): Promise<T> {
	if (!target.additionalData['model-usage']?.inspectRequest) return await send();
	if (captureInProgress.getStore()) return await send();
	const inspector = startInspection(target, request);
	if (!inspector) return await send();

	const response = await captureInProgress.run(true, send);
	const body = isFullResponse(response) ? response.body : response;
	// A stream is left as it is: a node can read properties of the original stream.
	if (!(body instanceof Readable)) safely(() => inspector.onResponse(body));
	return response;
}
