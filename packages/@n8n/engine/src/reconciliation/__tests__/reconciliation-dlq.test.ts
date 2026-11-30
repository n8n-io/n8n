import { describe, expect, it, vi } from 'vitest';

import type { PayloadBlobStore, PayloadRedactor } from '../../common';
import {
	BoundedReconciliationGuard,
	DEFAULT_RECONCILIATION_RETRY_POLICY,
	type DeadLetterRecord,
	type DeadLetterSink,
} from '../reconciliation-dlq';

const noopBlobStore: PayloadBlobStore = {
	async put(input) {
		return {
			uri: `blob://dlq/${input.sha256}`,
			sha256: input.sha256,
			bytes: input.body.byteLength,
			contentType: input.contentType,
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		};
	},
	async get() {
		return Buffer.from('{}');
	},
};

const redactor: PayloadRedactor = {
	redact<T>(value: T): T {
		return JSON.parse(
			JSON.stringify(value).replace(/Bearer [a-z0-9]+/gi, 'Bearer [REDACTED]'),
		) as T;
	},
};

describe('BoundedReconciliationGuard', () => {
	it('retries with exponential backoff below maxAttempts and dead-letters at maxAttempts', async () => {
		const recorded: DeadLetterRecord[] = [];
		const sink: DeadLetterSink = {
			recordDeadLetter: vi.fn(async (record) => {
				recorded.push(record);
			}),
		};

		const guard = new BoundedReconciliationGuard(
			DEFAULT_RECONCILIATION_RETRY_POLICY,
			sink,
			redactor,
			noopBlobStore,
		);

		const first = await guard.evaluateAttempt({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			priorAttempts: 0,
			error: { message: 'worker OOM' },
		});
		expect(first).toEqual({ action: 'retry', attempt: 1, backoffMs: 1_000 });

		const second = await guard.evaluateAttempt({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			priorAttempts: 1,
			error: { message: 'worker OOM' },
		});
		expect(second).toEqual({ action: 'retry', attempt: 2, backoffMs: 2_000 });
		expect(recorded).toHaveLength(0);

		const third = await guard.evaluateAttempt({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			priorAttempts: 2,
			error: { message: 'failed with Bearer secret999', code: 'POISON_PILL' },
		});
		expect(third.action).toBe('dead_letter');
		expect(recorded).toHaveLength(1);
		expect(recorded[0].attempts).toBe(3);
		expect(recorded[0].lastError.kind).toBe('inline');
		if (recorded[0].lastError.kind === 'inline') {
			expect(recorded[0].lastError.redacted).toBe(true);
			expect(recorded[0].lastError.value.message).toBe('failed with Bearer [REDACTED]');
		}
	});

	it('still dead-letters when error exceeds hard limit or blobStore fails, and rejects invalid policies', async () => {
		const recordDeadLetter = vi.fn().mockResolvedValue(undefined);
		const guard = new BoundedReconciliationGuard(
			DEFAULT_RECONCILIATION_RETRY_POLICY,
			{ recordDeadLetter },
			redactor,
			noopBlobStore,
		);

		const oversized = await guard.evaluateAttempt({
			executionId: 'exec-poison-1',
			workflowId: 'wf-1',
			priorAttempts: 2,
			error: { message: 'E'.repeat(70 * 1024), code: 'POISON' },
		});
		expect(oversized.action).toBe('dead_letter');

		const failingStore: PayloadBlobStore = {
			put: async () => {
				throw new Error('ECONNREFUSED');
			},
			get: async () => {
				throw new Error('ECONNREFUSED');
			},
		};
		const outageGuard = new BoundedReconciliationGuard(
			DEFAULT_RECONCILIATION_RETRY_POLICY,
			{ recordDeadLetter },
			redactor,
			failingStore,
		);
		const outage = await outageGuard.evaluateAttempt({
			executionId: 'exec-poison-2',
			workflowId: 'wf-1',
			priorAttempts: 2,
			error: { message: 'M'.repeat(8 * 1024) },
		});
		expect(outage.action).toBe('dead_letter');
		expect(recordDeadLetter).toHaveBeenCalledTimes(2);

		expect(
			() =>
				new BoundedReconciliationGuard(
					{ maxAttempts: Number.POSITIVE_INFINITY, baseBackoffMs: -1, maxBackoffMs: 1000 },
					{ recordDeadLetter },
					redactor,
					noopBlobStore,
				),
		).toThrow(RangeError);
	});
});
