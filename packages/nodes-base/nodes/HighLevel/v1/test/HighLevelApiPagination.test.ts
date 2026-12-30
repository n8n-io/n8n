import type { IDataObject, IExecutePaginationFunctions } from 'n8n-workflow';
import type { Mock } from 'vitest';

import { highLevelApiPagination } from '../GenericFunctions';

describe('highLevelApiPagination', () => {
	let mockContext: Partial<IExecutePaginationFunctions>;

	beforeEach(() => {
		mockContext = {
			getNodeParameter: vi.fn(),
			makeRoutingRequest: vi.fn(),
		};
	});

	it('should keep the query parameters of the first request when fetching the next pages', async () => {
		(mockContext.getNodeParameter as Mock).mockImplementation((parameter) => {
			if (parameter === 'resource') return 'contact';
			if (parameter === 'returnAll') return true;
		});

		const sentQueries: IDataObject[] = [];
		(mockContext.makeRoutingRequest as Mock).mockImplementation(async (requestData) => {
			sentQueries.push({ ...requestData.options.qs });
			if (sentQueries.length === 1) {
				return [
					{
						json: {
							contacts: [{ id: '1' }, { id: '2' }],
							meta: { startAfterId: '2', startAfter: 1700000000000, total: 3 },
						},
					},
				];
			}
			return [
				{
					json: {
						contacts: [{ id: '3' }],
						meta: { startAfterId: null, startAfter: null, total: 3 },
					},
				},
			];
		});

		const requestData = { options: { qs: { query: 'john@example.com' } } } as any;

		const result = await highLevelApiPagination.call(
			mockContext as IExecutePaginationFunctions,
			requestData,
		);

		expect(result).toEqual([{ json: { id: '1' } }, { json: { id: '2' } }, { json: { id: '3' } }]);
		expect(sentQueries).toEqual([
			{ query: 'john@example.com', limit: 100 },
			{
				query: 'john@example.com',
				limit: 100,
				startAfterId: '2',
				startAfter: 1700000000000,
			},
		]);
	});
});
