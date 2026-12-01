import type { IDataObject, INodeExecutionData } from 'n8n-workflow';

import { checkInput, findMatches } from '../../GenericFunctions';

describe('Test Compare Datasets Node utils', () => {
	it('test checkInput', () => {
		const input1 = [
			{ json: {} },
			{
				json: {
					name: 'Test',
					age: 30,
				},
			},
			{
				json: {
					name: 'Test2',
					age: 30,
				},
			},
		];

		expect(checkInput(input1).length).toEqual(2);

		const input2: INodeExecutionData[] = [{ json: {} }];

		expect(checkInput(input2).length).toEqual(0);

		const input3 = undefined;

		expect(checkInput(input3 as unknown as INodeExecutionData[]).length).toEqual(0);
	});
});

describe('findMatches with dot notation skip fields', () => {
	const compare = (inputA: IDataObject, inputB: IDataObject, options: IDataObject) => {
		const [, same, different] = findMatches(
			[{ json: inputA }],
			[{ json: inputB }],
			[{ field1: 'id', field2: 'id' }],
			{ nodeVersion: 2.3, resolve: 'includeBoth', ...options },
		);

		expect(same).toHaveLength(0);
		expect(different).toHaveLength(1);
		return different[0].json;
	};

	it('should skip the nested path and keep a literal key with the same spelling', () => {
		const result = compare(
			{ id: 1, meta: { stats: { at: 1 }, 'stats.at': 'paid' } },
			{ id: 1 },
			{ fuzzyCompare: true, skipFields: 'meta.stats.at' },
		);

		expect(result.different).toEqual({
			meta: { inputA: { stats: {}, 'stats.at': 'paid' }, inputB: null },
		});
		expect(result.skipped).toEqual({
			meta: { inputA: { stats: { at: 1 } }, inputB: { stats: {} } },
		});
	});

	it.each([2.1, 2.2, 2.3])(
		'should skip the nested path on both inputs in version %s',
		(nodeVersion) => {
			const result = compare(
				{ id: 1, meta: { stats: { at: 1 }, 'stats.at': 'paid' } },
				{ id: 1, meta: { stats: { at: 2 }, 'stats.at': 'unpaid' } },
				{ nodeVersion, skipFields: 'meta.stats.at' },
			);

			expect(result.different).toEqual({
				meta: {
					inputA: { stats: {}, 'stats.at': 'paid' },
					inputB: { stats: {}, 'stats.at': 'unpaid' },
				},
			});
			expect(result.skipped).toEqual({
				meta: { inputA: { stats: { at: 1 } }, inputB: { stats: { at: 2 } } },
			});
		},
	);

	it('should skip a literal key selected with bracket notation', () => {
		const result = compare(
			{ id: 1, meta: { stats: { at: 1 }, 'stats.at': 'paid' } },
			{ id: 1, meta: { stats: { at: 2 }, 'stats.at': 'unpaid' } },
			{ skipFields: 'meta["stats.at"]' },
		);

		expect(result.different).toEqual({
			meta: { inputA: { stats: { at: 1 } }, inputB: { stats: { at: 2 } } },
		});
		expect(result.skipped).toEqual({
			meta: { inputA: { 'stats.at': 'paid' }, inputB: { 'stats.at': 'unpaid' } },
		});
	});

	it('should skip a top level key that has the same name as the path', () => {
		const result = compare(
			{ id: 1, 'meta.stats.at': 'x', meta: { stats: { at: 1 } } },
			{ id: 1, 'meta.stats.at': 'y', meta: { stats: { at: 2 } } },
			{ skipFields: 'meta.stats.at' },
		);

		expect(result.different).toEqual({
			meta: { inputA: { stats: { at: 1 } }, inputB: { stats: { at: 2 } } },
		});
		expect(result.skipped).toEqual({ 'meta.stats.at': { inputA: 'x', inputB: 'y' } });
	});

	it('should resolve the path separately for each input', () => {
		const result = compare(
			{ id: 1, 'meta.stats.at': 'x', meta: { stats: { at: 1 } } },
			{ id: 1, meta: { stats: { at: 2 } } },
			{ skipFields: 'meta.stats.at' },
		);

		expect(result.different).toEqual({
			meta: { inputA: { stats: { at: 1 } }, inputB: { stats: {} } },
		});
		expect(result.skipped).toEqual({
			'meta.stats.at': { inputA: 'x', inputB: null },
			meta: { inputA: {}, inputB: { stats: { at: 2 } } },
		});
	});

	it('should skip the nested path when the field repeats after the top level key', () => {
		const result = compare(
			{ id: 1, x: 1, 'meta.stats.at': 'x', meta: { stats: { at: 1 } } },
			{ id: 1, x: 2, 'meta.stats.at': 'y', meta: { stats: { at: 2 } } },
			{ skipFields: 'meta.stats.at, meta.stats.at' },
		);

		expect(result.different).toEqual({
			x: { inputA: 1, inputB: 2 },
			meta: { inputA: { stats: {} }, inputB: { stats: {} } },
		});
		expect(result.skipped).toEqual({
			'meta.stats.at': { inputA: 'x', inputB: 'y' },
			meta: { inputA: { stats: { at: 1 } }, inputB: { stats: { at: 2 } } },
		});
	});

	it('should keep every skipped value when the paths overlap', () => {
		const result = compare(
			{ id: 1, meta: { stats: { at: 1, by: 'a' }, x: 1 } },
			{ id: 1, meta: { stats: 'paid', x: 2 } },
			{ skipFields: 'meta.stats, meta.stats.at' },
		);

		expect(result.different).toEqual({ meta: { inputA: { x: 1 }, inputB: { x: 2 } } });
		expect(result.skipped).toEqual({
			meta: { inputA: { stats: { at: 1, by: 'a' } }, inputB: { stats: 'paid' } },
		});
	});

	it('should not apply the path to a field whose name is a prefix of its parent', () => {
		const result = compare(
			{ id: 1, code: 'old', codeDetails: { stamp: 1 } },
			{ id: 1, code: 'new', codeDetails: { stamp: 2 } },
			{ skipFields: 'codeDetails.stamp' },
		);

		expect(result.different).toEqual({
			code: { inputA: 'old', inputB: 'new' },
			codeDetails: { inputA: {}, inputB: {} },
		});
		expect(result.skipped).toEqual({
			codeDetails: { inputA: { stamp: 1 }, inputB: { stamp: 2 } },
		});
	});

	it('should skip a path that contains an array index', () => {
		const result = compare(
			{ id: 1, items: [{ price: 1, sku: 'a' }] },
			{ id: 1, items: [{ price: 2, sku: 'b' }] },
			{ skipFields: 'items[0].price' },
		);

		expect(result.different).toEqual({
			items: { inputA: [{ sku: 'a' }], inputB: [{ sku: 'b' }] },
		});
		expect(result.skipped).toEqual({
			items: { inputA: { 0: { price: 1 } }, inputB: { 0: { price: 2 } } },
		});
	});

	it('should not report inherited properties as skipped values', () => {
		const result = compare({ id: 1, list: [1] }, { id: 1, list: [2] }, { skipFields: 'list.at' });

		expect(result.different).toEqual({ list: { inputA: [1], inputB: [2] } });
		expect(result.skipped).toEqual({ list: { inputA: {}, inputB: {} } });
	});
});
