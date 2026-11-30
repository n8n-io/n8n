import { boundPayload } from '../common/bounded-payload';
import type {
	BoundedPayload,
	PayloadBlobStore,
	PayloadRedactor,
} from '../common/bounded-payload.types';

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

const TRUNCATION_SUFFIX = '...[truncated]';

function buildFallbackInlineError(
	error: DeadLetterErrorSummary,
	redactor: PayloadRedactor,
	inlineMaxBytes: number,
): BoundedPayload<DeadLetterErrorSummary> {
	const maxMessageChars = Math.max(32, Math.min(512, Math.floor(inlineMaxBytes / 2)));
	const rawMessage = typeof error.message === 'string' ? error.message : String(error.message);
	const maxCodeChars = Math.max(8, Math.min(64, Math.floor(inlineMaxBytes / 4)));
	const rawCode = typeof error.code === 'string' ? error.code : undefined;
	const truncatedCode =
		rawCode && rawCode.length > maxCodeChars
			? `${rawCode.slice(0, maxCodeChars)}${TRUNCATION_SUFFIX}`
			: rawCode;

	const truncated =
		rawMessage.length > maxMessageChars
			? `${rawMessage.slice(0, maxMessageChars)}${TRUNCATION_SUFFIX}`
			: rawMessage;

	const candidate: DeadLetterErrorSummary = {
		message: truncated,
		...(truncatedCode ? { code: truncatedCode } : {}),
	};

	let redacted: DeadLetterErrorSummary;
	try {
		redacted = redactor.redact(candidate);
	} catch {
		redacted = {
			message: '[REDACTED_ERROR]',
			...(truncatedCode ? { code: truncatedCode } : {}),
		};
	}

	// Enforce hard inline byte ceiling even if redactor expanded fields or inlineMaxBytes is small.
	let bytes = Buffer.byteLength(JSON.stringify(redacted), 'utf8');
	if (bytes > inlineMaxBytes && redacted.code) {
		redacted = { message: redacted.message };
		bytes = Buffer.byteLength(JSON.stringify(redacted), 'utf8');
	}
	if (bytes > inlineMaxBytes) {
		const budget = Math.max(0, inlineMaxBytes - Buffer.byteLength('{"message":""}', 'utf8'));
		redacted = { message: redacted.message.slice(0, budget) };
		bytes = Buffer.byteLength(JSON.stringify(redacted), 'utf8');
	}

	return {
		kind: 'inline',
		value: redacted,
		bytes,
		redacted: true,
	};
}

/**
 * Pure zero-DI bounded retry and DLQ guard for Engine v2 reconciliation sweepers.
 * Prevents poison-pill executions from looping forever under backpressure,
 * oversized errors, or blob store outages.
 */
export class BoundedReconciliationGuard {
	constructor(
		private readonly policy: ReconciliationRetryPolicy,
		private readonly sink: DeadLetterSink,
		private readonly redactor: PayloadRedactor,
		private readonly blobStore: PayloadBlobStore,
		private readonly errorInlineMaxBytes = 4_096,
		private readonly errorHardMaxBytes = 64 * 1024,
	) {
		if (
			!Number.isInteger(policy.maxAttempts) ||
			policy.maxAttempts < 1 ||
			!Number.isFinite(policy.baseBackoffMs) ||
			policy.baseBackoffMs < 0 ||
			!Number.isFinite(policy.maxBackoffMs) ||
			policy.maxBackoffMs < policy.baseBackoffMs
		) {
			throw new RangeError(
				`Invalid reconciliation retry policy: maxAttempts=${policy.maxAttempts}, baseBackoffMs=${policy.baseBackoffMs}, maxBackoffMs=${policy.maxBackoffMs}`,
			);
		}
		if (
			!Number.isFinite(errorInlineMaxBytes) ||
			!Number.isFinite(errorHardMaxBytes) ||
			errorInlineMaxBytes < 0 ||
			errorHardMaxBytes < errorInlineMaxBytes
		) {
			throw new RangeError(
				`Invalid DLQ error bounds: inline=${errorInlineMaxBytes}, hard=${errorHardMaxBytes}`,
			);
		}
	}

	computeBackoffMs(attempt: number): number {
		const safeAttempt = Number.isFinite(attempt) && attempt >= 1 ? attempt : 1;
		const exponent = Math.max(0, safeAttempt - 1);
		return Math.min(this.policy.maxBackoffMs, this.policy.baseBackoffMs * 2 ** exponent);
	}

	async evaluateAttempt(input: {
		executionId: string;
		workflowId: string;
		priorAttempts: number;
		error: DeadLetterErrorSummary;
		now?: Date;
	}): Promise<ReconciliationAttemptOutcome> {
		const attempt =
			Number.isFinite(input.priorAttempts) && input.priorAttempts >= 0
				? Math.floor(input.priorAttempts) + 1
				: this.policy.maxAttempts;

		if (attempt < this.policy.maxAttempts) {
			return {
				action: 'retry',
				attempt,
				backoffMs: this.computeBackoffMs(attempt),
			};
		}

		let lastError: BoundedPayload<DeadLetterErrorSummary>;
		try {
			lastError = await boundPayload(input.error, this.redactor, this.blobStore, {
				inlineMaxBytes: this.errorInlineMaxBytes,
				hardMaxBytes: this.errorHardMaxBytes,
			});
		} catch {
			// Never let an oversized error or blob store outage block terminal DLQ recording.
			lastError = buildFallbackInlineError(input.error, this.redactor, this.errorInlineMaxBytes);
		}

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
