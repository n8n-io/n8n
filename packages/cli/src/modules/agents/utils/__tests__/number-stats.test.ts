import { average, max, median } from '../number-stats';

describe('number-stats', () => {
	describe('max', () => {
		it('returns 0 for an empty list', () => {
			expect(max([])).toBe(0);
		});

		it('returns the only value', () => {
			expect(max([7])).toBe(7);
		});

		it('returns the largest value of an unsorted list', () => {
			expect(max([3, 9, 1])).toBe(9);
		});

		it('handles a very large array', () => {
			expect(max(Array.from({ length: 500_000 }, (_, index) => index))).toBe(499_999);
		});
	});

	describe('median', () => {
		it('returns 0 for an empty list', () => {
			expect(median([])).toBe(0);
		});

		it('returns the only value', () => {
			expect(median([4])).toBe(4);
		});

		it('returns the middle value of an odd list', () => {
			expect(median([9, 1, 5])).toBe(5);
		});

		it('returns the mean of the two middle values of an even list', () => {
			expect(median([4, 1, 3, 2])).toBe(2.5);
		});

		it('sorts numerically, not as text', () => {
			expect(median([10, 9, 100])).toBe(10);
		});

		it('does not change the input', () => {
			const values = [3, 1, 2];

			median(values);

			expect(values).toEqual([3, 1, 2]);
		});

		it('rounds to 2 decimals', () => {
			expect(median([0.333, 0.334])).toBe(0.33);
		});
	});

	describe('average', () => {
		it('returns 0 for an empty list', () => {
			expect(average([])).toBe(0);
		});

		it('returns the only value', () => {
			expect(average([4])).toBe(4);
		});

		it('returns the mean of the values', () => {
			expect(average([1, 2, 6])).toBe(3);
		});

		it('rounds to 2 decimals', () => {
			expect(average([1, 1, 2])).toBe(1.33);
		});
	});
});
