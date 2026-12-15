import {
	NodeConnectionTypes,
	NodeHelpers,
	type IHttpRequestMethods,
	type INode,
	type IWorkflowExecuteAdditionalData,
	type Workflow,
} from 'n8n-workflow';
import { AsyncLocalStorage } from 'node:async_hooks';
import { pipeline, Readable, Transform } from 'node:stream';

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

/**
 * The full URL of a request. A relative URL is joined to the base URL, as axios does, because
 * declarative nodes send the path and the base URL apart.
 */
export function requestUrl(url = '', baseURL?: string) {
	if (!baseURL || /^[a-z][a-z\d+\-.]*:\/\//i.test(url)) return url;
	if (!url) return baseURL;
	return `${baseURL.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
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

const contentTypeOf = (headers: Record<string, unknown> | undefined) => {
	const contentType = headers?.['content-type'];
	return typeof contentType === 'string' ? contentType : undefined;
};

/** Whether the inspector reads a stream of this content type. An error means "no". */
const readsStream = (inspector: ModelUsageResponseInspector, contentType: string | undefined) => {
	if (!contentType) return false;
	try {
		return inspector.readsStream(contentType);
	} catch {
		return false;
	}
};

/** Passes the stream on unchanged and hands each chunk to the inspector. Keeps no data. */
function tap(source: Readable, inspector: ModelUsageResponseInspector) {
	const observer = new Transform({
		transform(chunk: Buffer | string, _encoding, done) {
			safely(() => inspector.onStreamChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
			done(null, chunk);
		},
		flush(done) {
			safely(() => inspector.onStreamEnd());
			done();
		},
	});
	// `pipeline` passes an error of the source on to the consumer. `pipe` would leave it waiting.
	return pipeline(source, observer, () => {});
}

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
	if (isFullResponse(response) && response.body instanceof Readable) {
		// Only the streams that the inspector asks for are tapped. Others, such as audio or an
		// image, keep their original object, because a node can read its properties.
		if (readsStream(inspector, contentTypeOf(response.headers))) {
			response.body = tap(response.body, inspector);
		}
		return response;
	}
	// A bare stream has no content type, so it is left as it is.
	if (!(response instanceof Readable)) {
		safely(() => inspector.onResponse(isFullResponse(response) ? response.body : response));
	}
	return response;
}
