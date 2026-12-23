import { mock } from 'jest-mock-extended';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { Onfleet } from '../Onfleet.node';

describe('Onfleet Node', () => {
	describe('execute', () => {
		it.each(['valueOf', 'constructor', 'toString', '__proto__'])(
			'rejects the unsupported resource "%s"',
			async (resource) => {
				const executeFunctions = mock<IExecuteFunctions>({
					helpers: { returnJsonArray: (data) => [{ json: data as never }] },
				});
				executeFunctions.getNodeParameter.mockImplementation((name) =>
					name === 'resource' ? resource : 'get',
				);
				executeFunctions.getInputData.mockReturnValue([{ json: {} }]);
				executeFunctions.getNode.mockReturnValue(mock<INode>({ name: 'Onfleet' }));

				const result = new Onfleet().execute.call(executeFunctions);

				await expect(result).rejects.toThrow(NodeOperationError);
				await expect(result).rejects.toThrow(`The resource "${resource}" is not supported`);
			},
		);
	});
});
