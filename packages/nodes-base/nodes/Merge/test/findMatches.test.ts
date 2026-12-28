import type { IDataObject, INodeExecutionData } from 'n8n-workflow';

import { findMatches as findMatchesV2 } from '../v2/utils';
import { findMatches as findMatchesV3 } from '../v3/helpers/utils';
import type { MatchFieldsOptions } from '../v3/helpers/interfaces';

const items = (jsons: IDataObject[]): INodeExecutionData[] => jsons.map((json) => ({ json }));

const options = (overrides: Partial<MatchFieldsOptions> = {}): MatchFieldsOptions => ({
	joinMode: 'keepMatches',
	outputDataFrom: 'input1',
	multipleMatches: 'all',
	disableDotNotation: false,
	fuzzyCompare: true,
	...overrides,
});

const matchIds = (result: ReturnType<typeof findMatchesV3>) =>
	result.matched.map(({ entry, matches }) => ({
		entry: entry.json.id,
		matches: matches.map((match) => match.json.id),
	}));

describe.each([
	['v2', findMatchesV2],
	['v3', findMatchesV3],
])('findMatches %s', (_, findMatches) => {
	it('should match on multiple fields and keep the input2 order', () => {
		const result = findMatches(
			items([{ id: 'a', key: 1, group: 'x' }]),
			items([
				{ id: 'first', key: '1', group: 'x' },
				{ id: 'wrong-group', key: 1, group: 'y' },
				{ id: 'second', key: true, group: 'x' },
			]),
			[
				{ field1: 'key', field2: 'key' },
				{ field1: 'group', field2: 'group' },
			],
			options(),
		);

		expect(matchIds(result)).toEqual([{ entry: 'a', matches: ['first', 'second'] }]);
		expect(result.matched2.map((entry) => entry.json.id)).toEqual(['first', 'second']);
		expect(result.unmatched2.map((entry) => entry.json.id)).toEqual(['wrong-group']);
		expect(result.unmatched1).toEqual([]);
	});

	it('should return only the first match in input2 order for multipleMatches first', () => {
		const result = findMatches(
			items([{ id: 'a', key: 1 }]),
			items([
				{ id: 'object', key: [1] },
				{ id: 'first', key: '1' },
				{ id: 'second', key: 1 },
			]),
			[{ field1: 'key', field2: 'key' }],
			options({ multipleMatches: 'first' }),
		);

		expect(matchIds(result)).toEqual([{ entry: 'a', matches: ['first'] }]);
		expect(result.unmatched2.map((entry) => entry.json.id)).toEqual(['object', 'second']);
	});

	// Fuzzy equality is not transitive: 1 matches true and true matches 'true',
	// but 1 does not match 'true'. The index groups these values together and
	// the per-candidate comparison keeps the exact pairs below.
	it.each([
		[1, ['1', true, 1], ['True', 'true', 2, '2']],
		[true, [1, '1', 'TRUE', 'true', true], [2, '2', 0]],
		['true', [true, 'true'], ['TRUE', 1, '1']],
		['1', [1, true, '1'], ['true', 2]],
		[0, ['0', false, 0], ['False', 'false', null, '', 1]],
		[false, [0, '0', 'FALSE', 'false', false], [null, '', 1]],
		[null, ['', null, undefined], [0, '0', false, 'false']],
		['', [null, ''], [0, false]],
		// Number/string fuzzy equality is exact toString() equality, so
		// non-canonical numeric strings do not match the number.
		[2, ['2', 2], ['2.0', '02', ' 2 ', '2 ']],
		['2.0', ['2.0'], [2, '2']],
		[1, [1], ['1.0', '01', ' 1 ']],
	])('should keep fuzzy equality for %s', (lookup, matching, notMatching) => {
		const input2 = [...matching, ...notMatching].map((key, index) => ({ id: index, key }));
		const result = findMatches(
			items([{ id: 'a', key: lookup }]),
			items(input2),
			[{ field1: 'key', field2: 'key' }],
			options(),
		);

		expect(matchIds(result)).toEqual([
			{ entry: 'a', matches: matching.map((_, index) => index) },
		]);
	});

	it('should match a missing field in input2 against a null lookup', () => {
		const result = findMatches(
			items([{ id: 'a', key: null }]),
			items([{ id: 'missing' }, { id: 'present', key: 'x' }]),
			[{ field1: 'key', field2: 'key' }],
			options(),
		);

		expect(matchIds(result)).toEqual([{ entry: 'a', matches: ['missing'] }]);
	});

	it('should put an undefined lookup value in unmatched1', () => {
		const result = findMatches(
			items([{ id: 'a' }]),
			items([{ id: 'b', key: null }]),
			[{ field1: 'key', field2: 'key' }],
			options(),
		);

		expect(result.matched).toEqual([]);
		expect(result.unmatched1.map((entry) => entry.json.id)).toEqual(['a']);
		expect(result.unmatched2.map((entry) => entry.json.id)).toEqual(['b']);
	});

	it('should match objects and arrays against their JSON string form', () => {
		const result = findMatches(
			items([
				{ id: 'array', key: [1, 2] },
				{ id: 'object', key: { a: 1 } },
				{ id: 'string', key: '[1,2]' },
				{ id: 'empty-array', key: [] },
			]),
			items([
				{ id: 'array-string', key: '[1,2]' },
				{ id: 'object-string', key: '{"a":1}' },
				{ id: 'array-value', key: [1, 2] },
				{ id: 'empty-string', key: '' },
				{ id: 'null', key: null },
			]),
			[{ field1: 'key', field2: 'key' }],
			options(),
		);

		expect(matchIds(result)).toEqual([
			{ entry: 'array', matches: ['array-string', 'array-value'] },
			{ entry: 'object', matches: ['object-string'] },
			{ entry: 'string', matches: ['array-string', 'array-value'] },
			{ entry: 'empty-array', matches: ['empty-string', 'null'] },
		]);
	});

	it('should not match across types when fuzzy compare is off', () => {
		const result = findMatches(
			items([{ id: 'a', key: 1 }]),
			items([
				{ id: 'string', key: '1' },
				{ id: 'number', key: 1 },
				{ id: 'boolean', key: true },
			]),
			[{ field1: 'key', field2: 'key' }],
			options({ fuzzyCompare: false }),
		);

		expect(matchIds(result)).toEqual([{ entry: 'a', matches: ['number'] }]);
	});

	it('should respect disableDotNotation', () => {
		const input2 = items([
			{ id: 'flat', 'nested.key': 1 },
			{ id: 'nested', nested: { key: 2 } },
		]);
		const fields = [{ field1: 'nested.key', field2: 'nested.key' }];

		expect(
			matchIds(findMatches(items([{ id: 'a', nested: { key: 2 } }]), input2, fields, options())),
		).toEqual([{ entry: 'a', matches: ['nested'] }]);
		expect(
			matchIds(
				findMatches(items([{ id: 'a', 'nested.key': 1 }]), input2, fields, options({ disableDotNotation: true })),
			),
		).toEqual([{ entry: 'a', matches: ['flat'] }]);
	});
});
