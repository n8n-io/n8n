import { mock } from 'vitest-mock-extended';
import type { IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';

import { execute } from '../actions/toJson.operation';

describe('Convert to File: Convert to JSON', () => {
	const helpers = mock<IExecuteFunctions['helpers']>();
	const executeFunctions = mock<IExecuteFunctions>({ helpers });
	const items: INodeExecutionData[] = [{ json: { a: 1 } }, { json: { a: 2 } }];

	beforeEach(() => {
		vi.clearAllMocks();
		executeFunctions.getNode.mockReturnValue(mock<INode>({ typeVersion: 1.1 }));
		helpers.prepareBinaryData.mockRejectedValue(new Error('Storage failed'));
		executeFunctions.getNodeParameter.mockImplementation((name: string) => {
			const parameters = {
				mode: 'once',
				options: {},
				binaryPropertyName: 'data',
			};
			return parameters[name as keyof typeof parameters];
		});
	});

	it('returns an error item for all items in one file mode when continue on fail is on', async () => {
		executeFunctions.continueOnFail.mockReturnValue(true);

		const result = await execute.call(executeFunctions, items);

		expect(result).toEqual([
			{
				json: { error: 'Storage failed' },
				pairedItem: [{ item: 0 }, { item: 1 }],
			},
		]);
	});

	it('throws in all items in one file mode when continue on fail is off', async () => {
		executeFunctions.continueOnFail.mockReturnValue(false);

		await expect(execute.call(executeFunctions, items)).rejects.toThrow('Storage failed');
	});
});
