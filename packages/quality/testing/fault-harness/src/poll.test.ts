import { poll } from './poll';

describe('poll', () => {
	test('returns the first value that isDone accepts', async () => {
		let reads = 0;
		const value = await poll(
			async () => ++reads,
			(n) => n === 3,
			5_000,
			1,
		);
		expect(value).toBe(3);
	});

	test('returns the last value after the timeout', async () => {
		let reads = 0;
		const value = await poll(
			async () => ++reads,
			() => false,
			20,
			5,
		);
		expect(value).toBeGreaterThan(1);
		expect(value).toBe(reads);
	});
});
