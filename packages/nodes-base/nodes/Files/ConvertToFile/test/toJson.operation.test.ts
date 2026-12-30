import { mock } from 'vitest-mock-extended';
import type { IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import * as binaryUtils from '@utils/binary';
import { execute } from '../actions/toJson.operation';

describe('Convert to File: Convert to JSON', () => {
	const helpers = mock<IExecuteFunctions['helpers']>();
	const executeFunctions = mock<IExecuteFunctions>({ helpers });
	const items: INodeExecutionData[] = [{ json: { a: 1 } }, { json: { b: 2 } }];

	beforeEach(() => {
		vi.clearAllMocks();
		executeFunctions.getNode.mockReturnValue(mock<INode>({ name: 'Convert to File' }));
		executeFunctions.getNodeParameter.mockImplementation((name: string) => {
			const parameters = {
				mode: 'once',
				options: { encoding: 'invalid-encoding' },
				binaryPropertyName: 'data',
			};
			return parameters[name as keyof typeof parameters];
		});
	});

	it('returns an error item instead of throwing when continueOnFail is enabled in once mode', async () => {
		executeFunctions.continueOnFail.mockReturnValue(true);
		const createSpy = vi
			.spyOn(binaryUtils, 'createBinaryFromJson')
			.mockRejectedValue(new Error('Unsupported encoding'));

		const result = await execute.call(executeFunctions, items);

		expect(result).toEqual([
			{
				json: { error: 'Unsupported encoding' },
				pairedItem: [{ item: 0 }, { item: 1 }],
			},
		]);
		createSpy.mockRestore();
	});

	it('throws NodeOperationError when continueOnFail is disabled in once mode', async () => {
		executeFunctions.continueOnFail.mockReturnValue(false);
		const createSpy = vi
			.spyOn(binaryUtils, 'createBinaryFromJson')
			.mockRejectedValue(new Error('Unsupported encoding'));

		await expect(execute.call(executeFunctions, items)).rejects.toThrow(NodeOperationError);
		createSpy.mockRestore();
	});
});
