import { Service } from '@n8n/di';

import type { ExecutionEventEnvelope } from './execution-event-envelope.types';
import {
	type RedactionGateOptions,
	TelemetryRedactionGate,
} from './telemetry-redaction-gate.service';

export type TelemetryExporterKind = 'otel' | 'insights' | 'langtracer' | 'metering';

export interface BoundedTelemetryExporter {
	readonly name: string;
	readonly kind?: TelemetryExporterKind;
	readonly tier?: 'best-effort' | 'metering';
	/** Whether this exporter requires external diagnostics to be enabled. */
	readonly requiresDiagnostics?: boolean;
	exportBatch(events: ReadonlyArray<ExecutionEventEnvelope>): Promise<void | number>;
}

export interface BoundedQueueConfig {
	readonly maxQueuedEvents?: number;
	readonly maxQueuedBytes?: number;
	readonly maxEvents?: number;
	readonly maxBytes?: number;
	readonly maxBatchSize?: number;
	readonly maxRetries?: number;
	readonly exportTimeoutMs?: number;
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
const DEFAULT_METERING_MAX_RETRIES = 3;
const DEFAULT_EXPORT_TIMEOUT_MS = 5_000;

function resolveCap(value: number | undefined, fallback: number): number {
	if (value === undefined) return fallback;
	if (!Number.isFinite(value) || value < 0) return 0;
	return Math.floor(value);
}

function resolvePositiveSetting(value: number | undefined, fallback: number): number {
	if (value === undefined) return fallback;
	if (!Number.isFinite(value) || value <= 0) return fallback;
	return Math.floor(value);
}

function estimateEnvelopeBytes(envelope: ExecutionEventEnvelope): number {
	if (envelope.payload.kind === 'inline') {
		const declared =
			typeof envelope.payload.bytes === 'number' &&
			Number.isFinite(envelope.payload.bytes) &&
			envelope.payload.bytes > 0
				? envelope.payload.bytes
				: 0;
		try {
			const serialized = JSON.stringify(envelope.payload.value);
			const actual = serialized ? Buffer.byteLength(serialized, 'utf8') : 0;
			return Math.max(declared, actual, 1);
		} catch {
			return Number.POSITIVE_INFINITY;
		}
	}

	return 256;
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeoutPromise = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error('Telemetry export timed out')), timeoutMs);
	});

	try {
		return await Promise.race([promise, timeoutPromise]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}

interface QueuedEnvelope {
	readonly envelope: ExecutionEventEnvelope;
	readonly bytes: number;
	readonly attempts: number;
}

/**
 * Wraps a `BoundedTelemetryExporter` with strict memory/count caps and drop-newest
 * backpressure so a slow collector never causes OOM or stalls execution.
 */
export class BoundedExporterQueue {
	private readonly queue: QueuedEnvelope[] = [];
	private readonly retryQueue: QueuedEnvelope[] = [];
	private queuedBytes = 0;
	private exportedEvents = 0;
	private droppedEvents = 0;
	private failedBatches = 0;

	private readonly maxQueuedEvents: number;
	private readonly maxQueuedBytes: number;
	private readonly maxBatchSize: number;
	private readonly maxRetries: number;
	private readonly exportTimeoutMs: number;

	constructor(
		readonly exporter: BoundedTelemetryExporter,
		config: BoundedQueueConfig = {},
	) {
		const isMetering = exporter.kind === 'metering' || exporter.tier === 'metering';
		this.maxQueuedEvents = resolveCap(
			config.maxQueuedEvents ?? config.maxEvents,
			DEFAULT_MAX_QUEUED_EVENTS,
		);
		this.maxQueuedBytes = resolveCap(
			config.maxQueuedBytes ?? config.maxBytes,
			DEFAULT_MAX_QUEUED_BYTES,
		);
		this.maxBatchSize = resolvePositiveSetting(config.maxBatchSize, DEFAULT_MAX_BATCH_SIZE);
		this.maxRetries = resolveCap(config.maxRetries, isMetering ? DEFAULT_METERING_MAX_RETRIES : 0);
		this.exportTimeoutMs = resolvePositiveSetting(
			config.exportTimeoutMs,
			DEFAULT_EXPORT_TIMEOUT_MS,
		);
	}

	private get pendingCount(): number {
		return this.retryQueue.length + this.queue.length;
	}

	enqueue(envelope: ExecutionEventEnvelope): boolean {
		if (this.pendingCount >= this.maxQueuedEvents) {
			this.droppedEvents += 1;
			return false;
		}

		const bytes = estimateEnvelopeBytes(envelope);
		if (!Number.isFinite(bytes) || bytes < 0 || this.queuedBytes + bytes > this.maxQueuedBytes) {
			this.droppedEvents += 1;
			return false;
		}

		this.queue.push({ envelope, bytes, attempts: 0 });
		this.queuedBytes += bytes;
		return true;
	}

	private dequeueBatch(): QueuedEnvelope[] {
		const slice: QueuedEnvelope[] = [];
		while (slice.length < this.maxBatchSize && this.retryQueue.length > 0) {
			const next = this.retryQueue.shift();
			if (next) slice.push(next);
		}
		if (slice.length < this.maxBatchSize && this.queue.length > 0) {
			const remaining = this.maxBatchSize - slice.length;
			slice.push(...this.queue.splice(0, remaining));
		}
		return slice;
	}

	async flushOnce(timeoutMs?: number): Promise<number> {
		if (this.pendingCount === 0) return 0;

		const slice = this.dequeueBatch();
		if (slice.length === 0) return 0;

		let sliceBytes = 0;
		for (const item of slice) sliceBytes += item.bytes;
		this.queuedBytes = Math.max(0, this.queuedBytes - sliceBytes);

		const effectiveTimeoutMs =
			timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
				? timeoutMs
				: this.exportTimeoutMs;

		try {
			await runWithTimeout(
				this.exporter.exportBatch(slice.map((item) => item.envelope)),
				effectiveTimeoutMs,
			);
			this.exportedEvents += slice.length;
			return slice.length;
		} catch {
			this.failedBatches += 1;

			if (this.maxRetries > 0) {
				const retryable: QueuedEnvelope[] = [];
				let retryBytes = 0;
				const maxRetryEvents = Math.max(this.maxQueuedEvents, this.maxBatchSize);
				for (const item of slice) {
					const nextAttempts = item.attempts + 1;
					if (
						nextAttempts <= this.maxRetries &&
						this.retryQueue.length + retryable.length < maxRetryEvents &&
						retryBytes + item.bytes <= this.maxQueuedBytes
					) {
						retryable.push({ ...item, attempts: nextAttempts });
						retryBytes += item.bytes;
					} else {
						this.droppedEvents += 1;
					}
				}
				if (retryable.length > 0) {
					this.retryQueue.unshift(...retryable);
					this.queuedBytes += retryBytes;
				}
			} else {
				this.droppedEvents += slice.length;
			}

			return 0;
		}
	}

	async flushAll(timeoutMs?: number): Promise<number> {
		let totalExported = 0;
		let consecutiveFailures = 0;
		while (this.pendingCount > 0) {
			const exported = await this.flushOnce(timeoutMs);
			if (exported === 0) {
				consecutiveFailures += 1;
				if (consecutiveFailures > this.maxRetries) break;
				continue;
			}
			consecutiveFailures = 0;
			totalExported += exported;
		}
		return totalExported;
	}

	getStats(): ExporterQueueStats {
		return {
			queuedEvents: this.pendingCount,
			queuedBytes: this.queuedBytes,
			exportedEvents: this.exportedEvents,
			droppedEvents: this.droppedEvents,
			failedBatches: this.failedBatches,
		};
	}

	stats(): ExporterQueueStats {
		return this.getStats();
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

	async flushAll(options?: { timeoutMs?: number }): Promise<Record<string, number>> {
		const entries = Array.from(this.queues.entries());
		const results = await Promise.allSettled(
			entries.map(
				async ([name, queue]) => [name, await queue.flushAll(options?.timeoutMs)] as const,
			),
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
