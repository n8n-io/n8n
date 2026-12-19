import { isLessThan } from '../utils';

const compare = (a: unknown, b: unknown) => (isLessThan(a, b) ? -1 : isLessThan(b, a) ? 1 : 0);

const permutations = (values: unknown[]): unknown[][] =>
	values.length <= 1
		? [values]
		: values.flatMap((value, i) =>
				permutations([...values.slice(0, i), ...values.slice(i + 1)]).map((rest) => [
					value,
					...rest,
				]),
			);

describe('Sort, isLessThan', () => {
	it.each([
		['apple', 'banana'],
		['apple', null],
		['apple', undefined],
		['5', null],
		['', null],
		[3, null],
		[-1, null],
		[0, null],
		[false, null],
		[null, undefined],
		[3, undefined],
		[1, '2'],
	])('should sort %j before %j', (a, b) => {
		expect(isLessThan(a, b)).toBe(true);
		expect(isLessThan(b, a)).toBe(false);
	});

	it('should return false for two equal null values', () => {
		expect(isLessThan(null, null)).toBe(false);
		expect(isLessThan(undefined, undefined)).toBe(false);
	});

	it.each([
		[
			[null, '2', 1, '5', 3],
			[1, '2', 3, '5', null],
		],
		[
			['5', 'a', null],
			['5', 'a', null],
		],
		[
			['cherry', null, undefined, 'apple', null],
			['apple', 'cherry', null, null, undefined],
		],
	])('should sort %j to %j for every input order', (values, expected) => {
		for (const input of permutations(values)) {
			expect([...input].sort(compare)).toEqual(expected);
		}
	});
});
