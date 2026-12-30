import { UnexpectedError } from '@n8n/errors';

import { backoffSeconds, jitteredRuntimeBackoffSeconds } from '../claim-backoff';

describe('backoffSeconds', () => {
	it.each([
		{ attempt: 1, base: 5, expected: 5 },
		{ attempt: 2, base: 5, expected: 10 },
		{ attempt: 3, base: 5, expected: 20 },
		{ attempt: 4, base: 5, expected: 40 },
		{ attempt: 7, base: 5, expected: 300 },
		{ attempt: 1000, base: 5, expected: 300 },
		{ attempt: 3, base: 300, expected: 300 },
	])(
		'returns $expected seconds for attempt $attempt with base $base and maximum 300',
		({ attempt, base, expected }) => {
			expect(backoffSeconds(attempt, base, 300)).toBe(expected);
		},
	);

	it.each([0, -1, 1.5, Number.NaN])('throws for the attempt %s', (attempt) => {
		expect(() => backoffSeconds(attempt, 5, 300)).toThrow(UnexpectedError);
	});
});

describe('jitteredRuntimeBackoffSeconds', () => {
	it.each([
		{ base: 10, random: 0, expected: 8 },
		{ base: 10, random: 0.5, expected: 10 },
		{ base: 10, random: 1, expected: 12 },
		{ base: 5, random: 0.25, expected: 4.5 },
	])(
		'runtime backoff of $base seconds is $expected when the jitter source returns $random',
		({ base, random, expected }) => {
			expect(jitteredRuntimeBackoffSeconds(base, random)).toBeCloseTo(expected, 10);
		},
	);
});
