import {
	NodeConnectionTypes,
	NodeHelpers,
	type IAllExecuteFunctions,
	type IHttpRequestMethods,
	type IHttpRequestOptions,
	type INode,
	type IRequestOptions,
	type IWorkflowExecuteAdditionalData,
	type RequestHelperFunctions,
	type Workflow,
} from 'n8n-workflow';
import { Readable } from 'node:stream';

import { normalizeLegacyRequest } from '../../../eval-mock-helpers';
import {
	buildModelUsageNodeContext,
	isSendingCapturedCall,
	sendCapturedCall,
	type ModelUsageResponseInspector,
	type ModelUsageRun,
} from '../../../model-usage-context';
import { toHttpRequestOptions, toLegacyRequestOptions } from './request-target';

/** The node that sends requests through the helpers, and its run. */
interface RequestSender {
	workflow: Workflow;
	node: INode;
	additionalData: IWorkflowExecuteAdditionalData;
	run?: ModelUsageRun;
}

/** What the model usage module needs to know of a request. */
interface RequestDescription {
	url: string;
	method?: IHttpRequestMethods;
	body: unknown;
	/**
	 * The node gets an error status as a normal response, but not the status itself. Then an
	 * error body cannot be told from a model call, so the request is not captured.
	 */
	hidesErrorStatus: boolean;
}

const ignoresStatusErrors = (option: IHttpRequestOptions['ignoreHttpStatusErrors']) =>
	option === true || (typeof option === 'object' && option.ignore);

const URL_SCHEME = /^([a-z][a-z\d+\-.]*:)?\/\//i;

/**
 * The full URL of a request, without login details and without the query string, because both
 * can hold an API key. A relative URL is joined to the base URL as axios does: declarative nodes
 * send the path and the base URL apart.
 */
