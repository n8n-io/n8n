import { createErrorChunk, writeStreamChunk } from '../streaming-webhook-response-chunk';

describe('writeStreamChunk', () => {
	it('writes the chunk as one NDJSON line and flushes it', () => {
		const stream = { write: vi.fn(), flush: vi.fn() };
		const chunk = createErrorChunk('The run failed', 'node-1', 'Webhook');

		writeStreamChunk(stream, chunk);

		expect(stream.write).toHaveBeenCalledWith(`${JSON.stringify(chunk)}\n`);
		expect(stream.flush).toHaveBeenCalled();
	});
});
