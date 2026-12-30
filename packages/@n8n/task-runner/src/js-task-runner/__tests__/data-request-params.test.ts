import { analyzeCode } from '@n8n/code-analyzer-js';

import { toDataRequestParams } from '../data-request-params';

describe('toDataRequestParams', () => {
	it('should return empty array when no properties are marked as needed', () => {
		const state = analyzeCode('return []');

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: [],
			env: false,
			input: {
				chunk: undefined,
				include: false,
			},
			prevNode: false,
		});
	});

	it('should return all nodes and input for a dynamic node name', () => {
		const state = analyzeCode('$(name).all()');

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: 'all',
			env: false,
			input: {
				chunk: undefined,
				include: true,
			},
			prevNode: false,
		});
	});

	it('should return specific node names when nodes are marked as needed individually', () => {
		const state = analyzeCode("$('Node1').first(); $('Node2').all()");

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: ['Node1', 'Node2'],
			env: false,
			input: {
				chunk: undefined,
				include: false,
			},
			prevNode: false,
		});
	});

	it('should ignore individual nodes when needsAllNodes is marked as true', () => {
		const state = analyzeCode("$('Node1').first(); $(name); $('Node2').all()");

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: 'all',
			env: false,
			input: {
				chunk: undefined,
				include: true,
			},
			prevNode: false,
		});
	});

	it('should mark env as needed when the code uses it', () => {
		const state = analyzeCode('$env');

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: [],
			env: true,
			input: {
				chunk: undefined,
				include: false,
			},
			prevNode: false,
		});
	});

	it('should mark input as needed when the code uses it', () => {
		const state = analyzeCode('items');

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: [],
			env: false,
			input: {
				chunk: undefined,
				include: true,
			},
			prevNode: false,
		});
	});

	it('should use the given chunk', () => {
		const state = analyzeCode('$input.all()');

		expect(
			toDataRequestParams(state, {
				count: 10,
				startIndex: 5,
			}),
		).toEqual({
			dataOfNodes: [],
			env: false,
			input: {
				chunk: {
					count: 10,
					startIndex: 5,
				},
				include: true,
			},
			prevNode: false,
		});
	});

	it('should mark prevNode as needed when the code uses it', () => {
		const state = analyzeCode('$prevNode');

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: [],
			env: false,
			input: {
				chunk: undefined,
				include: false,
			},
			prevNode: true,
		});
	});

	it('should return correct specification when multiple properties are marked as needed', () => {
		const state = analyzeCode('$(name); $env; $prevNode');

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: 'all',
			env: true,
			input: {
				chunk: undefined,
				include: true,
			},
			prevNode: true,
		});
	});

	it('should return correct specification when parsing fails', () => {
		const state = analyzeCode('return (');

		expect(toDataRequestParams(state)).toEqual({
			dataOfNodes: 'all',
			env: true,
			input: {
				chunk: undefined,
				include: true,
			},
			prevNode: true,
		});
	});
});
