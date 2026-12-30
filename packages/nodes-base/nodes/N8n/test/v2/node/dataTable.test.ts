import { setupN8nV2Harness, testData } from './helpers';

describe('N8nV2 data table operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should return success when a row update returns true',
			{
				resource: 'dataTable',
				operation: 'updateDataTableRows',
				dataTableId: 'abcDEF1234567890',
				filter: '{"filters":[{"columnName":"status","condition":"eq","value":"archived"}]}',
				data: '{"status":"done"}',
			},
			[
				{
					method: 'patch',
					path: '/data-tables/abcDEF1234567890/rows/update',
					requestBody: {
						filter: {
							filters: [{ columnName: 'status', condition: 'eq', value: 'archived' }],
						},
						data: { status: 'done' },
					},
					statusCode: 200,
					responseBody: true,
				},
			],
			[{ success: true }],
		),
	);
});
