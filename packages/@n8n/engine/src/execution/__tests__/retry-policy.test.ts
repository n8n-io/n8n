import { describe, expect, it } from 'vitest';

import type { GraphNode, RetryPolicy } from '../../graph';
import { nextRunAt, retryByNodePolicy, shouldRetry } from '../retry-policy';
import type { StepRecord } from '../step-store';

const policy: RetryPolicy = { retryOn: 'any-error', stopAfter: { attempts: 3 } };

describe('shouldRetry', () => {
	it('retries while the step has attempts left', () => {
		expect(shouldRetry(policy, 1)).toBe(true);
		expect(shouldRetry(policy, 2)).toBe(true);
		expect(shouldRetry(policy, 3)).toBe(false);
	});

	it('does not retry when the policy names an error class that it does not know', () => {
		// A stored record that a later engine version wrote.
		const later = { ...policy, retryOn: 'safe-errors' } as unknown as RetryPolicy;

		expect(shouldRetry(later, 1)).toBe(false);
	});
});

describe('nextRunAt', () => {
	const now = Date.parse('2026-12-14T10:00:00.000Z');

	it('adds the initial delay to now', () => {
		expect(nextRunAt({ ...policy, initialDelayMs: 1_500 }, now)).toBe('2026-12-14T10:00:01.500Z');
	});

	it('runs again at once without a delay', () => {
		expect(nextRunAt(policy, now)).toBe('2026-12-14T10:00:00.000Z');
	});
});

describe('retryByNodePolicy', () => {
	const node = (retryPolicy?: RetryPolicy): GraphNode => ({
		id: 'a',
		name: 'A',
		type: 'v1-node',
		...(retryPolicy ? { retryPolicy } : {}),
	});
	const step = { attempt: 1 } as StepRecord;

	it('runs a failed step again when the policy of its node gives it another run', () => {
		expect(retryByNodePolicy(node(policy), step)).toEqual(expect.any(String));
	});

	it('never runs a step again when its node has no policy', () => {
		expect(retryByNodePolicy(node(), step)).toBeUndefined();
	});

	it('does not run a step again when it used its last attempt', () => {
		expect(retryByNodePolicy(node(policy), { ...step, attempt: 3 })).toBeUndefined();
	});
});
