import type { IDataObject, INodeExecutionData } from 'n8n-workflow';

import { findMatches } from '../../GenericFunctions';

const toItems = (values: IDataObject[]): INodeExecutionData[] =>
	values.map((json, item) => ({ json, pairedItem: { item } }));

const toJson = (items: INodeExecutionData[]) => items.map(({ json }) => json);

const options: IDataObject = { nodeVersion: 2.3, multipleMatches: 'first', resolve: 'includeBoth' };
const matchOnId = [{ field1: 'id', field2: 'id' }];

describe('Compare Datasets Node, findMatches', () => {
	it.each([
		{ fields: ['id'], fuzzyCompare: false },
		{ fields: ['status', 'id'], fuzzyCompare: false },
		{ fields: ['id'], fuzzyCompare: true },
		{ fields: ['status', 'id'], fuzzyCompare: true },
	])(
		'should not scan all items of input B for each item of input A ($fields, fuzzyCompare: $fuzzyCompare)',
		({ fields, fuzzyCompare }) => {
			const itemCount = 500;
			let reads = 0;

			const inputA = toItems(
				Array.from({ length: itemCount }, (_, i) => ({ status: 'active', id: `id-${i}` })),
			);
			const inputB = toItems(
				Array.from({ length: itemCount }, (_, i) =>
					Object.defineProperty({ status: 'active' }, 'id', {
						enumerable: true,
						get: () => {
							reads++;
							return `id-${itemCount - 1 - i}`;
						},
					}),
				),
			);

			const [onlyInA, same, different, onlyInB] = findMatches(
				inputA,
				inputB,
				fields.map((field) => ({ field1: field, field2: field })),
				{ ...options, fuzzyCompare },
			);

			expect(same).toHaveLength(itemCount);
			expect([onlyInA, different, onlyInB]).toEqual([[], [], []]);
			// a full scan needs about itemCount * itemCount / 2 = 125,000 reads
			expect(reads).toBeLessThan(itemCount * 20);
		},
	);

	it('should match each value only with an equal value of the same type', () => {
		const values = [1, '1', 0, '', false, true, null, 'a', { x: 1 }, [1]];
		const inputA = toItems(values.map((id) => ({ id })));
		const inputB = toItems([...values].reverse().map((id) => ({ id })));

		const [onlyInA, same, different, onlyInB] = findMatches(inputA, inputB, matchOnId, options);

		expect(toJson(same)).toEqual(values.map((id) => ({ id })));
		expect([onlyInA, different, onlyInB]).toEqual([[], [], []]);
	});

	it('should use the first matching item of input B, and report the others as unmatched', () => {
		const inputA = toItems([{ id: 1, name: 'a' }]);
		const inputB = toItems([
			{ id: 2, name: 'x' },
			{ id: 1, name: 'a' },
			{ id: 1, name: 'b' },
		]);

		const [, same, different, onlyInB] = findMatches(inputA, inputB, matchOnId, options);

		expect(toJson(same)).toEqual([{ id: 1, name: 'a' }]);
		expect(different).toEqual([]);
		expect(toJson(onlyInB)).toEqual([
			{ id: 2, name: 'x' },
			{ id: 1, name: 'b' },
		]);
	});

	it('should return all matches in the order of input B, when matching on several fields', () => {
		const inputA = toItems([{ id: 1, country: { code: 'IN' }, name: 'a' }]);
		const inputB = toItems([
			{ id: 1, country: { code: 'IN' }, name: 'b' },
			{ id: 1, country: { code: 'US' }, name: 'c' },
			{ id: 1, country: { code: 'IN' }, name: 'd' },
		]);

		const [onlyInA, , different, onlyInB] = findMatches(
			inputA,
			inputB,
			[...matchOnId, { field1: 'country.code', field2: 'country.code' }],
			{ ...options, multipleMatches: 'all', resolve: 'preferInput2' },
		);

		expect(onlyInA).toEqual([]);
		expect(toJson(different).map(({ name }) => name)).toEqual(['b', 'd']);
		expect(toJson(onlyInB).map(({ name }) => name)).toEqual(['c']);
	});

	it('should still match different types with fuzzy compare', () => {
		const [onlyInA, same, different, onlyInB] = findMatches(
			toItems([{ id: 1 }, { id: null }]),
			toItems([{ id: '' }, { id: '1' }]),
			matchOnId,
			{ ...options, fuzzyCompare: true },
		);

		expect(same).toHaveLength(2);
		expect([onlyInA, different, onlyInB]).toEqual([[], [], []]);
	});

	it.each([
		{ nodeVersion: 1, matching: [null, ''] },
		{ nodeVersion: 2, matching: [null, '', 0, '0'] },
	])(
		'should match null with $matching with fuzzy compare in version $nodeVersion',
		({ nodeVersion, matching }) => {
			const values = [null, '', 0, '0', false, 'false', 'null', 1];
			const [, , , onlyInB] = findMatches(
				toItems([{ id: null }]),
				toItems(values.map((id) => ({ id }))),
				matchOnId,
				{ ...options, nodeVersion, fuzzyCompare: true, multipleMatches: 'all' },
			);

			expect(toJson(onlyInB).map(({ id }) => id)).toEqual(
				values.filter((value) => !matching.includes(value as string)),
			);
		},
	);

	it('should keep the order of input B when fuzzy compare matches objects and their JSON strings', () => {
		const inputB = toItems([
			{ id: [1], b: 1 },
			{ id: '[1]', b: 2 },
			{ id: [1], b: 3 },
		]);
		const match = (multipleMatches: string) => {
			const [, , different] = findMatches(toItems([{ id: '[1]', b: 0 }]), inputB, matchOnId, {
				...options,
				fuzzyCompare: true,
				multipleMatches,
				resolve: 'preferInput2',
			});
			return toJson(different).map(({ b }) => b);
		};

		expect(match('all')).toEqual([1, 2, 3]);
		expect(match('first')).toEqual([1]);
	});
});
