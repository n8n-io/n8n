import type {
	BoundedPayload,
	PayloadBlobStore,
	PayloadRedactor,
} from '../common/bounded-payload.types';
import { boundPayload } from '../common/bounded-payload';

export interface ReconciliationRetryPolicy {
	readonly maxAttempts: number;
	readonly baseBackoffMs: number;
	readonly maxBackoffMs: number;
}

export interface DeadLetterErrorSummary {
	readonly message: string;
	readonly code?: string;
}

export interface DeadLetterRecord {
	readonly executionId: string;
	readonly workflowId: string;
	readonly attempts: number;
	readonly deadLetteredAt: string;
	readonly lastError: BoundedPayload<DeadLetterErrorSummary>;
}

export type ReconciliationAttemptOutcome =
	| { readonly action: 'retry'; readonly attempt: number; readonly backoffMs: number }
	| { readonly action: 'dead_letter'; readonly record: DeadLetterRecord };

export interface DeadLetterSink {
	recordDeadLetter(record: DeadLetterRecord): Promise<void>;
}

export const DEFAULT_RECONCILIATION_RETRY_POLICY: ReconciliationRetryPolicy = {
	maxAttempts: 3,
	baseBackoffMs: 1_000,
	maxBackoffMs: 30_000,
};

/**
 * Pure zero-DI bounded retry and DLQ guard for Engine v2 reconciliation sweepers.
 * Prevents poison-pill executions from looping forever under backpressure.
 */
export class BoundedReconciliationGuard {
	constructor(
		private readonly policy: ReconciliationRetryPolicy,
		private readonly sink: DeadLetterSink,
		private readonly redactor: PayloadRedactor,
		private readonly blobStore: PayloadBlobStore,
		private readonly errorInlineMaxBytes = 4_096,
		private readonly errorHardMaxBytes = 64 * 1024,
	) {}

	computeBackoffMs(attempt: number): number {
		const exponent = Math.max(0, attempt - 1);
		return Math.min(this.policy.maxBackoffMs, this.policy.baseBackoffMs * 2 ** exponent);
	}

	async evaluateAttempt(input: {
		executionId: string;
		workflowId: string;
		priorAttempts: number;
		error: DeadLetterErrorSummary;
		now?: Date;
	}): Promise<ReconciliationAttemptOutcome> {
		const attempt = input.priorAttempts + 1;

		if (attempt < this.policy.maxAttempts) {
			return {
				action: 'retry',
				attempt,
				backoffMs: this.computeBackoffMs(attempt),
			};
		}

		const lastError = await boundPayload(input.error, this.redactor, this.blobStore, {
			inlineMaxBytes: this.errorInlineMaxBytes,
			hardMaxBytes: this.errorHardMaxBytes,
		});

		const record: DeadLetterRecord = {
			executionId: input.executionId,
			workflowId: input.workflowId,
			attempts: attempt,
			deadLetteredAt: (input.now ?? new Date()).toISOString(),
			lastError,
		};

		await this.sink.recordDeadLetter(record);
		return { action: 'dead_letter', record };
	}
}
