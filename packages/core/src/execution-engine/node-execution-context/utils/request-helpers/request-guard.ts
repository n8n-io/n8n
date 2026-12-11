import type {
	IHttpRequestOptions,
	INode,
	IRequestOptions,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';

import type { EvalLlmMockHandler, GuardedRequest, NodeRequestGuard } from '@/execution-engine';
import { callEvalMockHandler, normalizeLegacyRequest } from '@/execution-engine/eval-mock-helpers';

let defaultGuard: NodeRequestGuard | undefined;

/**
 * Sets the guard of an execution that has none. An eval instance with simulated services
 * sets it, so that a node request cannot reach the network by a path that has no guard.
 * It is never set in a normal instance.
 */
export function setDefaultNodeRequestGuard(guard: NodeRequestGuard | undefined): void {
	defaultGuard = guard;
}

/**
 * Asks the guard of this execution to answer a request that is about to be sent.
 * Returns `undefined` when there is no guard, or when the guard leaves the request to the network.
 * The answer is in `value`, because the answer to a request with an empty body is `undefined` too.
 */
export async function answerWithRequestGuard(
	additionalData: IWorkflowExecuteAdditionalData | undefined,
	node: INode | undefined,
	request: GuardedRequest,
): Promise<{ value: unknown } | undefined> {
	const guard = additionalData?.nodeRequestGuard ?? defaultGuard;
	if (!guard || !node) return undefined;
	let answered = false;
	const answer: EvalLlmMockHandler = async (options, guardedNode) => {
		const response = await guard(options, guardedNode, request);
		answered = response !== undefined;
		return response;
	};
	const value =
		request.library === 'axios'
			? await callEvalMockHandler(answer, request.options, node, request.options.returnFullResponse)
			: await callEvalMockHandler(
					answer,
					withLegacyFields(normalizeLegacyRequest(request.options), request.options),
					node,
					request.options.resolveWithFullResponse,
					'legacy',
				);
	return answered ? { value } : undefined;
}

// `normalizeLegacyRequest` leaves out two fields that the guard needs: `auth`, to replay a
// read with the same credential, and the form of the answer. A node that asks for a stream
// (`useStream`) reads the body as one, so the answer must come back as a stream.
function withLegacyFields(
	normalized: IHttpRequestOptions,
	// oxlint-disable-next-line typescript/no-deprecated
	legacy: IRequestOptions,
): IHttpRequestOptions {
	const withEncoding: IHttpRequestOptions = legacy.useStream
		? { ...normalized, encoding: 'stream' }
		: legacy.encoding === null
			? { ...normalized, encoding: 'arraybuffer' }
			: normalized;
	const auth = legacy.auth;
	if (!auth) return withEncoding;
	const username = auth.user ?? auth.username;
	const password = auth.pass ?? auth.password;
	return typeof username === 'string' && typeof password === 'string'
		? { ...withEncoding, auth: { username, password } }
		: withEncoding;
}
