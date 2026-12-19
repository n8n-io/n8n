import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UnexpectedError } from '../../common';
import { assertValidStalenessThresholds } from '../staleness';

const FIXED_NOW = 1_700_000_000_000;
const MAX_DATE_MS = 8_640_000_000_000_000;
const MAX_VALID_THRESHOLD_MS = 8_638_300_000_000_000; // MAX_DATE_MS - FIXED_NOW

describe('assertValidStalenessThresholds', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(FIXED_NOW);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		['Number.MAX_SAFE_INTEGER', Number.MAX_SAFE_INTEGER],
		['MAX_DATE_MS', MAX_DATE_MS],
		['one millisecond past the Date limit', MAX_VALID_THRESHOLD_MS + 1],
	])('rejects queuedMs when it is %s', (_label, queuedMs) => {
		expect(() => assertValidStalenessThresholds({ queuedMs, runningStepMs: 60_000 })).toThrow(
			UnexpectedError,
		);
		expect(() => assertValidStalenessThresholds({ queuedMs, runningStepMs: 60_000 })).toThrow(
			'The staleness threshold "queuedMs" must not overflow Date when added to the current time',
		);
	});

	it('rejects runningStepMs and errorWorkflowPendingMs when they overflow Date', () => {
		expect(() =>
			assertValidStalenessThresholds({
				queuedMs: 60_000,
				runningStepMs: MAX_VALID_THRESHOLD_MS + 1,
			}),
		).toThrow(
			'The staleness threshold "runningStepMs" must not overflow Date when added to the current time',
		);

		expect(() =>
			assertValidStalenessThresholds({
				queuedMs: 60_000,
				runningStepMs: 60_000,
				errorWorkflowPendingMs: Number.MAX_SAFE_INTEGER,
			}),
		).toThrow(
			'The staleness threshold "errorWorkflowPendingMs" must not overflow Date when added to the current time',
		);
	});

	it('accepts the largest threshold that stays within the Date limit', () => {
		expect(() =>
			assertValidStalenessThresholds({
				queuedMs: MAX_VALID_THRESHOLD_MS,
				runningStepMs: MAX_VALID_THRESHOLD_MS,
				errorWorkflowPendingMs: MAX_VALID_THRESHOLD_MS,
			}),
		).not.toThrow();
	});
});
