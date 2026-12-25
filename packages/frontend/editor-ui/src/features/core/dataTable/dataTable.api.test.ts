import {
	deleteDataTableRowsApi,
	downloadDataTableCsvApi,
} from '@/features/core/dataTable/dataTable.api';
import { makeRestApiRequest, requestResponse } from '@n8n/rest-api-client';
import { expect } from 'vitest';

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
	requestResponse: vi.fn(),
}));

describe('dataTable.api', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('deleteDataTableRowsApi', () => {
		it('should make DELETE request with correct parameters', async () => {
			const dataTableId = 'test-dataTable-id';
			const projectId = 'test-project-id';
			const rowIds = [1, 2, 3];

			vi.mocked(makeRestApiRequest).mockResolvedValue(true);

			const result = await deleteDataTableRowsApi(
				{ baseUrl: '/rest', pushRef: 'test-push-ref' },
				dataTableId,
				rowIds,
				projectId,
			);

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				expect.anything(),
				'DELETE',
				`/projects/${projectId}/data-tables/${dataTableId}/rows`,
				{
					filter: {
						type: 'or',
						filters: [
							{ columnName: 'id', condition: 'eq', value: 1 },
							{ columnName: 'id', condition: 'eq', value: 2 },
							{ columnName: 'id', condition: 'eq', value: 3 },
						],
					},
				},
			);
			expect(result).toBe(true);
		});
	});

	describe('downloadDataTableCsvApi', () => {
		it.each([
			{
				header: 'attachment; filename="Table.csv"',
				filename: 'Table.csv',
			},
			{
				header: 'attachment; filename="Table \\"With\\".csv"',
				filename: 'Table "With".csv',
			},
			{
				header: "attachment; filename=____.csv; filename*=UTF-8''T%C3%A4ble%20%E2%98%83.csv",
				filename: 'Täble ☃.csv',
			},
		])(
			'requests an authenticated Blob and reads the filename from Content-Disposition',
			async ({ header, filename }) => {
				const blob = new Blob(['\uFEFFid,name'], { type: 'text/csv;charset=utf-8' });
				vi.mocked(requestResponse).mockResolvedValue({
					data: blob,
					headers: { 'content-disposition': header },
				} as never);

				const result = await downloadDataTableCsvApi(
					{ baseUrl: '/rest', pushRef: 'push-ref' },
					'data-table-id',
					'project-id',
					false,
				);

				expect(requestResponse).toHaveBeenCalledWith({
					method: 'GET',
					baseURL: '/rest',
					endpoint: '/projects/project-id/data-tables/data-table-id/download-csv',
					headers: { 'push-ref': 'push-ref' },
					data: { includeSystemColumns: false },
					responseType: 'blob',
				});
				expect(result).toEqual({ blob, filename });
			},
		);
	});
});
