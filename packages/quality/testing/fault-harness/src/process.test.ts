import { until } from './process';

describe('until', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns when the check holds after the deadline has passed', async () => {
		vi.useFakeTimers();
		const check = async () => {
			vi.advanceTimersByTime(30);
			return true;
		};
		await expect(until('slow', check, 5)).resolves.toEqual(expect.any(Number));
	});

	it('throws when the check never holds', async () => {
		await expect(until('never', async () => false, 20, 5)).rejects.toThrow(
			'never not reached in 20ms',
		);
	});
});
