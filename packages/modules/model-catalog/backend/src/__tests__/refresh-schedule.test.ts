import { nextFreshUntil, nextRetryAt } from '../refresh-schedule';

const MINUTE = 60_000;
const NOW = 1_000_000;

const low = () => 0;
const middle = () => 0.5;
const high = () => 1;

describe('nextFreshUntil', () => {
	it('is one hour from now, plus or minus 10 %', () => {
		expect(nextFreshUntil(NOW, low)).toBe(NOW + 54 * MINUTE);
		expect(nextFreshUntil(NOW, middle)).toBe(NOW + 60 * MINUTE);
		expect(nextFreshUntil(NOW, high)).toBe(NOW + 66 * MINUTE);
	});
});

describe('nextRetryAt', () => {
	it.each([
		[1, 1],
		[2, 2],
		[3, 4],
		[5, 16],
		[6, 30],
		[1000, 30],
	])('after %i failure(s), waits %i minute(s)', (failureCount, minutes) => {
		expect(nextRetryAt(NOW, failureCount, middle)).toBe(NOW + minutes * MINUTE);
	});

	it('adds plus or minus 20 %', () => {
		expect(nextRetryAt(NOW, 1, low)).toBe(NOW + 0.8 * MINUTE);
		expect(nextRetryAt(NOW, 1, high)).toBe(NOW + 1.2 * MINUTE);
	});

	it('treats a count below 1 as the first failure', () => {
		expect(nextRetryAt(NOW, 0, middle)).toBe(NOW + MINUTE);
	});
});
