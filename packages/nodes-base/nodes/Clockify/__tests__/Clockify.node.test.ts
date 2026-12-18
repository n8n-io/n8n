import type { IExecuteFunctions } from 'n8n-workflow';
import { anyNumber, mockDeep } from 'vitest-mock-extended';

import { Clockify } from '../Clockify.node';

describe('Clockify client pagination', () => {
	it('returns every client when only the previous input had a limit', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getInputData.mockReturnValue([{ json: {} }, { json: {} }]);
		context.getNodeParameter.calledWith('resource', 0).mockReturnValue('client');
		context.getNodeParameter.calledWith('operation', 0).mockReturnValue('getAll');
		context.getNodeParameter.calledWith('workspaceId', anyNumber()).mockReturnValue('workspace');
		context.getNodeParameter.calledWith('additionalFields', anyNumber()).mockReturnValue({});
		context.getNodeParameter.calledWith('returnAll', 0).mockReturnValue(false);
		context.getNodeParameter.calledWith('limit', 0).mockReturnValue(1);
		context.getNodeParameter.calledWith('returnAll', 1).mockReturnValue(true);
		const clients = Array.from({ length: 75 }, (_, id) => ({ id: String(id) }));
		context.helpers.requestWithAuthentication
			.mockResolvedValueOnce(clients.slice(0, 50))
			.mockResolvedValueOnce(clients.slice(0, 50))
			.mockResolvedValueOnce(clients.slice(50))
			.mockResolvedValueOnce([]);
		context.helpers.returnJsonArray.mockReturnValue([]);
		context.helpers.constructExecutionMetaData.mockReturnValue([]);

		await new Clockify().execute.call(context);

		expect(context.helpers.returnJsonArray).toHaveBeenNthCalledWith(1, clients.slice(0, 1));
		expect(context.helpers.returnJsonArray).toHaveBeenNthCalledWith(2, clients);
	});
});
