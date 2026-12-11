import type {
	FilterValue,
	INode,
	INodeProperties,
	INodeType,
	NodeParameterValueType,
} from 'n8n-workflow';

import { omitHiddenFilterRightValues } from '../omit-hidden-filter-right-values';

const createNode = (parameters: INode['parameters']): INode => ({
	id: 'node-1',
	name: 'Test',
	type: 'n8n-nodes-base.test',
	typeVersion: 1,
	position: [0, 0],
	parameters,
});

const createNodeType = (properties: INodeProperties[]): INodeType => ({
	description: {
		name: 'testNode',
		displayName: 'Test Node',
		group: ['transform'],
		version: 1,
		description: 'Test',
		defaults: { name: 'Test' },
		inputs: [],
		outputs: [],
		properties,
	},
});

const createFilterValue = (rightValue: string, singleValue?: boolean): FilterValue => ({
	options: {
		caseSensitive: true,
		leftValue: '',
		typeValidation: 'strict',
		version: 3,
	},
	conditions: [
		{
			id: 'cond-1',
			leftValue: '={{ $json.value }}',
			rightValue,
			operator: {
				type: 'string',
				operation: singleValue ? 'exists' : 'equals',
				...(singleValue !== undefined ? { singleValue } : {}),
			},
		},
	],
	combinator: 'and',
});

