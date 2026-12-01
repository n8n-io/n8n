import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions } from 'n8n-workflow';

import { Freshdesk } from '../Freshdesk.node';

describe('Freshdesk ticket getAll sorting', () => {
	describe.each([false, true])('returnAll=%s', (returnAll) => {
		it.each([
			['createdAt', 'created_at'],
			['dueBy', 'due_by'],
			['updatedAt', 'updated_at'],
			['created_at', 'created_at'],
			['due_by', 'due_by'],
			['updated_at', 'updated_at'],
			['status', 'status'],
		])('should send saved sort value %s as %s', async (saved, expected) => {
			const context = mockDeep<IExecuteFunctions>();
			const tickets = [{ id: 77 }];
			context.getInputData.mockReturnValue([{ json: {} }]);
			context.getNodeParameter.calledWith('resource', 0).mockReturnValue('ticket');
			context.getNodeParameter.calledWith('operation', 0).mockReturnValue('getAll');
			context.getNodeParameter.calledWith('returnAll', 0).mockReturnValue(returnAll);
			context.getNodeParameter
				.calledWith('options', 0)
				.mockReturnValue({ orderBy: saved, order: 'desc' });
			context.getNodeParameter.calledWith('limit', 0).mockReturnValue(2);
			context.getCredentials.mockResolvedValue({ apiKey: 'fake-api-key', domain: 'acme' });
			context.helpers.request.mockResolvedValue(
				returnAll ? { headers: {}, body: tickets } : tickets,
			);
			context.helpers.returnJsonArray.mockReturnValue([{ json: tickets[0] }]);
			context.helpers.constructExecutionMetaData.mockReturnValue([
				{ json: tickets[0], pairedItem: { item: 0 } },
			]);

			await new Freshdesk().execute.call(context);

			expect(context.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					method: 'GET',
					qs: { order_by: expected, order_type: 'desc', per_page: returnAll ? 100 : 2 },
				}),
			);
		});
	});
});
