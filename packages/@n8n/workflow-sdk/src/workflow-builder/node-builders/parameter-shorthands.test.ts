import {
	collapseParameterShorthands,
	defaultAssignmentId,
	defaultFilterOptions,
	expandParameterShorthands,
} from './parameter-shorthands';
import type { IDataObject } from '../../types/base';

const IF = 'n8n-nodes-base.if';
const FILTER = 'n8n-nodes-base.filter';
const SWITCH = 'n8n-nodes-base.switch';
const SET = 'n8n-nodes-base.set';

const equalsCondition = {
	leftValue: '={{ $json.status }}',
	rightValue: 'active',
	operator: { type: 'string', operation: 'equals' },
};

const filterOptions = (version: number) => ({
	caseSensitive: true,
	leftValue: '',
	typeValidation: 'strict',
	version,
});

describe('expandParameterShorthands', () => {
	describe('partial filter options', () => {
		it('fills the rest of hand-written options', () => {
			const result = expandParameterShorthands(IF, 2.2, {
				conditions: { conditions: [equalsCondition], options: { caseSensitive: false } },
			});

			expect(result.conditions).toMatchObject({
				options: { ...defaultFilterOptions(IF, 2.2), caseSensitive: false },
				combinator: 'and',
			});
		});

		it('leaves options that the editor stored without a version as they are', () => {
			const stored = { caseSensitive: true, leftValue: '', typeValidation: 'loose' };

			const result = expandParameterShorthands(IF, 2.2, {
				conditions: { conditions: [equalsCondition], options: stored, combinator: 'or' },
			});

			expect((result.conditions as IDataObject).options).toEqual(stored);
		});
	});

	describe('IF and Filter conditions', () => {
		it('fills `options` and `combinator`', () => {
			const result = expandParameterShorthands(IF, 2.2, {
				conditions: { conditions: [equalsCondition] },
			});

			expect(result).toEqual({
				conditions: {
					options: filterOptions(2),
					conditions: [equalsCondition],
					combinator: 'and',
				},
			});
		});

		it('accepts the bare array of conditions', () => {
			const result = expandParameterShorthands(FILTER, 2.2, { conditions: [equalsCondition] });

			expect(result).toEqual({
				conditions: {
					options: filterOptions(2),
					conditions: [equalsCondition],
					combinator: 'and',
				},
			});
		});

		it.each([
			[IF, 2, 1],
			[IF, 2.1, 1],
			[IF, 2.2, 2],
			[IF, 2.3, 3],
			[IF, 2.4, 4],
			[FILTER, 2.2, 2],
			[FILTER, 2.3, 3],
			[SWITCH, 3, 1],
			[SWITCH, 3.2, 2],
			[SWITCH, 3.4, 3],
			[SWITCH, 3.5, 4],
		])('uses the filter version of the editor for %s v%s', (type, version, expected) => {
			expect(defaultFilterOptions(type, version)).toEqual(filterOptions(expected));
		});

		it.each(['exists', 'notExists', 'empty', 'notEmpty', 'true', 'false'])(
			'marks the unary operation `%s` as singleValue',
			(operation) => {
				const result = expandParameterShorthands(IF, 2.2, {
					conditions: [{ leftValue: '={{ $json.a }}', operator: { type: 'string', operation } }],
				});

				expect(result.conditions).toMatchObject({
					conditions: [
						{
							leftValue: '={{ $json.a }}',
							operator: { type: 'string', operation, singleValue: true },
						},
					],
				});
			},
		);

		it('marks a unary operation with an empty right value as singleValue', () => {
			const result = expandParameterShorthands(IF, 2.2, {
				conditions: [
					{ leftValue: 'a', rightValue: '', operator: { type: 'string', operation: 'empty' } },
				],
			});

			expect(result.conditions).toMatchObject({
				conditions: [{ operator: { type: 'string', operation: 'empty', singleValue: true } }],
			});
		});

		it('does not add singleValue to a binary operation, or when a right value is set', () => {
			const withRightValue = {
				leftValue: 'a',
				rightValue: 'b',
				operator: { type: 'string', operation: 'exists' },
			};

			const result = expandParameterShorthands(IF, 2.2, {
				conditions: [equalsCondition, withRightValue],
			});

			expect(result.conditions).toMatchObject({ conditions: [equalsCondition, withRightValue] });
		});

		it('never changes existing values', () => {
			const conditions = {
				options: { caseSensitive: false, leftValue: 'x', typeValidation: 'loose', version: 1 },
				conditions: [
					{
						id: 'c1',
						leftValue: 'a',
						operator: { type: 'string', operation: 'exists', singleValue: false },
					},
				],
				combinator: 'or',
				extra: 'kept',
			};
			const parameters = { conditions, options: { ignoreCase: true } };
			const before = JSON.stringify(parameters);

			const result = expandParameterShorthands(IF, 2.2, parameters);

			expect(result).toEqual(parameters);
			// The input object is not mutated either.
			expect(JSON.stringify(parameters)).toBe(before);
		});

		it('leaves the old condition format of IF v1 as it is', () => {
			const parameters = {
				conditions: { dateTime: [{ value1: '={{ $json.a }}', operation: 'after', value2: 'x' }] },
			};

			expect(expandParameterShorthands(IF, 1, parameters)).toEqual(parameters);
		});

		it('leaves an empty conditions list and other values as they are', () => {
			expect(expandParameterShorthands(IF, 2.2, { conditions: { conditions: [] } })).toEqual({
				conditions: { conditions: [] },
			});
			expect(expandParameterShorthands(IF, 2.2, { conditions: '={{ $json.filter }}' })).toEqual({
				conditions: '={{ $json.filter }}',
			});
			expect(expandParameterShorthands(IF, 2.2, { conditions: [{ notACondition: true }] })).toEqual(
				{
					conditions: [{ notACondition: true }],
				},
			);
		});

		it('does not touch `conditions` of another node type', () => {
			const parameters = { conditions: [equalsCondition] };

			expect(expandParameterShorthands('n8n-nodes-base.httpRequest', 4.3, parameters)).toBe(
				parameters,
			);
		});
	});

	describe('Switch rules', () => {
		const rule = (conditions: unknown, outputKey = 'a') => ({
			conditions,
			renameOutput: true,
			outputKey,
		});

		it('expands the conditions of every rule from v3 on', () => {
			const result = expandParameterShorthands(SWITCH, 3.2, {
				rules: {
					values: [rule([equalsCondition]), rule({ conditions: [equalsCondition] }, 'b')],
				},
			});

			const expanded = {
				options: filterOptions(2),
				conditions: [equalsCondition],
				combinator: 'and',
			};
			expect(result).toEqual({ rules: { values: [rule(expanded), rule(expanded, 'b')] } });
		});

		it('renames `rules.rules` to `rules.values` from v3 on', () => {
			const result = expandParameterShorthands(SWITCH, 3.2, {
				mode: 'rules',
				rules: { rules: [rule([equalsCondition])] },
			});

			expect(result).toEqual({
				mode: 'rules',
				rules: {
					values: [
						rule({ options: filterOptions(2), conditions: [equalsCondition], combinator: 'and' }),
					],
				},
			});
		});

		it('leaves `rules.rules` of Switch v2 untouched', () => {
			const parameters = {
				dataType: 'string',
				value1: '={{ $json.a }}',
				rules: { rules: [{ operation: 'equal', value2: 'x', output: 0 }] },
			};

			expect(expandParameterShorthands(SWITCH, 2, parameters)).toEqual(parameters);
			expect(expandParameterShorthands(SWITCH, 1, parameters)).toEqual(parameters);
		});

		it('keeps an existing `rules.rules` next to `rules.values`', () => {
			const expanded = {
				options: filterOptions(2),
				conditions: [equalsCondition],
				combinator: 'and',
			};
			const parameters = { rules: { values: [rule(expanded)], rules: [{ stale: true }] } };

			expect(expandParameterShorthands(SWITCH, 3.2, parameters)).toEqual(parameters);
		});

		it('never changes existing values', () => {
			const conditions = {
				options: { caseSensitive: false, leftValue: '', typeValidation: 'loose', version: 1 },
				conditions: [equalsCondition],
				combinator: 'or',
			};
			const parameters = {
				rules: { values: [rule(conditions)] },
				options: { fallbackOutput: 'extra' },
			};

			expect(expandParameterShorthands(SWITCH, 3.2, parameters)).toEqual(parameters);
		});

		it('leaves rules without conditions and rules that are not a list as they are', () => {
			expect(
				expandParameterShorthands(SWITCH, 3.2, { rules: { values: [{ outputKey: 'a' }, 'text'] } }),
			).toEqual({ rules: { values: [{ outputKey: 'a' }, 'text'] } });
			expect(expandParameterShorthands(SWITCH, 3.2, { rules: { values: 'text' } })).toEqual({
				rules: { values: 'text' },
			});
			expect(expandParameterShorthands(SWITCH, 3.2, { rules: 'text' })).toEqual({ rules: 'text' });
		});
	});

	describe('Set assignments', () => {
		it('accepts the bare array and fills `id` and `type`', () => {
			const result = expandParameterShorthands(SET, 3.4, {
				assignments: [
					{ name: 'text', value: 'hello' },
					{ name: 'count', value: 3 },
					{ name: 'flag', value: false },
					{ name: 'list', value: [1, 2] },
					{ name: 'data', value: { a: 1 } },
					{ name: 'expression', value: '={{ $json.a }}' },
				],
			});

			expect(result).toEqual({
				assignments: {
					assignments: [
						{ id: 'text', name: 'text', value: 'hello', type: 'string' },
						{ id: 'count', name: 'count', value: 3, type: 'number' },
						{ id: 'flag', name: 'flag', value: false, type: 'boolean' },
						{ id: 'list', name: 'list', value: [1, 2], type: 'array' },
						{ id: 'data', name: 'data', value: { a: 1 }, type: 'object' },
						{ id: 'expression', name: 'expression', value: '={{ $json.a }}', type: 'string' },
					],
				},
			});
		});

		it('fills the entries of the collection form', () => {
			const result = expandParameterShorthands(SET, 3.3, {
				assignments: { assignments: [{ name: 'a', value: 1 }] },
				options: {},
			});

			expect(result).toEqual({
				assignments: { assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }] },
				options: {},
			});
		});

		it('gives the same ids on every run', () => {
			const parameters = {
				assignments: [
					{ name: 'a', value: 1 },
					{ name: 'b', value: 2 },
				],
			};

			expect(expandParameterShorthands(SET, 3.4, parameters)).toEqual(
				expandParameterShorthands(SET, 3.4, parameters),
			);
		});

		it('gives unique ids to fields that share a name or an existing id', () => {
			const result = expandParameterShorthands(SET, 3.4, {
				assignments: [
					{ name: 'a', value: 1 },
					{ name: 'a', value: 2 },
					{ id: 'b', name: 'other', value: 3 },
					{ name: 'b', value: 4 },
					{ name: '', value: 5 },
				],
			});

			expect(result.assignments).toMatchObject({
				assignments: [{ id: 'a' }, { id: 'a-1' }, { id: 'b' }, { id: 'b-3' }, { id: '-4' }],
			});
		});

		it('does not reuse a suffixed id that another field has', () => {
			const result = expandParameterShorthands(SET, 3.4, {
				assignments: [
					{ name: 'a', value: 1 },
					{ name: 'a-2', value: 2 },
					{ name: 'a', value: 3 },
				],
			});

			expect(result.assignments).toMatchObject({
				assignments: [{ id: 'a' }, { id: 'a-2' }, { id: 'a-3' }],
			});
		});

		it('never changes existing values', () => {
			const parameters = {
				assignments: {
					assignments: [
						{ id: '1f0e-uuid', name: 'a', value: '5', type: 'number' },
						{ id: 7, name: 'b', value: 1, type: 'string' },
					],
				},
				includeOtherFields: true,
			};
			const before = JSON.stringify(parameters);

			expect(expandParameterShorthands(SET, 3.4, parameters)).toEqual(parameters);
			expect(JSON.stringify(parameters)).toBe(before);
		});

		it('fills an id that is empty', () => {
			const result = expandParameterShorthands(SET, 3.4, {
				assignments: [{ id: '', name: 'a', value: 1 }],
			});

			expect(result.assignments).toEqual({
				assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }],
			});
		});

		it('leaves entries without a name and values that are not a list as they are', () => {
			expect(expandParameterShorthands(SET, 3.4, { assignments: [{ value: 1 }, 'text'] })).toEqual({
				assignments: { assignments: [{ value: 1 }, 'text'] },
			});
			expect(expandParameterShorthands(SET, 3.4, { assignments: '={{ $json.a }}' })).toEqual({
				assignments: '={{ $json.a }}',
			});
		});

		it('does not touch Set before v3.3 or another node type', () => {
			const parameters = { assignments: [{ name: 'a', value: 1 }] };

			expect(expandParameterShorthands(SET, 3.2, parameters)).toBe(parameters);
			expect(expandParameterShorthands('n8n-nodes-base.code', 2, parameters)).toBe(parameters);
		});
	});

	describe('defaultAssignmentId', () => {
		it('uses the field name, then the name with the position', () => {
			expect(defaultAssignmentId('a', 0, new Set())).toBe('a');
			expect(defaultAssignmentId('a', 2, new Set(['a']))).toBe('a-2');
			expect(defaultAssignmentId('a', 2, new Set(['a', 'a-2']))).toBe('a-3');
			expect(defaultAssignmentId('', 1, new Set())).toBe('-1');
		});
	});

	it('returns parameters without shorthand fields as they are', () => {
		const parameters = { url: 'https://x.io' };

		expect(expandParameterShorthands(IF, 2.2, parameters)).toBe(parameters);
		expect(expandParameterShorthands(SWITCH, 3.2, parameters)).toBe(parameters);
		expect(expandParameterShorthands(SET, 3.4, parameters)).toBe(parameters);
	});
});

