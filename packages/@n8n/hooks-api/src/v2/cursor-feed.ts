import type {
	BoundedPayloadV2,
	ExecutionKindV2,
	ExecutionSecurityContextV2,
	StepKindV2,
} from './shared';

export interface ExecutionEventEnvelopeV2<TPayload = Record<string, unknown>> {
	readonly eventId: string;
	readonly cursor: string;
	readonly executionId: string;
	readonly executionKind: ExecutionKindV2;
	readonly stepKind?: StepKindV2;
	readonly round?: number;
	readonly status: string;
	readonly timestamp: string;
	readonly securityContext: ExecutionSecurityContextV2;
	readonly payload: BoundedPayloadV2<TPayload>;
}

export interface ExecutionCursorFeedQueryV2 {
	readonly afterCursor?: string;
	readonly limit: number;
	readonly maxBytes: number;
	readonly executionKinds?: readonly ExecutionKindV2[];
}

export interface ExecutionCursorFeedBatchV2 {
	readonly events: readonly ExecutionEventEnvelopeV2[];
	readonly nextCursor: string | null;
	readonly hasMore: boolean;
}

export interface ExecutionCursorFeedV2 {
	readonly version: 2;

	/**
	 * Reads a bounded page of durable execution events ordered by a monotonic cursor.
	 * Consumers advance `afterCursor` to `nextCursor` after durably processing each batch.
	 */
	readBatch(query: ExecutionCursorFeedQueryV2): Promise<ExecutionCursorFeedBatchV2>;
}
