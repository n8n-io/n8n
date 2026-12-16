import { describe, expect, it } from 'vitest';

import type { RetryPolicy } from '../../graph';
import { continuesPastFailure, type FailedRun, nextRunAt, shouldRetry } from '../retry-policy';

const policy: RetryPolicy = { retryOn: 'any-error', stopAfter: { attempts: 3 } };
const run = (overrides: Partial<FailedRun> = {}): FailedRun => ({
	attempt: 1,
	error: { name: 'Error', message: 'boom' },
	resumeCause: null,
	outputs: [[{ json: { passed: 'through' } }]],
	...overrides,
});

describe('shouldRetry', () => {
	it('retries any error while the step has attempts left', () => {
		expect(shouldRetry(policy, run({ attempt: 1 }))).toBe(true);
		expect(shouldRetry(policy, run({ attempt: 2 }))).toBe(true);
		expect(shouldRetry(policy, run({ attempt: 3 }))).toBe(false);
	});

	it('does not retry without a policy', () => {
		expect(shouldRetry(undefined, run())).toBe(false);
	});

	it('does not retry an error that the engine wrote itself', () => {
		expect(
			shouldRetry(policy, run({ error: { name: 'Error', message: 'gone', origin: 'engine' } })),
		).toBe(false);
	});

	it('retries a step whose sub-execution failed, as any failed step', () => {
		const resumeCause = {
			kind: 'subExecution',
			executionId: 'child',
			status: 'failed',
			error: { name: 'Error', message: 'child failed' },
		} as const;

		expect(shouldRetry(policy, run({ resumeCause }))).toBe(true);
	});

	it('does not retry a step whose sub-execution was cancelled', () => {
		const resumeCause = {
			kind: 'subExecution',
			executionId: 'child',
			status: 'cancelled',
			error: { name: 'Error', message: 'child cancelled' },
		} as const;

		expect(shouldRetry(policy, run({ resumeCause }))).toBe(false);
	});

	it('does not retry when the policy names an error class that it does not know', () => {
		// A stored record that a later engine version wrote.
		const later = { ...policy, retryOn: 'safe-errors' } as unknown as RetryPolicy;

		expect(shouldRetry(later, run())).toBe(false);
	});
});

describe('continuesPastFailure', () => {
	const continuing: RetryPolicy = { ...policy, onExhausted: 'continue' };

	it('goes on past the failure when the policy says so', () => {
		expect(continuesPastFailure(continuing, run())).toBe(true);
	});

	it('fails without a policy, or when the policy fails after the last run', () => {
		expect(continuesPastFailure(undefined, run())).toBe(false);
		expect(continuesPastFailure(policy, run())).toBe(false);
		expect(continuesPastFailure({ ...policy, onExhausted: 'fail' }, run())).toBe(false);
	});

	it('never goes on past an error that the engine wrote itself', () => {
		expect(
			continuesPastFailure(
				continuing,
				run({ error: { name: 'Error', message: 'gone', origin: 'engine' } }),
			),
		).toBe(false);
	});

	it('ends the execution when the failure has no outputs to continue with', () => {
		// The node never ran, for example because its type is not installed.
		expect(continuesPastFailure(continuing, run({ outputs: null }))).toBe(false);
	});

	it('goes on past a failure that the node returned, as v1 accepts its last try', () => {
		const returned = run({ error: { name: 'Error', message: 'item', returnedOutputs: true } });

		expect(continuesPastFailure(policy, returned)).toBe(true);
	});

	it('goes on past a step whose sub-execution was cancelled', () => {
		const resumeCause = {
			kind: 'subExecution',
			executionId: 'child',
			status: 'cancelled',
			error: { name: 'Error', message: 'child cancelled' },
		} as const;

		expect(continuesPastFailure(continuing, run({ resumeCause }))).toBe(true);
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
