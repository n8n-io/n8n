import type { StructuredChunk } from 'n8n-workflow';

import type { ResponseStream } from './streaming-webhook-response-heartbeat';

export function writeStreamChunk(
	stream: Pick<ResponseStream, 'write' | 'flush'>,
	chunk: StructuredChunk,
) {
	stream.write(`${JSON.stringify(chunk)}\n`);
	stream.flush?.();
}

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
