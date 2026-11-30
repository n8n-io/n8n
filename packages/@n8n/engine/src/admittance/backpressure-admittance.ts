import type {
	AdmittanceDecision,
	AdmittanceRequest,
	AdmittanceService,
	BackpressureSignalProvider,
	BackpressureSignals,
	BackpressureThresholds,
} from './admittance.types';

const DEFAULT_RETRY_AFTER_SECONDS = 5;
const DEFAULT_RESERVATION_TTL_MS = 1_000;

function isFiniteNonNegative(value: number): boolean {
	return Number.isFinite(value) && value >= 0;
}

/**
 * Zero-DI Step 2 backpressure admittance gate for Engine v2.
 *
 * Evaluates degraded boot state, Redis memory health, payload size, heap/RSS
 * pressure, queue depth, and active execution concurrency in strict fail-closed
 * order. Concurrent `evaluate()` calls are serialized and recently admitted
 * slots are reserved atomically so bursts cannot bypass concurrency caps via
 * TOCTOU races.
 */
export class BackpressureAdmittance implements AdmittanceService {
	private evaluationChain: Promise<unknown> = Promise.resolve();
	private reservationTimestamps: number[] = [];
	private activeCount = 0;

	constructor(
		private readonly signals: BackpressureSignalProvider,
		private readonly thresholds: BackpressureThresholds,
		private readonly reservationTtlMs = DEFAULT_RESERVATION_TTL_MS,
	) {}

	/** Returns the number of admitted executions that have not yet been released. */
	getInFlightCount(): number {
		return this.activeCount;
	}

	/** Returns the number of unexpired short-window reservations currently held. */
	getPendingReservationCount(nowMs = Date.now()): number {
		this.pruneExpiredReservations(nowMs);
		return this.reservationTimestamps.length;
	}

	/** Releases one in-flight reservation once the execution completes, fails, or aborts. */
	release(): void {
		if (this.activeCount > 0) {
			this.activeCount -= 1;
		}
		if (this.reservationTimestamps.length > 0) {
			this.reservationTimestamps.shift();
		}
	}

	async evaluate(request: AdmittanceRequest): Promise<AdmittanceDecision> {
		const run = this.evaluationChain.then(
			() => this.evaluateSerialized(request),
			() => this.evaluateSerialized(request),
		);
		this.evaluationChain = run;
		return await run;
	}

	private pruneExpiredReservations(nowMs: number): void {
		const ttl =
			Number.isFinite(this.reservationTtlMs) && this.reservationTtlMs > 0
				? this.reservationTtlMs
				: DEFAULT_RESERVATION_TTL_MS;
		while (this.reservationTimestamps.length > 0 && nowMs - this.reservationTimestamps[0] >= ttl) {
			this.reservationTimestamps.shift();
		}
	}

	private safeRetryAfterSeconds(): number {
		const raw = this.thresholds.baseRetryAfterSeconds;
		return Number.isFinite(raw) && raw > 0
			? Math.max(1, Math.ceil(raw))
			: DEFAULT_RETRY_AFTER_SECONDS;
	}

	private async evaluateSerialized(request: AdmittanceRequest): Promise<AdmittanceDecision> {
		const retryAfterSeconds = this.safeRetryAfterSeconds();

		const maxRssRatio = this.thresholds.maxRssRatio ?? this.thresholds.maxHeapUsedRatio;
		if (
			!isFiniteNonNegative(this.thresholds.maxPayloadBytes) ||
			!isFiniteNonNegative(this.thresholds.maxHeapUsedRatio) ||
			!isFiniteNonNegative(maxRssRatio) ||
			!isFiniteNonNegative(this.thresholds.maxQueueDepth) ||
			!isFiniteNonNegative(this.thresholds.maxActiveExecutions)
		) {
			return {
				accept: false,
				code: 'DEGRADED_MODE',
				reason: 'Backpressure thresholds are invalid; failing closed',
				httpStatus: 503,
				retryAfterSeconds,
			};
		}

		let sample: BackpressureSignals;
		try {
			sample = await this.signals.sample();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				accept: false,
				code: 'REDIS_MEMORY_LIMIT',
				reason: `Backpressure signal provider failed; failing closed (${message})`,
				httpStatus: 503,
				retryAfterSeconds,
			};
		}

		if (sample.degradedMode) {
			return {
				accept: false,
				code: 'DEGRADED_MODE',
				reason: 'Instance is in degraded boot mode; execution intake is disabled',
				httpStatus: 503,
				retryAfterSeconds,
			};
		}

		if (sample.redisMemoryBlocked) {
			return {
				accept: false,
				code: 'REDIS_MEMORY_LIMIT',
				reason: 'Redis memory limit reached under noeviction policy',
				httpStatus: 503,
				retryAfterSeconds: retryAfterSeconds * 2,
			};
		}

		if (
			!isFiniteNonNegative(sample.heapUsedRatio) ||
			!isFiniteNonNegative(sample.rssRatio) ||
			!isFiniteNonNegative(sample.queueDepth) ||
			!isFiniteNonNegative(sample.activeExecutions)
		) {
			return {
				accept: false,
				code: 'DEGRADED_MODE',
				reason: 'Backpressure telemetry reported non-finite or negative values; failing closed',
				httpStatus: 503,
				retryAfterSeconds,
			};
		}

		if (request.estimatedPayloadBytes !== undefined) {
			if (
				!isFiniteNonNegative(request.estimatedPayloadBytes) ||
				request.estimatedPayloadBytes > this.thresholds.maxPayloadBytes
			) {
				return {
					accept: false,
					code: 'PAYLOAD_TOO_LARGE',
					reason: `Estimated payload (${request.estimatedPayloadBytes} bytes) exceeds limit (${this.thresholds.maxPayloadBytes} bytes)`,
					httpStatus: 413,
					retryAfterSeconds,
				};
			}
		}

		if (
			sample.heapUsedRatio >= this.thresholds.maxHeapUsedRatio ||
			sample.rssRatio >= maxRssRatio
		) {
			return {
				accept: false,
				code: 'MEMORY_PRESSURE',
				reason: `Memory pressure exceeded threshold (heap=${sample.heapUsedRatio.toFixed(2)}, rss=${sample.rssRatio.toFixed(2)})`,
				httpStatus: 429,
				retryAfterSeconds,
			};
		}

		const nowMs = Date.now();
		this.pruneExpiredReservations(nowMs);
		const reserved = this.reservationTimestamps.length;

		if (sample.queueDepth + reserved >= this.thresholds.maxQueueDepth) {
			return {
				accept: false,
				code: 'QUEUE_SATURATED',
				reason: `Queue depth (${sample.queueDepth + reserved}) reached limit (${this.thresholds.maxQueueDepth})`,
				httpStatus: 429,
				retryAfterSeconds,
			};
		}

		if (sample.activeExecutions + reserved >= this.thresholds.maxActiveExecutions) {
			return {
				accept: false,
				code: 'CONCURRENCY_LIMIT',
				reason: `Active executions (${sample.activeExecutions + reserved}) reached limit (${this.thresholds.maxActiveExecutions})`,
				httpStatus: 429,
				retryAfterSeconds,
			};
		}

		this.reservationTimestamps.push(nowMs);
		this.activeCount += 1;
		return { accept: true };
	}
}
