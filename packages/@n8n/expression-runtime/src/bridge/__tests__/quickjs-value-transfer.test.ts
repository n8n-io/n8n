import { describe, expect, it } from 'vitest';

import { unwrapSentinels } from '../quickjs-value-transfer';

describe('unwrapSentinels', () => {
	it('rebuilds a sparse array from its length and its entries', () => {
		const result = unwrapSentinels({
			__isSparseArray: true,
			__length: 3,
			__entries: [
				[0, 1],
				[2, 3],
			],
		}) as unknown[];

		expect(result).toHaveLength(3);
		expect(1 in result).toBe(false);
		expect(result[0]).toBe(1);
		expect(result[2]).toBe(3);
	});

	it.each([-1, 1.5, 2 ** 32, Number.NaN, Number.POSITIVE_INFINITY])(
		'keeps a sparse array marker with the length %s as plain data',
		(length) => {
			const marker = { __isSparseArray: true, __length: length, __entries: [[0, 1]] };

			expect(unwrapSentinels(marker)).toEqual(marker);
		},
	);

	it.each([
		{ label: 'a named key', index: '__proto__' },
		{ label: 'a string index', index: '0' },
		{ label: 'a negative index', index: -1 },
		{ label: 'a fractional index', index: 0.5 },
		{ label: 'an index at the length', index: 2 },
	])('skips a sparse array entry with $label', ({ index }) => {
		const result = unwrapSentinels({
			__isSparseArray: true,
			__length: 2,
			__entries: [
				[index, { value: 1 }],
				[1, 'kept'],
			],
		}) as unknown[];

		expect(Object.getPrototypeOf(result)).toBe(Array.prototype);
		expect(Object.keys(result)).toEqual(['1']);
		expect(result).toHaveLength(2);
		expect(result[1]).toBe('kept');
	});

	it('skips a sparse array entry that is not a pair', () => {
		const result = unwrapSentinels({
			__isSparseArray: true,
			__length: 2,
			__entries: [null, 'x', [1, 'kept']],
		}) as unknown[];

		expect(Object.keys(result)).toEqual(['1']);
	});
});