describe('collapseParameterShorthands', () => {
	/** The collapsed form must expand to the same parameters as the input. */
	function collapse(type: string, version: number, parameters: IDataObject): IDataObject {
		const collapsed = collapseParameterShorthands(type, version, parameters);
		expect(expandParameterShorthands(type, version, collapsed)).toEqual(
			expandParameterShorthands(type, version, parameters),
		);
		return collapsed;
	}

	it('drops default filter options, the `and` combinator and the singleValue flag', () => {
		const collapsed = collapse(IF, 2.2, {
			conditions: {
				options: filterOptions(2),
				conditions: [
					equalsCondition,
					{
						leftValue: '={{ $json.a }}',
						rightValue: '',
						operator: { type: 'string', operation: 'exists', singleValue: true },
					},
				],
				combinator: 'and',
			},
			options: {},
		});

		expect(collapsed).toEqual({
			conditions: [
				equalsCondition,
				{
					leftValue: '={{ $json.a }}',
					rightValue: '',
					operator: { type: 'string', operation: 'exists' },
				},
			],
			options: {},
		});
	});

	it('keeps filter options that differ from the default, and the `or` combinator', () => {
		const looseOptions = { ...filterOptions(2), typeValidation: 'loose' };

		expect(
			collapse(FILTER, 2.2, {
				conditions: { options: looseOptions, conditions: [equalsCondition], combinator: 'and' },
			}),
		).toEqual({ conditions: { options: looseOptions, conditions: [equalsCondition] } });

		expect(
			collapse(FILTER, 2.2, {
				conditions: { options: filterOptions(2), conditions: [equalsCondition], combinator: 'or' },
			}),
		).toEqual({ conditions: { conditions: [equalsCondition], combinator: 'or' } });
	});

	it('compares the filter options with the default of the node version', () => {
		const parameters = {
			conditions: { options: filterOptions(2), conditions: [equalsCondition], combinator: 'and' },
		};

		// IF v2.3 stores filter version 3, so version 2 is not the default there.
		expect(collapse(IF, 2.3, parameters)).toEqual({
			conditions: { options: filterOptions(2), conditions: [equalsCondition] },
		});
	});

	it('keeps a singleValue flag that the expansion does not add', () => {
		const conditions = [
			{
				leftValue: 'a',
				rightValue: 'b',
				operator: { type: 'string', operation: 'exists', singleValue: true },
			},
			{ leftValue: 'a', operator: { type: 'string', operation: 'equals', singleValue: true } },
			{ leftValue: 'a', operator: { type: 'string', operation: 'empty', singleValue: false } },
		];

		expect(
			collapse(IF, 2.2, {
				conditions: { options: filterOptions(2), conditions, combinator: 'and' },
			}),
		).toEqual({ conditions });
	});

	it('keeps other keys of a filter value', () => {
		expect(
			collapse(IF, 2.2, {
				conditions: {
					options: filterOptions(2),
					conditions: [equalsCondition],
					combinator: 'and',
					extra: 1,
				},
			}),
		).toEqual({ conditions: { conditions: [equalsCondition], extra: 1 } });
	});

	it('leaves a filter value that the expansion does not fill', () => {
		const v1 = { conditions: { dateTime: [{ value1: 'a', operation: 'after', value2: 'b' }] } };
		const empty = { conditions: { options: filterOptions(2), conditions: [], combinator: 'and' } };

		expect(collapse(IF, 1, v1)).toEqual(v1);
		expect(collapse(IF, 2.2, empty)).toEqual(empty);
	});

	it('collapses the conditions of Switch rules from v3 on', () => {
		const collapsed = collapse(SWITCH, 3.2, {
			rules: {
				values: [
					{
						conditions: {
							options: filterOptions(2),
							conditions: [equalsCondition],
							combinator: 'and',
						},
						renameOutput: true,
						outputKey: 'a',
					},
					{
						conditions: {
							options: filterOptions(2),
							conditions: [equalsCondition],
							combinator: 'or',
						},
					},
				],
			},
			options: {},
		});

		expect(collapsed).toEqual({
			rules: {
				values: [
					{ conditions: [equalsCondition], renameOutput: true, outputKey: 'a' },
					{ conditions: { conditions: [equalsCondition], combinator: 'or' } },
				],
			},
			options: {},
		});
	});

	it('leaves Switch v2 rules as they are', () => {
		const parameters = { rules: { rules: [{ operation: 'equal', value2: 'x', output: 0 }] } };

		expect(collapse(SWITCH, 2, parameters)).toBe(parameters);
	});

	it('writes the bare assignments array and drops ids and types that the SDK fills in', () => {
		const collapsed = collapse(SET, 3.4, {
			assignments: {
				assignments: [
					{ id: 'a', name: 'a', value: 'x', type: 'string' },
					{ id: '6f1c-uuid', name: 'b', value: 5, type: 'number' },
					{ id: 'c', name: 'c', value: '={{ 1 }}', type: 'number' },
					{ id: 'c-3', name: 'c', value: true, type: 'boolean' },
				],
			},
			options: {},
		});

		expect(collapsed).toEqual({
			assignments: [
				{ name: 'a', value: 'x' },
				{ id: '6f1c-uuid', name: 'b', value: 5 },
				{ name: 'c', value: '={{ 1 }}', type: 'number' },
				{ name: 'c', value: true },
			],
			options: {},
		});
	});

	it('keeps the assignments collection when it has other keys', () => {
		expect(
			collapse(SET, 3.4, {
				assignments: { assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }], extra: 1 },
			}),
		).toEqual({ assignments: { assignments: [{ name: 'a', value: 1 }], extra: 1 } });
	});

	it('keeps an id that the expansion would give to another entry', () => {
		// Without its id, the second entry would get `a-1`, not `a`.
		const collapsed = collapse(SET, 3.4, {
			assignments: {
				assignments: [
					{ id: 'a-0', name: 'a', value: 1, type: 'number' },
					{ id: 'a', name: 'a', value: 2, type: 'number' },
				],
			},
		});

		expect(expandParameterShorthands(SET, 3.4, collapsed).assignments).toMatchObject({
			assignments: [{ id: 'a-0' }, { id: 'a' }],
		});
	});

	it('leaves Set before v3.3 and other node types as they are', () => {
		const parameters = {
			assignments: { assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }] },
		};

		expect(collapse(SET, 3.2, parameters)).toBe(parameters);
		expect(collapse('n8n-nodes-base.code', 2, parameters)).toBe(parameters);
	});

	it('gives back code-written shorthands as they are', () => {
		const parameters = { conditions: [equalsCondition] };

		expect(collapse(IF, 2.2, parameters)).toEqual(parameters);
	});
});
