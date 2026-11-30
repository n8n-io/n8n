import type {
	AdmittanceDecision,
	AdmittanceRequest,
	AdmittanceService,
	BackpressureSignalProvider,
	BackpressureThresholds,
} from './admittance.types';

/**
 * Zero-DI Step 2 backpressure admittance gate for Engine v2.
 *
 * Evaluates degraded boot state, Redis memory health, payload size, heap/RSS
 * pressure, queue depth, and active execution concurrency in strict fail-closed
 * order.
 */
export class BackpressureAdmittance implements AdmittanceService {
	constructor(
		private readonly signals: BackpressureSignalProvider,
		private readonly thresholds: BackpressureThresholds,
	) {}

	async evaluate(request: AdmittanceRequest): Promise<AdmittanceDecision> {
		const sample = await this.signals.sample();
		const retryAfterSeconds = Math.max(1, Math.ceil(this.thresholds.baseRetryAfterSeconds));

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
			request.estimatedPayloadBytes !== undefined &&
			request.estimatedPayloadBytes > this.thresholds.maxPayloadBytes
		) {
			return {
				accept: false,
				code: 'PAYLOAD_TOO_LARGE',
				reason: `Estimated payload (${request.estimatedPayloadBytes} bytes) exceeds limit (${this.thresholds.maxPayloadBytes} bytes)`,
				httpStatus: 413,
			};
		}

		const maxRssRatio = this.thresholds.maxRssRatio ?? this.thresholds.maxHeapUsedRatio;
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

		if (sample.queueDepth >= this.thresholds.maxQueueDepth) {
			return {
				accept: false,
				code: 'QUEUE_SATURATED',
				reason: `Queue depth (${sample.queueDepth}) reached limit (${this.thresholds.maxQueueDepth})`,
				httpStatus: 429,
				retryAfterSeconds,
			};
		}

		if (sample.activeExecutions >= this.thresholds.maxActiveExecutions) {
			return {
				accept: false,
				code: 'CONCURRENCY_LIMIT',
				reason: `Active executions (${sample.activeExecutions}) reached limit (${this.thresholds.maxActiveExecutions})`,
				httpStatus: 429,
				retryAfterSeconds,
			};
		}

		return { accept: true };
	}
}
