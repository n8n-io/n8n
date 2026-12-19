import { describe, expect, it } from 'vitest';

import { UnexpectedError } from '../../common';
import { assertValidStalenessThresholds, MAX_STALENESS_THRESHOLD_MS } from '../staleness';

const MAX_DATE_MS = 8_640_000_000_000_000;

describe('assertValidStalenessThresholds', () => {
	it.each([
		['Number.MAX_SAFE_INTEGER', Number.MAX_SAFE_INTEGER],
		['MAX_DATE_MS', MAX_DATE_MS],
		['one millisecond past the maximum threshold', MAX_STALENESS_THRESHOLD_MS + 1],
	])('rejects queuedMs when it is %s', (_label, queuedMs) => {
		expect(() => assertValidStalenessThresholds({ queuedMs, runningStepMs: 60_000 })).toThrow(
			UnexpectedError,
		);
		expect(() => assertValidStalenessThresholds({ queuedMs, runningStepMs: 60_000 })).toThrow(
			`The staleness threshold "queuedMs" must be at most ${MAX_STALENESS_THRESHOLD_MS} milliseconds`,
		);
	});

	it('rejects runningStepMs and errorWorkflowPendingMs when they exceed the maximum threshold', () => {
		expect(() =>
			assertValidStalenessThresholds({
				queuedMs: 60_000,
				runningStepMs: MAX_STALENESS_THRESHOLD_MS + 1,
			}),
		).toThrow(
			`The staleness threshold "runningStepMs" must be at most ${MAX_STALENESS_THRESHOLD_MS} milliseconds`,
		);

		expect(() =>
			assertValidStalenessThresholds({
				queuedMs: 60_000,
				runningStepMs: 60_000,
				errorWorkflowPendingMs: Number.MAX_SAFE_INTEGER,
			}),
		).toThrow(
			`The staleness threshold "errorWorkflowPendingMs" must be at most ${MAX_STALENESS_THRESHOLD_MS} milliseconds`,
		);
	});

	it('accepts the maximum supported threshold and keeps later Date writes valid', () => {
		expect(() =>
			assertValidStalenessThresholds({
				queuedMs: MAX_STALENESS_THRESHOLD_MS,
				runningStepMs: MAX_STALENESS_THRESHOLD_MS,
				errorWorkflowPendingMs: MAX_STALENESS_THRESHOLD_MS,
			}),
		).not.toThrow();

		expect(() => new Date(Date.now() + MAX_STALENESS_THRESHOLD_MS).toISOString()).not.toThrow();
	});
});
