import {
	createHttpHeaders,
	RestError,
	type HttpClient,
	type PipelineRequest,
	type PipelineResponse,
} from '@azure/core-rest-pipeline';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';

import { proxyFetch, type EgressFilter } from '@n8n/ai-utilities';

/**
 * Maps a pipeline request body onto a fetch `RequestInit.body`.
 * The serializer hands the vector store's requests over as strings or
 * buffers; Node streams are converted to the web stream fetch expects.
 */
function toFetchBody(body: PipelineRequest['body']): BodyInit | undefined {
	if (body === undefined || body === null) return undefined;
	if (typeof body === 'function') return toFetchBody(body());
	if (typeof body === 'string' || body instanceof Uint8Array || body instanceof ArrayBuffer) {
		return body as BodyInit;
	}
	if (body instanceof FormData) return body;
	// Node Readable: fetch accepts the web view of it
	if (typeof (body as Readable).pipe === 'function') {
		return Readable.toWeb(body as Readable) as unknown as BodyInit;
	}
	// Web ReadableStream and Blob pass through as they are
	return body as BodyInit;
}

/**
 * An `@azure/core-rest-pipeline` `HttpClient` that routes every request
 * through n8n's egress-guarded transport. The Azure SDK hands its requests to
 * this client after its own policies (retry, redirect, signing) have run, so
 * the filter sees each hop the SDK dispatches, and the connect-time DNS pins
 * the address the pre-flight check validated.
 */
export function createEgressGuardedHttpClient(egressFilter: EgressFilter): HttpClient {
	return {
		async sendRequest(request: PipelineRequest): Promise<PipelineResponse> {
			try {
				const response = await proxyFetch({
					input: request.url,
					init: {
						method: request.method,
						headers: [...request.headers],
						body: toFetchBody(request.body),
						// The pipeline hands an AbortSignalLike; fetch accepts the same shape
						signal: (request.abortSignal as AbortSignal | undefined) ?? undefined,
					},
					egressFilter,
				});

				const headers = createHttpHeaders();
				for (const [name, value] of response.headers) {
					if (value !== undefined) headers.set(name, value);
				}

				const pipelineResponse: PipelineResponse = {
					request,
					status: response.status,
					headers,
				};

				// Stream what the pipeline asked to stream; otherwise the
				// deserializers read the body as text
				if (
					request.streamResponseStatusCodes?.has(Number.POSITIVE_INFINITY) ||
					request.streamResponseStatusCodes?.has(response.status)
				) {
					if (response.body) {
						pipelineResponse.readableStreamBody = Readable.fromWeb(
							response.body as unknown as NodeWebReadableStream,
						);
					}
				} else if (!response.bodyUsed) {
					pipelineResponse.bodyAsText = await response.text();
				}

				return pipelineResponse;
			} catch (error) {
				const cause = (error as { cause?: { code?: string } }).cause;
				const code =
					cause?.code ?? (error as { code?: string }).code ?? RestError.REQUEST_SEND_ERROR;
				throw new RestError((error as Error).message, { code, request });
			}
		},
	};
}