export function requestUrl(url = '', baseURL?: string) {
	// A Code node can pass a URL object where the type says string.
	const path = String(url);
	let full = path;
	if (baseURL && !URL_SCHEME.test(path)) {
		full = path ? `${String(baseURL).replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}` : baseURL;
	}
	return String(full)
		.split(/[?#]/, 1)[0]
		.replace(/^([a-z][a-z\d+\-.]*:)?\/\/[^/]*@/i, '$1//');
}

const describeHttpRequest = ({
	url,
	baseURL,
	method,
	body,
	ignoreHttpStatusErrors,
	returnFullResponse,
}: IHttpRequestOptions): RequestDescription => ({
	url: requestUrl(url, baseURL),
	method,
	body,
	hidesErrorStatus: ignoresStatusErrors(ignoreHttpStatusErrors) && !returnFullResponse,
});

function describeLegacyRequest(
	// oxlint-disable-next-line typescript/no-deprecated
	uriOrObject: string | IRequestOptions,
	// oxlint-disable-next-line typescript/no-deprecated
	options?: IRequestOptions,
): RequestDescription {
	const { url, method, body, ignoreHttpStatusErrors } = normalizeLegacyRequest(
		uriOrObject,
		options,
	);
	const { baseURL, resolveWithFullResponse } =
		typeof uriOrObject === 'string' ? (options ?? {}) : uriOrObject;
	return {
		url: requestUrl(url, baseURL),
		method,
		body,
		hidesErrorStatus: ignoresStatusErrors(ignoreHttpStatusErrors) && !resolveWithFullResponse,
	};
}

/** A full response of the helpers. A parsed body that has `body` and `statusCode` fields is not. */
const isFullResponse = (
	value: unknown,
): value is { body: unknown; statusCode: number; headers?: Record<string, unknown> } =>
	typeof value === 'object' &&
	value !== null &&
	'body' in value &&
	'statusCode' in value &&
	'headers' in value;

/** Runs `fn` and ignores its errors, because capture must never fail a request. */
const safely = (fn: () => void) => {
	try {
		fn();
	} catch {}
};

const readsStreamOf = (
	inspector: ModelUsageResponseInspector,
	headers: Record<string, unknown> | undefined,
) => {
	const contentType = headers?.['content-type'];
	if (typeof contentType !== 'string') return false;
	try {
		return inspector.readsStream(contentType);
	} catch {
		return false;
	}
};

/**
 * Shows each chunk that the node reads from the stream to the inspector. The stream stays the
 * same object, so that the node keeps its fields, such as the file name of an `IncomingMessage`.
 * Wrapping `emit` sees every chunk that the node reads, also the chunks that arrived with the
 * headers, before the response got here.
 */
function observeStream(stream: Readable, inspector: ModelUsageResponseInspector) {
	let ended = false;
	const end = (complete: boolean) => {
		if (ended) return;
		ended = true;
		safely(() => inspector.onStreamEnd(complete));
	};
	const emit = stream.emit;
	stream.emit = function (this: Readable, event: string | symbol, ...args: unknown[]) {
		const [chunk] = args;
		if (event === 'data' && Buffer.isBuffer(chunk)) {
			safely(() => inspector.onStreamChunk(chunk));
		} else if (event === 'data' && typeof chunk === 'string') {
			safely(() => inspector.onStreamChunk(Buffer.from(chunk, this.readableEncoding ?? 'utf8')));
		} else if (event === 'end') {
			end(true);
		} else if (event === 'close') {
			// After 'end' this does nothing. Without it, the stream stopped early.
			end(false);
		}
		return emit.call(this, event, ...args);
	} as Readable['emit'];
}

function showResponse(response: unknown, inspector: ModelUsageResponseInspector) {
	if (response instanceof Readable) return; // A bare stream has no content type to choose by.
	if (!isFullResponse(response)) return inspector.onResponse(response);
	// An error status that the node asked to get ("never error") is no model call.
	if (Number(response.statusCode) >= 400) return;
	const { body } = response;
	if (!(body instanceof Readable)) return inspector.onResponse(body);
	if (!body.readableObjectMode && readsStreamOf(inspector, response.headers)) {
		observeStream(body, inspector);
	}
}

/**
 * Whether the node is a language model sub-node. The LangChain capture records its calls, so
 * this capture skips them. `getNodeOutputs` also resolves outputs that an expression defines.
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
	{ workflow, node, additionalData, run }: RequestSender,
	describeRequest: () => RequestDescription,
	credentialType: string | undefined,
): ModelUsageResponseInspector | undefined {
	try {
		const inspectRequest = additionalData['model-usage']?.inspectRequest;
		if (!inspectRequest) return undefined;
		const request = describeRequest();
		if (request.hidesErrorStatus) return undefined;
		const inspector = inspectRequest({
			context: buildModelUsageNodeContext(workflow, node, additionalData, run),
			url: request.url,
			method: request.method,
			requestBody: request.body,
			credentialTypes: Object.keys(node.credentials ?? {}),
			credentials: node.credentials,
			credentialType,
		});
		// Checked last, because resolving the outputs can evaluate an expression.
		return inspector && !outputsLanguageModel(workflow, node) ? inspector : undefined;
	} catch {
		return undefined; // A capture error skips the capture, never the request.
	}
}

/**
 * Sends a request of a node, and shows the response of a model call to the model usage module.
 * The request is read only for the module. The node and run come from the arguments, not from a
 * scope, because helper calls from a task runner run outside the async context of the node.
 */
export async function withModelUsageCapture<T>(
	sender: RequestSender,
	describeRequest: () => RequestDescription,
	send: () => Promise<T>,
	credentialType?: string,
): Promise<T> {
	if (isSendingCapturedCall()) return await send();
	const inspector = startInspection(sender, describeRequest, credentialType);
	if (!inspector) return await send();

	const { response, simulated } = await sendCapturedCall(send);
	if (!simulated) safely(() => showResponse(response, inspector));
	return response;
}

/**
 * Adds the model usage capture to the request helpers of a node. The factory calls it only when
 * the model usage module set its hook, so without the module the helpers stay as they are.
 *
 * These six helpers are the ones that send. Pagination sends through them. Known gap: a Code node
 * that calls `fetch` or `axios` directly does not use the helpers, so its model calls are not seen.
 */
export function addModelUsageCapture(
	helpers: RequestHelperFunctions,
	sender: RequestSender,
): RequestHelperFunctions {
	const {
		httpRequest,
		httpRequestWithAuthentication,
		// oxlint-disable-next-line typescript/no-deprecated -- The legacy helpers stay for existing nodes.
		request,
		// oxlint-disable-next-line typescript/no-deprecated
		requestWithAuthentication,
		// oxlint-disable-next-line typescript/no-deprecated
		requestOAuth1,
		// oxlint-disable-next-line typescript/no-deprecated
		requestOAuth2,
	} = helpers;
	return {
		...helpers,
		httpRequest: async (requestOptions) =>
			await withModelUsageCapture(
				sender,
				() => describeHttpRequest(toHttpRequestOptions(requestOptions)),
				async () => await httpRequest(requestOptions),
			),
		async httpRequestWithAuthentication(
			this: IAllExecuteFunctions,
			credentialsType,
			requestOptions,
			additionalCredentialOptions,
		) {
			return await withModelUsageCapture(
				sender,
				() => describeHttpRequest(toHttpRequestOptions(requestOptions)),
				async () =>
					await httpRequestWithAuthentication.call(
						this,
						credentialsType,
						requestOptions,
						additionalCredentialOptions,
					),
				credentialsType,
			);
		},
		// oxlint-disable-next-line typescript/no-deprecated -- Keep this helper for existing node implementations.
		request: async (uriOrObject, options) =>
			await withModelUsageCapture(
				sender,
				() =>
					describeLegacyRequest(
						typeof uriOrObject === 'string' ? uriOrObject : toLegacyRequestOptions(uriOrObject),
						options && toLegacyRequestOptions(options),
					),
				// oxlint-disable-next-line typescript/no-deprecated
				async () => await request(uriOrObject, options),
			),
		// oxlint-disable-next-line typescript/no-deprecated -- Keep this helper for existing node implementations.
		async requestWithAuthentication(
			this: IAllExecuteFunctions,
			credentialsType,
			requestOptions,
			additionalCredentialOptions,
			itemIndex,
		) {
			return await withModelUsageCapture(
				sender,
				() => describeLegacyRequest(toLegacyRequestOptions(requestOptions)),
				async () =>
					// oxlint-disable-next-line typescript/no-deprecated
					await requestWithAuthentication.call(
						this,
						credentialsType,
						requestOptions,
						additionalCredentialOptions,
						itemIndex,
					),
				credentialsType,
			);
		},
		// oxlint-disable-next-line typescript/no-deprecated -- Keep this helper for existing node implementations.
		async requestOAuth1(this: IAllExecuteFunctions, credentialsType, requestOptions) {
			return await withModelUsageCapture(
				sender,
				() => describeLegacyRequest(toLegacyRequestOptions(requestOptions)),
				// oxlint-disable-next-line typescript/no-deprecated
				async () => await requestOAuth1.call(this, credentialsType, requestOptions),
				credentialsType,
			);
		},
		// oxlint-disable-next-line typescript/no-deprecated -- Keep this helper for existing node implementations.
		async requestOAuth2(
			this: IAllExecuteFunctions,
			credentialsType,
			requestOptions,
			oAuth2Options,
		) {
			return await withModelUsageCapture(
				sender,
				() => describeLegacyRequest(toLegacyRequestOptions(requestOptions)),
				async () =>
					// oxlint-disable-next-line typescript/no-deprecated
					await requestOAuth2.call(this, credentialsType, requestOptions, oAuth2Options),
				credentialsType,
			);
		},
	};
}
