import type { INodeExecutionData } from 'n8n-workflow';

import { findMatches } from '../GenericFunctions';

const item = (id: number, code: string, stamp: number): INodeExecutionData => ({
	json: { id, code, codeDetails: { stamp } },
});

describe('findMatches dot-notation skip fields', () => {
	it('does not treat a sibling field with the same prefix as a nested path', () => {
		const options = {
			nodeVersion: 2.3,
			skipFields: 'codeDetails.stamp',
			operation: 'includeBothVersions',
		};

		const result = findMatches(
			[item(1, 'old', 1)],
			[item(1, 'new', 2)],
			[{ field1: 'id', field2: 'id' }],
			options,
		);

		expect(result.different).toHaveLength(1);
		expect(result.different[0].json).toMatchObject({
			code: { inputA: 'old', inputB: 'new' },
		});
	});
});

describe('findMatches fuzzy comparison with added fields', () => {
	const matchOnId = [{ field1: 'id', field2: 'id' }];
	const options = { nodeVersion: 2.3, fuzzyCompare: true, resolve: 'include' };

	it('treats a field added to input B as different', () => {
		const a = [{ json: { id: 1 } }];
		const b = [{ json: { id: 1, status: 'paid' } }];
		const result = findMatches(a, b, matchOnId, options);
		expect(result.same).toHaveLength(0);
		expect(result.different).toHaveLength(1);
	});

	it('is symmetric when the field is added to input A', () => {
		const a = [{ json: { id: 1, status: 'paid' } }];
		const b = [{ json: { id: 1 } }];
		const result = findMatches(a, b, matchOnId, options);
		expect(result.same).toHaveLength(0);
		expect(result.different).toHaveLength(1);
	});
});
