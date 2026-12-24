import { ExportResultCode } from '@opentelemetry/core';
import {
	BasicTracerProvider,
	InMemorySpanExporter,
	type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';

import { TraceExportQueue } from '../trace-export-queue';

const MAX_WAITING_SPANS = 3;

function traceOf(name: string, spanCount: number): ReadableSpan[] {
	const tracer = new BasicTracerProvider().getTracer('internal-feature');

	return Array.from({ length: spanCount }, () => {
		const span = tracer.startSpan(name);
		span.end();
		return span as unknown as ReadableSpan;
	});
}

function setup() {
	const exporter = new InMemorySpanExporter();
	const queue = new TraceExportQueue(exporter, MAX_WAITING_SPANS);
	const sentNames = () => exporter.getFinishedSpans().map((span) => span.name);

	return { exporter, queue, sentNames };
}

describe('TraceExportQueue', () => {
	it('accepts a trace that is exactly at the limit', async () => {
		const { queue, sentNames } = setup();

		const accepted = queue.add(traceOf('full', MAX_WAITING_SPANS));
		await queue.forceFlush();

		expect(accepted).toBe(true);
		expect(sentNames()).toEqual(['full', 'full', 'full']);
	});

	it('refuses a trace that does not fit, and sends none of its spans', async () => {
		const { queue, sentNames } = setup();
		queue.add(traceOf('first', 2));

		const accepted = queue.add(traceOf('second', 2));
		await queue.forceFlush();

		expect(accepted).toBe(false);
		expect(sentNames()).toEqual(['first', 'first']);
	});

	// A trace below the limit waits in the queue, so the flush starts its export and waits for it.
	it('accepts a trace again after a flush', async () => {
		const { queue } = setup();
		queue.add(traceOf('first', MAX_WAITING_SPANS - 1));

		await queue.forceFlush();

		expect(queue.add(traceOf('second', MAX_WAITING_SPANS))).toBe(true);
	});

	it('has room again after a failed export', async () => {
		const { queue, exporter } = setup();
		vi.spyOn(exporter, 'export').mockImplementationOnce((_spans, done) =>
			done({ code: ExportResultCode.FAILED }),
		);
		queue.add(traceOf('failed', MAX_WAITING_SPANS - 1));

		await expect(queue.forceFlush()).rejects.toThrow('span export failed');

		expect(queue.add(traceOf('next', MAX_WAITING_SPANS))).toBe(true);
	});
});
