import { UnexpectedError } from '@n8n/errors';

import { backoffSeconds } from '../claim-backoff';

describe('backoffSeconds', () => {
	it.each([
		{ attempt: 1, expected: 5 },
		{ attempt: 2, expected: 10 },
		{ attempt: 3, expected: 20 },
		{ attempt: 4, expected: 40 },
	])('returns $expected seconds for attempt $attempt', ({ attempt, expected }) => {
		expect(backoffSeconds(attempt, 5, 300)).toBe(expected);
	});

	it('stops at the maximum', () => {
		expect(backoffSeconds(7, 5, 300)).toBe(300);
		expect(backoffSeconds(1000, 5, 300)).toBe(300);
	});

	it('returns the maximum when the base equals it', () => {
		expect(backoffSeconds(3, 300, 300)).toBe(300);
	});

	it.each([0, -1, 1.5, Number.NaN])('throws for the attempt %s', (attempt) => {
		expect(() => backoffSeconds(attempt, 5, 300)).toThrow(UnexpectedError);
	});
});
