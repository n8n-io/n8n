import type { IDataObject, IExecutePaginationFunctions } from 'n8n-workflow';

import { highLevelApiPagination } from '../GenericFunctions';
import type { Mock } from 'vitest';

describe('highLevelApiPagination', () => {
	let mockContext: Partial<IExecutePaginationFunctions>;

	beforeEach(() => {
		mockContext = {
			getNodeParameter: vi.fn(),
			makeRoutingRequest: vi.fn(),
		};
	});

	it('should paginate and return all items when returnAll is true', async () => {
		(mockContext.getNodeParameter as Mock).mockImplementation((parameter) => {
			if (parameter === 'resource') return 'contact';
			if (parameter === 'returnAll') return true;
		});

		(mockContext.makeRoutingRequest as Mock)
			.mockResolvedValueOnce([
				{
					json: {
						contacts: [{ id: '1' }, { id: '2' }],
						meta: { startAfterId: '2', startAfter: 2, total: 4 },
					},
				},
			])
			.mockResolvedValueOnce([
				{
					json: {
						contacts: [{ id: '3' }, { id: '4' }],
						meta: { startAfterId: null, startAfter: null, total: 4 },
					},
				},
			]);

		const requestData = { options: { qs: {} } } as any;

		const result = await highLevelApiPagination.call(
			mockContext as IExecutePaginationFunctions,
			requestData,
		);

		expect(result).toEqual([
			{ json: { id: '1' } },
			{ json: { id: '2' } },
			{ json: { id: '3' } },
			{ json: { id: '4' } },
		]);
	});

	it('should return only the first page of items when returnAll is false', async () => {
		(mockContext.getNodeParameter as Mock).mockImplementation((parameter) => {
			if (parameter === 'resource') return 'contact';
			if (parameter === 'returnAll') return false;
		});

		(mockContext.makeRoutingRequest as Mock).mockResolvedValueOnce([
			{
				json: {
					contacts: [{ id: '1' }, { id: '2' }],
					meta: { startAfterId: '2', startAfter: 2, total: 4 },
				},
			},
		]);

		const requestData = { options: { qs: {} } } as any;

		const result = await highLevelApiPagination.call(
			mockContext as IExecutePaginationFunctions,
			requestData,
		);

		expect(result).toEqual([{ json: { id: '1' } }, { json: { id: '2' } }]);
	});

	it('should handle cases with no items', async () => {
		(mockContext.getNodeParameter as Mock).mockImplementation((parameter) => {
			if (parameter === 'resource') return 'contact';
			if (parameter === 'returnAll') return true;
		});

		(mockContext.makeRoutingRequest as Mock).mockResolvedValueOnce([
			{
				json: {
					contacts: [],
					meta: { startAfterId: null, startAfter: null, total: 0 },
				},
			},
		]);

		const requestData = { options: { qs: {} } } as any;

		const result = await highLevelApiPagination.call(
			mockContext as IExecutePaginationFunctions,
			requestData,
		);

		expect(result).toEqual([]);
	});

	it('should keep the query parameters of the first request when fetching the next pages', async () => {
		(mockContext.getNodeParameter as Mock).mockImplementation((parameter) => {
			if (parameter === 'resource') return 'opportunity';
			if (parameter === 'returnAll') return true;
		});

		const sentQueries: IDataObject[] = [];
		(mockContext.makeRoutingRequest as Mock).mockImplementation(async (requestData) => {
			sentQueries.push({ ...requestData.options.qs });
			if (sentQueries.length === 1) {
				return [
					{
						json: {
							opportunities: [{ id: '1' }, { id: '2' }],
							meta: { startAfterId: '2', startAfter: 1700000000000, total: 3 },
						},
					},
				];
			}
			return [
				{
					json: {
						opportunities: [{ id: '3' }],
						meta: { startAfterId: null, startAfter: null, total: 3 },
					},
				},
			];
		});

		const requestData = {
			options: { qs: { location_id: 'location-1', status: 'open', pipeline_id: 'pipeline-1' } },
		} as any;

		const result = await highLevelApiPagination.call(
			mockContext as IExecutePaginationFunctions,
			requestData,
		);

		expect(result).toEqual([{ json: { id: '1' } }, { json: { id: '2' } }, { json: { id: '3' } }]);
		expect(sentQueries).toEqual([
			{ location_id: 'location-1', status: 'open', pipeline_id: 'pipeline-1', limit: 100 },
			{
				location_id: 'location-1',
				status: 'open',
				pipeline_id: 'pipeline-1',
				limit: 100,
				startAfterId: '2',
				startAfter: 1700000000000,
			},
		]);
	});
});
