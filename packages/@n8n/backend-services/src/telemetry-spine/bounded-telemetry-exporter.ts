import { Service } from '@n8n/di';

import type { ExecutionEventEnvelope } from './execution-event-envelope.types';
import {
	type RedactionGateOptions,
	TelemetryRedactionGate,
} from './telemetry-redaction-gate.service';

export type TelemetryExporterKind = 'otel' | 'insights' | 'langtracer' | 'metering';

export interface BoundedTelemetryExporter {
	readonly name: string;
	readonly kind: TelemetryExporterKind;
	/** Whether this exporter requires external diagnostics to be enabled. */
	readonly requiresDiagnostics?: boolean;
	exportBatch(events: ReadonlyArray<ExecutionEventEnvelope>): Promise<void>;
}

export interface BoundedQueueConfig {
	readonly maxQueuedEvents?: number;
	readonly maxQueuedBytes?: number;
	readonly maxBatchSize?: number;
}

export interface ExporterQueueStats {
	readonly queuedEvents: number;
	readonly queuedBytes: number;
	readonly exportedEvents: number;
	readonly droppedEvents: number;
	readonly failedBatches: number;
}

const DEFAULT_MAX_QUEUED_EVENTS = 1_000;
const DEFAULT_MAX_QUEUED_BYTES = 4 * 1024 * 1024; // 4 MiB
const DEFAULT_MAX_BATCH_SIZE = 100;

function estimateEnvelopeBytes(envelope: ExecutionEventEnvelope): number {
	return envelope.payload.kind === 'inline' ? envelope.payload.bytes : 256;
}

/**
 * Wraps a `BoundedTelemetryExporter` with strict memory/count caps and drop-newest
 * backpressure so a slow collector never causes OOM or stalls execution.
 */
export class BoundedExporterQueue {
	private readonly queue: Array<{ envelope: ExecutionEventEnvelope; bytes: number }> = [];
	private queuedBytes = 0;
	private exportedEvents = 0;
	private droppedEvents = 0;
	private failedBatches = 0;

	private readonly maxQueuedEvents: number;
	private readonly maxQueuedBytes: number;
	private readonly maxBatchSize: number;

	constructor(
		readonly exporter: BoundedTelemetryExporter,
		config: BoundedQueueConfig = {},
	) {
		this.maxQueuedEvents = config.maxQueuedEvents ?? DEFAULT_MAX_QUEUED_EVENTS;
		this.maxQueuedBytes = config.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
		this.maxBatchSize = config.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
	}

	enqueue(envelope: ExecutionEventEnvelope): boolean {
		const bytes = estimateEnvelopeBytes(envelope);
		if (
			this.queue.length >= this.maxQueuedEvents ||
			this.queuedBytes + bytes > this.maxQueuedBytes
		) {
			this.droppedEvents += 1;
			return false;
		}

		this.queue.push({ envelope, bytes });
		this.queuedBytes += bytes;
		return true;
	}

	async flushOnce(): Promise<number> {
		if (this.queue.length === 0) return 0;

		const slice = this.queue.splice(0, this.maxBatchSize);
		let sliceBytes = 0;
		for (const item of slice) sliceBytes += item.bytes;
		this.queuedBytes = Math.max(0, this.queuedBytes - sliceBytes);

		try {
			await this.exporter.exportBatch(slice.map((item) => item.envelope));
			this.exportedEvents += slice.length;
			return slice.length;
		} catch {
			this.failedBatches += 1;
			this.droppedEvents += slice.length;
			return 0;
		}
	}

	getStats(): ExporterQueueStats {
		return {
			queuedEvents: this.queue.length,
			queuedBytes: this.queuedBytes,
			exportedEvents: this.exportedEvents,
			droppedEvents: this.droppedEvents,
			failedBatches: this.failedBatches,
		};
	}
}

export interface DispatchSummary {
	readonly accepted: number;
	readonly rejectedByGate: number;
	readonly enqueuedByExporter: Record<string, number>;
	readonly droppedByExporter: Record<string, number>;
}

/**
 * Fans out verified, redacted `ExecutionEventEnvelope` batches across bounded
 * telemetry exporters with fault isolation and air-gapped diagnostics awareness.
 */
@Service()
export class TelemetrySpineDispatcher {
	private readonly queues = new Map<string, BoundedExporterQueue>();

	constructor(private readonly redactionGate: TelemetryRedactionGate) {}

	registerExporter(
		exporter: BoundedTelemetryExporter,
		config?: BoundedQueueConfig,
	): BoundedExporterQueue {
		const queue = new BoundedExporterQueue(exporter, config);
		this.queues.set(exporter.name, queue);
		return queue;
	}

	dispatch(
		envelopes: ReadonlyArray<ExecutionEventEnvelope>,
		options: {
			diagnosticsEnabled: boolean;
			redactionGateOptions?: RedactionGateOptions;
		},
	): DispatchSummary {
		let accepted = 0;
		let rejectedByGate = 0;
		const enqueuedByExporter: Record<string, number> = {};
		const droppedByExporter: Record<string, number> = {};

		for (const [name] of this.queues) {
			enqueuedByExporter[name] = 0;
			droppedByExporter[name] = 0;
		}

		for (const envelope of envelopes) {
			const gated = this.redactionGate.verifyAndRedact(envelope, options.redactionGateOptions);
			if (!gated.accepted) {
				rejectedByGate += 1;
				continue;
			}
			accepted += 1;

			for (const [name, queue] of this.queues) {
				if (queue.exporter.requiresDiagnostics && !options.diagnosticsEnabled) {
					continue;
				}
				if (queue.enqueue(gated.envelope)) {
					enqueuedByExporter[name] += 1;
				} else {
					droppedByExporter[name] += 1;
				}
			}
		}

		return {
			accepted,
			rejectedByGate,
			enqueuedByExporter,
			droppedByExporter,
		};
	}

	async flushAll(): Promise<Record<string, number>> {
		const entries = Array.from(this.queues.entries());
		const results = await Promise.allSettled(
			entries.map(async ([name, queue]) => [name, await queue.flushOnce()] as const),
		);
		const flushed: Record<string, number> = {};
		for (const result of results) {
			if (result.status === 'fulfilled') {
				const [name, count] = result.value;
				flushed[name] = count;
			}
		}
		return flushed;
	}
}
