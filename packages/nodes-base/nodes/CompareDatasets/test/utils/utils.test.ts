import type { INodeExecutionData } from 'n8n-workflow';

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

describe('findMatches fuzzy comparison', () => {
	it.each([
		{
			name: 'non-empty field added to input B',
			inputA: { id: 1 },
			inputB: { id: 1, status: 'paid' },
			expected: [0, 0, 1, 0],
		},
		{
			name: 'non-empty field added to input A',
			inputA: { id: 1, status: 'paid' },
			inputB: { id: 1 },
			expected: [0, 0, 1, 0],
		},
		{
			name: 'empty string added to input B',
			inputA: { id: 1 },
			inputB: { id: 1, status: '' },
			expected: [0, 1, 0, 0],
		},
		{
			name: 'empty string added to input A',
			inputA: { id: 1, status: '' },
			inputB: { id: 1 },
			expected: [0, 1, 0, 0],
		},
		{
			name: 'equivalent numeric and string values',
			inputA: { id: 1, status: 3 },
			inputB: { id: 1, status: '3' },
			expected: [0, 1, 0, 0],
		},
	])('should classify $name', ({ inputA, inputB, expected }) => {
		const result = findMatches(
			[{ json: inputA }],
			[{ json: inputB }],
			[{ field1: 'id', field2: 'id' }],
			{ fuzzyCompare: true, nodeVersion: 2.3, resolve: 'preferInput1' },
		);

		expect(result.map((items) => items.length)).toEqual(expected);
	});

	it.each([
		{ nodeVersion: 2, expected: [0, 1, 0, 0] },
		{ nodeVersion: 2.1, expected: [0, 0, 1, 0] },
	])(
		'should preserve comparison semantics for version $nodeVersion',
		({ nodeVersion, expected }) => {
			const result = findMatches(
				[{ json: { id: 1 } }],
				[{ json: { id: 1, status: 'paid' } }],
				[{ field1: 'id', field2: 'id' }],
				{ fuzzyCompare: true, nodeVersion, resolve: 'preferInput1' },
			);

			expect(result.map((items) => items.length)).toEqual(expected);
		},
	);
});
