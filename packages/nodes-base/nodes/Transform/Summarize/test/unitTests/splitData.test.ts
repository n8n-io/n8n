import {
	fieldValueGetter,
	aggregateAndSplitData,
	flattenAggregationResultToArray,
	flattenAggregationResultToObject,
	type Aggregations,
} from '../../utils';

describe('Test Summarize Node, aggregateAndSplitData', () => {
	test('should not convert strings to numbers', () => {
		const data = [
			{
				Sku: '012345',
				Warehouse: 'BER_0G',
				Qty: '1',
				_itemIndex: 0,
			},
			{
				Sku: '012345',
				Warehouse: 'BER_0L',
				Qty: '2',
				_itemIndex: 1,
			},
			{
				Sku: '06534563534',
				Warehouse: 'BER_0L',
				Qty: '1',
				_itemIndex: 2,
			},
		];

		const aggregations: Aggregations = [
			{
				aggregation: 'append',
				field: 'Warehouse',
				includeEmpty: true,
			},
		];

		const result = aggregateAndSplitData({
			splitKeys: ['Sku', 'Qty'],
			inputItems: data,
			fieldsToSummarize: aggregations,
			options: { continueIfFieldNotFound: true },
			getValue: fieldValueGetter(),
		});
		expect(result).toMatchSnapshot('result');
		expect(flattenAggregationResultToArray(result)).toMatchSnapshot('array');
	});

	test('should not convert numbers to strings', () => {
		const data = [
			{
				Sku: 12345,
				Warehouse: 'BER_0G',
				Qty: 1,
				_itemIndex: 0,
			},
			{
				Sku: 12345,
				Warehouse: 'BER_0L',
				Qty: 2,
				_itemIndex: 1,
			},
			{
				Sku: 6534563534,
				Warehouse: 'BER_0L',
				Qty: 1,
				_itemIndex: 2,
			},
		];

		const aggregations: Aggregations = [
			{
				aggregation: 'append',
				field: 'Warehouse',
				includeEmpty: true,
			},
		];

		const result = aggregateAndSplitData({
			splitKeys: ['Sku', 'Qty'],
			inputItems: data,
			fieldsToSummarize: aggregations,
			options: { continueIfFieldNotFound: true },
			getValue: fieldValueGetter(),
		});
		expect(result).toMatchSnapshot('result');
		expect(flattenAggregationResultToArray(result)).toMatchSnapshot('array');
	});

	test('should handle split field values containing spaces when convertKeysToString is not set', () => {
		const data = [
			{
				Product: 'Widget A',
				Warehouse: 'WH1',
				Qty: '5',
				_itemIndex: 0,
			},
			{
				Product: 'Widget B',
				Warehouse: 'WH2',
				Qty: '3',
				_itemIndex: 1,
			},
			{
				Product: 'Widget A',
				Warehouse: 'WH3',
				Qty: '2',
				_itemIndex: 2,
			},
		];

		const aggregations: Aggregations = [
			{
				aggregation: 'append',
				field: 'Warehouse',
				includeEmpty: true,
			},
		];

		const result = aggregateAndSplitData({
			splitKeys: ['Product'],
			inputItems: data,
			fieldsToSummarize: aggregations,
			options: { continueIfFieldNotFound: true },
			getValue: fieldValueGetter(),
		});

		expect(result).toMatchSnapshot('split-field-with-spaces-result');
		expect(flattenAggregationResultToArray(result)).toMatchSnapshot(
			'split-field-with-spaces-array',
		);
	});

	test('should handle split field values containing spaces when convertKeysToString is true', () => {
		const data = [
			{
				Product: 'Widget A',
				Warehouse: 'WH1',
				Qty: '5',
				_itemIndex: 0,
			},
			{
				Product: 'Widget B',
				Warehouse: 'WH2',
				Qty: '3',
				_itemIndex: 1,
			},
			{
				Product: 'Widget A',
				Warehouse: 'WH3',
				Qty: '2',
				_itemIndex: 2,
			},
		];

		const aggregations: Aggregations = [
			{
				aggregation: 'append',
				field: 'Warehouse',
				includeEmpty: true,
			},
		];

		const result = aggregateAndSplitData({
			splitKeys: ['Product'],
			inputItems: data,
			fieldsToSummarize: aggregations,
			options: { continueIfFieldNotFound: true },
			getValue: fieldValueGetter(),
			convertKeysToString: true,
		});

		expect(result).toMatchSnapshot('split-field-with-spaces-result');
		expect(flattenAggregationResultToArray(result)).toMatchSnapshot(
			'split-field-with-spaces-array',
		);
	});

	test('should handle multiple split field values containing null when convertKeysToString is true', () => {
		const data = [
			{
				Product: 'Widget A',
				Warehouse: 'WH1',
				Qty: '5',
				_itemIndex: 0,
			},
			{
				Product: null,
				Warehouse: 'WH2',
				Qty: '3',
				_itemIndex: 1,
			},
			{
				Product: 'Widget A',
				Warehouse: null,
				Qty: '2',
				_itemIndex: 2,
			},
		];

		const aggregations: Aggregations = [
			{
				aggregation: 'append',
				field: 'Warehouse',
				includeEmpty: true,
			},
		];

		const result = aggregateAndSplitData({
			splitKeys: ['Product', 'Warehouse'],
			inputItems: data,
			fieldsToSummarize: aggregations,
			options: { continueIfFieldNotFound: true },
			getValue: fieldValueGetter(),
			convertKeysToString: true,
		});

		expect(result).toMatchSnapshot('split-field-with-spaces-result');
		expect(flattenAggregationResultToArray(result)).toMatchSnapshot(
			'split-field-with-spaces-array',
		);
	});

	test('should handle multiple split field values containing null when convertKeysToString is false', () => {
		const data = [
			{
				Product: 'Widget A',
				Warehouse: 'WH1',
				Qty: '5',
				_itemIndex: 0,
			},
			{
				Product: null,
				Warehouse: 'WH2',
				Qty: '3',
				_itemIndex: 1,
			},
			{
				Product: 'Widget A',
				Warehouse: null,
				Qty: '2',
				_itemIndex: 2,
			},
		];

		const aggregations: Aggregations = [
			{
				aggregation: 'append',
				field: 'Warehouse',
				includeEmpty: true,
			},
		];

		const result = aggregateAndSplitData({
			splitKeys: ['Product', 'Warehouse'],
			inputItems: data,
			fieldsToSummarize: aggregations,
			options: { continueIfFieldNotFound: true },
			getValue: fieldValueGetter(),
			convertKeysToString: false,
		});

		expect(result).toMatchSnapshot('split-field-with-spaces-result');
		expect(flattenAggregationResultToArray(result)).toMatchSnapshot(
			'split-field-with-spaces-array',
		);
	});

	describe('with skipEmptySplitFields=true', () => {
		test('should skip empty split fields', () => {
			const data = [
				{
					Sku: 12345,
					Warehouse: 'BER_0G',
					_itemIndex: 0,
				},
				{
					Warehouse: 'BER_0L',
					_itemIndex: 1,
				},
				{
					Sku: {},
					Warehouse: 'BER_0L',
					_itemIndex: 2,
				},
				{
					Sku: 12345,
					Warehouse: { name: 'BER_0G3' },
					_itemIndex: 3,
				},
			];

			const aggregations: Aggregations = [
				{
					aggregation: 'concatenate',
					field: 'Warehouse',
					separateBy: 'other',
					customSeparator: '//',
				},
			];

			const result = aggregateAndSplitData({
				splitKeys: ['Sku'],
				inputItems: data,
				fieldsToSummarize: aggregations,
				options: { continueIfFieldNotFound: true, skipEmptySplitFields: true },
				getValue: fieldValueGetter(),
			});
			expect(result).toMatchSnapshot('result');
			expect(flattenAggregationResultToArray(result)).toMatchSnapshot('array');
		});

		test('should keep falsy but present values (false, 0) when skipping empty split fields', () => {
			const data = [
				{ active: true, amount: 10, _itemIndex: 0 },
				{ active: false, amount: 20, _itemIndex: 1 },
				{ active: false, amount: 30, _itemIndex: 2 },
				{ active: 0, amount: 40, _itemIndex: 3 },
				{ active: '', amount: 50, _itemIndex: 4 },
				{ active: null, amount: 60, _itemIndex: 5 },
				{ amount: 70, _itemIndex: 6 },
			];

			const aggregations: Aggregations = [{ aggregation: 'sum', field: 'amount' }];

			const result = aggregateAndSplitData({
				splitKeys: ['active'],
				inputItems: data,
				fieldsToSummarize: aggregations,
				options: { continueIfFieldNotFound: true, skipEmptySplitFields: true },
				getValue: fieldValueGetter(),
			});

			expect(flattenAggregationResultToArray(result).map(({ returnData }) => returnData)).toEqual([
				{ sum_amount: 10, active: true },
				{ sum_amount: 50, active: false },
				{ sum_amount: 40, active: 0 },
			]);
		});

		test('should keep falsy but present values in single item output when skipping empty split fields', () => {
			const data = [
				{ active: true, amount: 10, _itemIndex: 0 },
				{ active: false, amount: 20, _itemIndex: 1 },
				{ active: false, amount: 30, _itemIndex: 2 },
				{ active: 0, amount: 40, _itemIndex: 3 },
				{ active: '', amount: 50, _itemIndex: 4 },
				{ active: null, amount: 60, _itemIndex: 5 },
				{ amount: 70, _itemIndex: 6 },
			];

			const aggregations: Aggregations = [{ aggregation: 'sum', field: 'amount' }];

			const result = aggregateAndSplitData({
				splitKeys: ['active'],
				inputItems: data,
				fieldsToSummarize: aggregations,
				options: {
					continueIfFieldNotFound: true,
					skipEmptySplitFields: true,
					outputFormat: 'singleItem',
				},
				getValue: fieldValueGetter(),
			});

			expect(flattenAggregationResultToObject(result)).toEqual({
				true: { sum_amount: 10 },
				false: { sum_amount: 50 },
				0: { sum_amount: 40 },
			});
		});
	});

	test('should return null, not NaN, for the average of a group with no numeric values', () => {
		const data = [
			{ Sku: 'A', Qty: 2, _itemIndex: 0 },
			{ Sku: 'A', Qty: 4, _itemIndex: 1 },
			{ Sku: 'B', Qty: 'n/a', _itemIndex: 2 },
			{ Sku: 'B', Qty: '', _itemIndex: 3 },
		];

		const aggregations: Aggregations = [
			{ aggregation: 'average', field: 'Qty' },
			{ aggregation: 'sum', field: 'Qty' },
		];

		const result = aggregateAndSplitData({
			splitKeys: ['Sku'],
			inputItems: data,
			fieldsToSummarize: aggregations,
			options: { continueIfFieldNotFound: true },
			getValue: fieldValueGetter(),
		});

		// Sum keeps returning 0, the identity for a sum, for a group with no numeric values.
		expect(flattenAggregationResultToArray(result)).toEqual([
			{ returnData: { Sku: 'A', average_Qty: 3, sum_Qty: 6 }, pairedItems: [0, 1] },
			{ returnData: { Sku: 'B', average_Qty: null, sum_Qty: 0 }, pairedItems: [2, 3] },
		]);
	});

	test('should append items to a group without calling concat', () => {
		const data = [
			{ country: 0, qty: 1, _itemIndex: 0 },
			{ country: 0, qty: 1, _itemIndex: 1 },
			{ country: 0, qty: 1, _itemIndex: 2 },
			{ country: 0, qty: 1, _itemIndex: 3 },
		];

		const aggregations: Aggregations = [{ aggregation: 'sum', field: 'qty' }];
		let result: ReturnType<typeof aggregateAndSplitData>;
		let concatCalls: number;
		const concatSpy = vi.spyOn(Array.prototype, 'concat');
		try {
			result = aggregateAndSplitData({
				splitKeys: ['country'],
				inputItems: data,
				fieldsToSummarize: aggregations,
				options: { continueIfFieldNotFound: true },
				getValue: fieldValueGetter(),
			});
			concatCalls = concatSpy.mock.calls.length;
		} finally {
			concatSpy.mockRestore();
		}

		expect(flattenAggregationResultToArray(result)).toEqual([
			{ returnData: { country: 0, sum_qty: 4 }, pairedItems: [0, 1, 2, 3] },
		]);
		expect(concatCalls).toBe(0);
	});
});
