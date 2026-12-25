import {
	BatchSpanProcessor,
	type BufferConfig,
	type ReadableSpan,
	type SpanExporter,
} from '@opentelemetry/sdk-trace-base';

// All batch settings are explicit, so that no OTEL_BSP_* variable changes them.
const BUFFER_CONFIG: BufferConfig = {
	scheduledDelayMillis: 5000,
	maxExportBatchSize: 512,
	exportTimeoutMillis: 30_000,
};

/** Batches spans for the exporter. Refuses a trace that does not fit, because `BatchSpanProcessor` drops single spans. */
export class TraceExportQueue {
	private readonly processor: BatchSpanProcessor;

	private waitingSpanCount = 0;

	constructor(
		exporter: SpanExporter,
		private readonly maxWaitingSpans: number,
	) {
		this.processor = new BatchSpanProcessor(
			{
				export: (spans, done) =>
					exporter.export(spans, (result) => {
						this.waitingSpanCount -= spans.length;
						done(result);
					}),
				shutdown: async () => await exporter.shutdown(),
			},
			{ ...BUFFER_CONFIG, maxQueueSize: maxWaitingSpans },
		);
	}

	add(spans: ReadableSpan[]): boolean {
		if (this.waitingSpanCount + spans.length > this.maxWaitingSpans) return false;

		this.waitingSpanCount += spans.length;
		for (const span of spans) this.processor.onEnd(span);
		return true;
	}

	async forceFlush(): Promise<void> {
		await this.processor.forceFlush();
	}

	async shutdown(): Promise<void> {
		await this.processor.shutdown();
	}
}
