import type { StructuredChunk } from 'n8n-workflow';

import type { ResponseStream } from './streaming-webhook-response-heartbeat';

/** Writes one NDJSON chunk to a streaming webhook response. */
export function writeStreamChunk(
	stream: Pick<ResponseStream, 'write' | 'flush'>,
	chunk: StructuredChunk,
) {
	stream.write(`${JSON.stringify(chunk)}\n`);
	// The compression middleware buffers writes until it is flushed.
	stream.flush?.();
}

/** The chunk that tells a streaming webhook caller that the run failed. */
export function createErrorChunk(
	content: string,
	nodeId = 'unknown',
	nodeName = 'unknown',
): StructuredChunk {
	return {
		type: 'error',
		content,
		metadata: { nodeId, nodeName, runIndex: 0, itemIndex: 0, timestamp: Date.now() },
	};
}
