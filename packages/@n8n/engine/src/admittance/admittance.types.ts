/**
 * Admittance gate. Before creating an execution record, the engine consults an
 * `AdmittanceService` to decide whether the execution is admitted; a rejection
 * is surfaced as a fail-closed backpressure error rather than enqueuing work.
 */

export type AdmittanceRejectionCode =
	| 'MEMORY_PRESSURE'
	| 'QUEUE_SATURATED'
	| 'REDIS_MEMORY_LIMIT'
	| 'CONCURRENCY_LIMIT'
	| 'DEGRADED_MODE'
	| 'PAYLOAD_TOO_LARGE';

export type AdmittanceHttpStatus = 413 | 429 | 503;

export interface AdmittanceRequest {
	workflowId: string;
	tenantId?: string;
	estimatedPayloadBytes?: number;
}

export type AdmittanceDecision =
	| { accept: true }
	| {
			accept: false;
			reason: string;
			code?: AdmittanceRejectionCode;
			httpStatus?: AdmittanceHttpStatus;
			retryAfterSeconds?: number;
	  };

export interface AdmittanceService {
	evaluate(request: AdmittanceRequest): Promise<AdmittanceDecision>;
	/**
	 * Releases one in-flight execution reservation once the execution completes,
	 * fails, is cancelled, or aborts before enqueueing.
	 */
	release?(): void;
}

export interface BackpressureSignals {
	readonly heapUsedRatio: number;
	readonly rssRatio: number;
	readonly queueDepth: number;
	readonly activeExecutions: number;
	readonly redisMemoryBlocked: boolean;
	readonly degradedMode: boolean;
}

export interface BackpressureThresholds {
	readonly maxHeapUsedRatio: number;
	readonly maxRssRatio?: number;
	readonly maxQueueDepth: number;
	readonly maxActiveExecutions: number;
	readonly maxPayloadBytes: number;
	readonly baseRetryAfterSeconds: number;
}

export interface BackpressureSignalProvider {
	sample(): Promise<BackpressureSignals>;
}
