import type { IExecuteFunctions, INode, INodeParameters } from 'n8n-workflow';
import { NodeHelpers, NodeOperationError } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { OneSimpleApi } from '../OneSimpleApi.node';

describe('One Simple API retired operations', () => {
	it.each([
		{ operation: 'instagramProfile', profileName: 'n8n.io' },
		{ operation: 'spotifyArtistProfile', artistName: 'Daft Punk' },
	])('rejects saved $operation workflows before making an API call', async (savedParameters) => {
		const oneSimpleApi = new OneSimpleApi();
		const node = mock<INode>({ name: 'One Simple API', typeVersion: 1 });

		// `Workflow` resolves the saved parameters like this before execution,
		// and removes the parameters that are not displayed.
		const parameters = NodeHelpers.getNodeParameters(
			oneSimpleApi.description.properties,
			{ resource: 'socialProfile', ...savedParameters } as INodeParameters,
			true,
			false,
			node,
			oneSimpleApi.description,
		) as INodeParameters;

		const context = mockDeep<IExecuteFunctions>();
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getNode.mockReturnValue(node);
		context.getNodeParameter.mockImplementation((name: string) => {
			if (parameters[name] === undefined) {
				throw new Error(`Could not get parameter "${name}"`);
			}
			return parameters[name];
		});
		context.continueOnFail.mockReturnValue(false);

		const execution = oneSimpleApi.execute.call(context);

		await expect(execution).rejects.toThrow(NodeOperationError);
		await expect(execution).rejects.toThrow(
			'The One Simple API social profile operations have been retired.',
		);
		expect(context.helpers.request).not.toHaveBeenCalled();
	});
});
