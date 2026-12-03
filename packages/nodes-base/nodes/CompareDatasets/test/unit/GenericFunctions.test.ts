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