describe('omitHiddenFilterRightValues', () => {
	it('omits rightValue on single-value conditions for a direct filter property without mutating input', () => {
		const conditions = createFilterValue("={{ $('Deleted').item.json.x }}", true);
		const node = createNode({ conditions });
		const nodeType = createNodeType([
			{
				displayName: 'Conditions',
				name: 'conditions',
				type: 'filter',
				default: {},
			},
		]);

		const result = omitHiddenFilterRightValues(conditions, 'conditions', node, nodeType);

		expect(result).toEqual({
			...conditions,
			conditions: [
				{
					id: 'cond-1',
					leftValue: '={{ $json.value }}',
					operator: {
						type: 'string',
						operation: 'exists',
						singleValue: true,
					},
				},
			],
		});
		expect(conditions.conditions[0].rightValue).toBe("={{ $('Deleted').item.json.x }}");
	});

	it.each([undefined, false])(
		'preserves rightValue on filter conditions when singleValue is %s',
		(singleValue) => {
			const conditions = createFilterValue("={{ $('Deleted').item.json.x }}", singleValue);
			const node = createNode({ conditions });
			const nodeType = createNodeType([
				{
					displayName: 'Conditions',
					name: 'conditions',
					type: 'filter',
					default: {},
				},
			]);

			const result = omitHiddenFilterRightValues(conditions, 'conditions', node, nodeType);

			expect(result).toBe(conditions);
			expect(conditions.conditions[0].rightValue).toBe("={{ $('Deleted').item.json.x }}");
		},
	);

	it('omits hidden rightValue for filters nested inside a fixedCollection (Switch rules)', () => {
		const singleValueFilter = createFilterValue("={{ $('Deleted').item.json.x }}", true);
		const twoValueFilter = createFilterValue('expected');
		const rules = {
			values: [
				{
					conditions: singleValueFilter,
					renameOutput: true,
					outputKey: 'Exists',
				},
				{
					conditions: twoValueFilter,
					renameOutput: true,
					outputKey: 'Equals',
				},
			],
		};
		const node = createNode({ mode: 'rules', rules });
		const nodeType = createNodeType([
			{
				displayName: 'Rules',
				name: 'rules',
				type: 'fixedCollection',
				default: {},
				displayOptions: { show: { mode: ['rules'] } },
				options: [
					{
						name: 'values',
						displayName: 'Routing Rule',
						values: [
							{
								displayName: 'Conditions',
								name: 'conditions',
								type: 'filter',
								default: {},
							},
							{
								displayName: 'Rename Output',
								name: 'renameOutput',
								type: 'boolean',
								default: false,
							},
							{
								displayName: 'Output Name',
								name: 'outputKey',
								type: 'string',
								default: '',
							},
						],
					},
				],
			},
		]);

		// Switch reads both `rules.values` and `rules.values[0].conditions`
		const strippedRulesValues = omitHiddenFilterRightValues(
			rules.values,
			'rules.values',
			node,
			nodeType,
		);
		expect(strippedRulesValues).toEqual([
			{
				conditions: {
					...singleValueFilter,
					conditions: [
						{
							id: 'cond-1',
							leftValue: '={{ $json.value }}',
							operator: {
								type: 'string',
								operation: 'exists',
								singleValue: true,
							},
						},
					],
				},
				renameOutput: true,
				outputKey: 'Exists',
			},
			rules.values[1],
		]);

		const strippedRuleItem = omitHiddenFilterRightValues(
			rules.values[0],
			'rules.values[0]',
			node,
			nodeType,
		);
		expect(strippedRuleItem).toEqual({
			conditions: {
				...singleValueFilter,
				conditions: [
					{
						id: 'cond-1',
						leftValue: '={{ $json.value }}',
						operator: {
							type: 'string',
							operation: 'exists',
							singleValue: true,
						},
					},
				],
			},
			renameOutput: true,
			outputKey: 'Exists',
		});

		const strippedRuleCondition = omitHiddenFilterRightValues(
			singleValueFilter,
			'rules.values[0].conditions',
			node,
			nodeType,
		);
		expect(strippedRuleCondition).toEqual({
			...singleValueFilter,
			conditions: [
				{
					id: 'cond-1',
					leftValue: '={{ $json.value }}',
					operator: {
						type: 'string',
						operation: 'exists',
						singleValue: true,
					},
				},
			],
		});

		const strippedRootRules = omitHiddenFilterRightValues(rules, 'rules', node, nodeType);
		expect(strippedRootRules).toEqual({
			values: strippedRulesValues,
		});

		// Original node parameters stay untouched
		expect(singleValueFilter.conditions[0].rightValue).toBe("={{ $('Deleted').item.json.x }}");
	});

	it('omits hidden rightValue for filters nested inside a collection', () => {
		const filter = createFilterValue("={{ $('Deleted').item.json.x }}", true);
		const options = { filter };
		const node = createNode({ options });
		const nodeType = createNodeType([
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Filter',
						name: 'filter',
						type: 'filter',
						default: {},
					},
				],
			},
		]);

		const result = omitHiddenFilterRightValues(options, 'options', node, nodeType);

		expect(result).toEqual({
			filter: {
				...filter,
				conditions: [
					{
						id: 'cond-1',
						leftValue: '={{ $json.value }}',
						operator: {
							type: 'string',
							operation: 'exists',
							singleValue: true,
						},
					},
				],
			},
		});
		expect(filter.conditions[0].rightValue).toBe("={{ $('Deleted').item.json.x }}");
	});

	it('preserves rightValue on unrelated object parameters that happen to share filter condition keys', () => {
		const unrelatedPayload = {
			leftValue: '={{ $json.left }}',
			rightValue: '={{ $json.right }}',
			operator: {
				type: 'string',
				operation: 'exists',
				singleValue: true,
			},
		};
		const node = createNode({
			conditions: createFilterValue('x', true),
			payload: unrelatedPayload,
		});
		const nodeType = createNodeType([
			{
				displayName: 'Conditions',
				name: 'conditions',
				type: 'filter',
				default: {},
			},
			{
				displayName: 'Payload',
				name: 'payload',
				type: 'json',
				default: '{}',
			},
		]);

		const result = omitHiddenFilterRightValues(unrelatedPayload, 'payload', node, nodeType);

		expect(result).toBe(unrelatedPayload);
		expect(result).toEqual(unrelatedPayload);
	});

	it('returns primitive values and nodes without filter properties unchanged', () => {
		const payload = {
			leftValue: 'a',
			rightValue: 'b',
			operator: { type: 'string', operation: 'exists', singleValue: true },
		};
		const node = createNode({ payload, text: 'hello' });
		const nodeType = createNodeType([
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				default: '',
			},
		]);

		expect(omitHiddenFilterRightValues('hello', 'text', node, nodeType)).toBe('hello');
		expect(omitHiddenFilterRightValues(payload, 'payload', node, nodeType)).toBe(payload);
		expect(omitHiddenFilterRightValues(payload, 'payload', node, undefined)).toBe(payload);
	});

	it.each(['exists', 'notExists', 'empty', 'notEmpty', 'true', 'false'])(
		'omits rightValue for single-value operation %s even when singleValue flag is absent',
		(operation) => {
			const conditions: FilterValue = {
				options: {
					caseSensitive: true,
					leftValue: '',
					typeValidation: 'strict',
					version: 3,
				},
				conditions: [
					{
						id: 'cond-1',
						leftValue: '={{ $json.value }}',
						rightValue: "={{ $('Deleted').item.json.x }}",
						operator: {
							type: operation === 'true' || operation === 'false' ? 'boolean' : 'string',
							operation,
						},
					},
				],
				combinator: 'and',
			};
			const node = createNode({ conditions });
			const nodeType = createNodeType([
				{
					displayName: 'Conditions',
					name: 'conditions',
					type: 'filter',
					default: {},
				},
			]);

			const result = omitHiddenFilterRightValues(conditions, 'conditions', node, nodeType);

			expect(result).toEqual({
				...conditions,
				conditions: [
					{
						id: 'cond-1',
						leftValue: '={{ $json.value }}',
						operator: conditions.conditions[0].operator,
					},
				],
			});
			expect(conditions.conditions[0].rightValue).toBe("={{ $('Deleted').item.json.x }}");
		},
	);

	it('preserves rightValue for a two-value operation even when a stale singleValue: true flag is set', () => {
		const conditions: FilterValue = {
			options: {
				caseSensitive: true,
				leftValue: '',
				typeValidation: 'strict',
				version: 3,
			},
			conditions: [
				{
					id: 'cond-1',
					leftValue: 'hello',
					rightValue: 'hello',
					operator: {
						type: 'string',
						operation: 'notEquals',
						singleValue: true,
					},
				},
			],
			combinator: 'and',
		};
		const node = createNode({ conditions });
		const nodeType = createNodeType([
			{
				displayName: 'Conditions',
				name: 'conditions',
				type: 'filter',
				default: {},
			},
		]);

		const result = omitHiddenFilterRightValues(conditions, 'conditions', node, nodeType);

		expect(result).toBe(conditions);
		expect(conditions.conditions[0].rightValue).toBe('hello');
	});

	it('selects the matching filter property via displayOptions when two properties share a name', () => {
		const filter = createFilterValue("={{ $('Deleted').item.json.x }}", true);
		const topLevelProperties: INodeProperties[] = [
			{
				displayName: 'Mode',
				name: 'mode',
				type: 'options',
				default: 'simple',
				options: [
					{ name: 'Simple', value: 'simple' },
					{ name: 'Advanced', value: 'advanced' },
				],
			},
			{
				displayName: 'Target',
				name: 'target',
				type: 'json',
				default: '{}',
				displayOptions: { show: { mode: ['simple'] } },
			},
			{
				displayName: 'Target',
				name: 'target',
				type: 'filter',
				default: {},
				displayOptions: { show: { mode: ['advanced'] } },
			},
		];
		const topLevelNodeType = createNodeType(topLevelProperties);

		const advancedNode = createNode({ mode: 'advanced', target: filter });
		const strippedTopLevel = omitHiddenFilterRightValues(
			filter,
			'target',
			advancedNode,
			topLevelNodeType,
		);
		expect(strippedTopLevel).toEqual({
			...filter,
			conditions: [
				{
					id: 'cond-1',
					leftValue: '={{ $json.value }}',
					operator: { type: 'string', operation: 'exists', singleValue: true },
				},
			],
		});

		const simpleNode = createNode({ mode: 'simple', target: filter });
		expect(omitHiddenFilterRightValues(filter, 'target', simpleNode, topLevelNodeType)).toBe(
			filter,
		);

		// Duplicate child names inside a collection, disambiguated by displayOptions
		const nestedOptions = { mode: 'advanced', target: filter };
		const nestedNode = createNode({ options: nestedOptions });
		const nestedNodeType = createNodeType([
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Mode',
						name: 'mode',
						type: 'options',
						default: 'simple',
						options: [
							{ name: 'Simple', value: 'simple' },
							{ name: 'Advanced', value: 'advanced' },
						],
					},
					{
						displayName: 'Target',
						name: 'target',
						type: 'json',
						default: '{}',
						displayOptions: { show: { mode: ['simple'] } },
					},
					{
						displayName: 'Target',
						name: 'target',
						type: 'filter',
						default: {},
						displayOptions: { show: { mode: ['advanced'] } },
					},
				],
			},
		]);

		const strippedNested = omitHiddenFilterRightValues(
			nestedOptions,
			'options',
			nestedNode,
			nestedNodeType,
		);
		expect(strippedNested).toEqual({
			mode: 'advanced',
			target: {
				...filter,
				conditions: [
					{
						id: 'cond-1',
						leftValue: '={{ $json.value }}',
						operator: { type: 'string', operation: 'exists', singleValue: true },
					},
				],
			},
		});
	});

	it('handles a fixedCollection with multipleValues where the value is an array', () => {
		const singleValueFilter = createFilterValue("={{ $('Deleted').item.json.x }}", true);
		const twoValueFilter = createFilterValue('expected');
		const rulesArray = [{ values: [{ conditions: singleValueFilter }] }];
		const unchangedRulesArray = [{ values: [{ conditions: twoValueFilter }] }];
		const nodeType = createNodeType([
			{
				displayName: 'Rules',
				name: 'rules',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				options: [
					{
						name: 'values',
						displayName: 'Routing Rule',
						values: [
							{
								displayName: 'Conditions',
								name: 'conditions',
								type: 'filter',
								default: {},
							},
						],
					},
				],
			},
		]);

		const nodeWithSingleValue = createNode({ rules: rulesArray });
		const stripped = omitHiddenFilterRightValues(
			rulesArray,
			'rules',
			nodeWithSingleValue,
			nodeType,
		);
		expect(stripped).toEqual([
			{
				values: [
					{
						conditions: {
							...singleValueFilter,
							conditions: [
								{
									id: 'cond-1',
									leftValue: '={{ $json.value }}',
									operator: { type: 'string', operation: 'exists', singleValue: true },
								},
							],
						},
					},
				],
			},
		]);
		expect(singleValueFilter.conditions[0].rightValue).toBe("={{ $('Deleted').item.json.x }}");

		const nodeWithoutSingleValue = createNode({ rules: unchangedRulesArray });
		expect(
			omitHiddenFilterRightValues(unchangedRulesArray, 'rules', nodeWithoutSingleValue, nodeType),
		).toBe(unchangedRulesArray);
	});

	it('handles filter arrays and returns non-object or non-array values unchanged', () => {
		const singleValueFilter = createFilterValue("={{ $('Deleted').item.json.x }}", true);
		const twoValueFilter = createFilterValue('expected');
		const nodeType = createNodeType([
			{
				displayName: 'Conditions',
				name: 'conditions',
				type: 'filter',
				default: {},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Filter',
						name: 'filter',
						type: 'filter',
						default: {},
					},
				],
			},
		]);
		const node = createNode({ conditions: 'not-an-object', options: {} });

		// Top-level non-object/non-array values on a filter property come back unchanged
		expect(omitHiddenFilterRightValues('not-an-object', 'conditions', node, nodeType)).toBe(
			'not-an-object',
		);
		expect(omitHiddenFilterRightValues(42, 'conditions', node, nodeType)).toBe(42);
		expect(omitHiddenFilterRightValues(null, 'conditions', node, nodeType)).toBeNull();
		expect(omitHiddenFilterRightValues(undefined, 'conditions', node, nodeType)).toBeUndefined();

		// Array of filter values (with changes and without changes)
		const filterArray = [singleValueFilter, twoValueFilter] as unknown as NodeParameterValueType;
		const strippedArray = omitHiddenFilterRightValues(filterArray, 'conditions', node, nodeType);
		expect(strippedArray).toEqual([
			{
				...singleValueFilter,
				conditions: [
					{
						id: 'cond-1',
						leftValue: '={{ $json.value }}',
						operator: { type: 'string', operation: 'exists', singleValue: true },
					},
				],
			},
			twoValueFilter,
		]);
		const unchangedFilterArray = [twoValueFilter] as unknown as NodeParameterValueType;
		expect(omitHiddenFilterRightValues(unchangedFilterArray, 'conditions', node, nodeType)).toBe(
			unchangedFilterArray,
		);

		// Malformed nested values, unknown keys, and conditions without rightValue stay unchanged
		const malformedFilter = { combinator: 'and' };
		expect(omitHiddenFilterRightValues(malformedFilter, 'conditions', node, nodeType)).toBe(
			malformedFilter,
		);

		const conditionWithoutRightValue = {
			options: singleValueFilter.options,
			conditions: [
				'primitive-condition',
				{
					id: 'cond-1',
					leftValue: '={{ $json.value }}',
					operator: { type: 'string', operation: 'exists', singleValue: true },
				},
			],
			combinator: 'and',
		} as unknown as NodeParameterValueType;
		expect(
			omitHiddenFilterRightValues(conditionWithoutRightValue, 'conditions', node, nodeType),
		).toBe(conditionWithoutRightValue);

		const optionsWithNonObjectAndUnknownKey = {
			filter: 'primitive-filter',
			unknownKey: { rightValue: 'keep' },
		};
		expect(
			omitHiddenFilterRightValues(optionsWithNonObjectAndUnknownKey, 'options', node, nodeType),
		).toBe(optionsWithNonObjectAndUnknownKey);

		const optionsArrayWithPrimitive = ['not-an-object'];
		expect(omitHiddenFilterRightValues(optionsArrayWithPrimitive, 'options', node, nodeType)).toBe(
			optionsArrayWithPrimitive,
		);
	});
});
