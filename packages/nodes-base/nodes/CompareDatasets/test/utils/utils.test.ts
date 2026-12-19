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

		const reversed = compare(
			{ id: 1, meta: { stats: { at: 2 } } },
			{ id: 1, 'meta.stats.at': 'x', meta: { stats: { at: 1 } } },
			{ skipFields: 'meta.stats.at' },
		);

		expect(reversed.different).toEqual({
			meta: { inputA: { stats: {} }, inputB: { stats: { at: 1 } } },
		});
		expect(reversed.skipped).toEqual({
			'meta.stats.at': { inputA: null, inputB: 'x' },
			meta: { inputA: { stats: { at: 2 } }, inputB: {} },
		});
	});

	it('should only report values that the comparison removed', () => {
		const result = compare(
			{ id: 1, meta: { list: [1, 2], x: 1 } },
			{ id: 1, meta: { list: [1, 3], x: 2 } },
			{ skipFields: 'meta.list.length' },
		);

		expect(result.different).toEqual({
			meta: { inputA: { list: [1, 2], x: 1 }, inputB: { list: [1, 3], x: 2 } },
		});
		expect(result.skipped).toEqual({ meta: { inputA: { list: {} }, inputB: { list: {} } } });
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

	it('should report a bracket path under a parent field', () => {
		const result = compare(
			{ id: 1, meta: { status: 'paid', note: 'a' } },
			{ id: 1, meta: { status: 'unpaid', note: 'b' } },
			{ skipFields: 'meta["status"]' },
		);

		expect(result.different).toEqual({ meta: { inputA: { note: 'a' }, inputB: { note: 'b' } } });
		expect(result.skipped).toEqual({
			meta: { inputA: { status: 'paid' }, inputB: { status: 'unpaid' } },
		});
	});

	it('should skip a top level field selected with bracket notation', () => {
		const result = compare(
			{ id: 1, status: 'paid', x: 1 },
			{ id: 1, status: 'unpaid', x: 2 },
			{ skipFields: '["status"]' },
		);

		expect(result.different).toEqual({ x: { inputA: 1, inputB: 2 } });
		expect(result.skipped).toEqual({ status: { inputA: 'paid', inputB: 'unpaid' } });
	});

	it('should not throw for a bracket path on a field that is not an object', () => {
		const result = compare(
			{ id: 1, code: 'old' },
			{ id: 1, code: 'new' },
			{ skipFields: 'code[0], ["code"].x' },
		);

		expect(result.different).toEqual({ code: { inputA: 'old', inputB: 'new' } });
	});

	it('should not change the input items', () => {
		const inputA = { id: 1, items: [1, 2], meta: { tags: ['x', 'y'] } };
		const inputB = { id: 1, items: [1, 3], meta: { tags: ['x', 'z'] } };

		findMatches([{ json: inputA }], [{ json: inputB }], [{ field1: 'id', field2: 'id' }], {
			nodeVersion: 2.3,
			resolve: 'preferInput1',
			skipFields: 'items[0], meta["tags"][0]',
		});

		expect(inputA).toEqual({ id: 1, items: [1, 2], meta: { tags: ['x', 'y'] } });
		expect(inputB).toEqual({ id: 1, items: [1, 3], meta: { tags: ['x', 'z'] } });
		expect(0 in inputA.items).toBe(true);
	});

	it('should not change built in prototypes', () => {
		const builtInKeys = () =>
			[Object.prototype.valueOf, Object.prototype.toString].map((fn) =>
				Object.getOwnPropertyNames(fn),
			);
		const before = builtInKeys();

		const result = compare(
			{ id: 1, items: { a: 1 }, meta: { toString: { call: 'changed' } } },
			{ id: 1, items: { a: 2 } },
			{ skipFields: 'items.valueOf, items.valueOf.x, meta.toString.call' },
		);

		expect(builtInKeys()).toEqual(before);
		expect(result.different).toEqual({
			items: { inputA: { a: 1 }, inputB: { a: 2 } },
			meta: { inputA: { toString: {} }, inputB: null },
		});
	});

	it('should keep a field named __proto__ as data in the report', () => {
		const result = compare(
			JSON.parse('{"id":1,"__proto__":{"x":1}}') as IDataObject,
			JSON.parse('{"id":1,"__proto__":{"x":2}}') as IDataObject,
			{},
		);
		const different = result.different as IDataObject;

		expect(Object.getPrototypeOf(different)).toBe(Object.prototype);
		expect(Object.getOwnPropertyDescriptor(different, '__proto__')?.value).toEqual({
			inputA: { x: 1 },
			inputB: { x: 2 },
		});
	});

	it('should report a removed nested field named __proto__', () => {
		const result = compare(
			JSON.parse('{"id":1,"__proto__":{"r":1},"meta":{"__proto__":{"x":1},"y":1}}') as IDataObject,
			JSON.parse('{"id":1,"__proto__":{"r":1},"meta":{"__proto__":{"x":2},"y":2}}') as IDataObject,
			{ skipFields: 'meta.__proto__' },
		);
		const skippedMeta = (result.skipped as IDataObject).meta as IDataObject;
		const skippedA = skippedMeta.inputA as IDataObject;

		expect(result.different).toEqual({ meta: { inputA: { y: 1 }, inputB: { y: 2 } } });
		expect(Object.getPrototypeOf(skippedA)).toBe(Object.prototype);
		expect(Object.getOwnPropertyDescriptor(skippedA, '__proto__')?.value).toEqual({ x: 1 });
		expect(
			Object.getOwnPropertyDescriptor(skippedMeta.inputB as IDataObject, '__proto__')?.value,
		).toEqual({ x: 2 });
	});

	it('should treat a missing field with a built in name as missing', () => {
		const [, same] = findMatches(
			[{ json: { id: 1, constructor: '' } }],
			[{ json: { id: 1 } }],
			[{ field1: 'id', field2: 'id' }],
			{ nodeVersion: 2.3, resolve: 'includeBoth', fuzzyCompare: true },
		);
		expect(same).toHaveLength(1);

		const result = compare({ id: 1, valueOf: 'x' }, { id: 1 }, { fuzzyCompare: true });
		expect(result.different).toEqual({ valueOf: { inputA: 'x', inputB: null } });
	});

	it('should not report inherited properties as skipped values', () => {
		const result = compare({ id: 1, list: [1] }, { id: 1, list: [2] }, { skipFields: 'list.at' });

		expect(result.different).toEqual({ list: { inputA: [1], inputB: [2] } });
		expect(result.skipped).toEqual({ list: { inputA: {}, inputB: {} } });
	});
});
