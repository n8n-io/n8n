import { failsWith, inTimeZone, setupN8nV2Harness, testData } from './helpers';

const execution = { id: '123', status: 'success', workflowId: 'wf1' };

describe('N8nV2 execution operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the execution ID in the request path',
			{ resource: 'execution', operation: 'getExecution', executionId: '123' },
			[{ method: 'get', path: '/executions/123', statusCode: 200, responseBody: execution }],
			[execution],
		),
	);

	harness.setupTest(
		testData(
			'should send the limit in the query when Return All is off',
			{ resource: 'execution', operation: 'getExecutions', returnAll: false, limit: 5 },
			[
				{
					method: 'get',
					path: '/executions?limit=5',
					statusCode: 200,
					responseBody: { data: [execution], nextCursor: null },
				},
			],
			[execution],
		),
	);

	harness.setupTest(
		testData(
			'should send the workflow ID from a workflow URL in the query',
			{
				resource: 'execution',
				operation: 'getExecutions',
				returnAll: true,
				options: {
					workflowId: { __rl: true, mode: 'url', value: 'https://test.app.n8n.cloud/workflow/wf1' },
				},
			},
			[
				{
					method: 'get',
					path: '/executions?workflowId=wf1',
					statusCode: 200,
					responseBody: { data: [execution], nextCursor: null },
				},
			],
			[execution],
		),
	);

	harness.setupTest(
		inTimeZone(
			'Europe/Berlin',
			testData(
				'should send a picked date with the offset of the workflow time zone',
				{
					resource: 'execution',
					operation: 'getExecutions',
					returnAll: true,
					options: { startedAfter: '2024-03-10T09:30:00' },
				},
				[
					{
						method: 'get',
						path: '/executions?startedAfter=2024-03-10T09%3A30%3A00.000%2B01%3A00',
						statusCode: 200,
						responseBody: { data: [execution], nextCursor: null },
					},
				],
				[execution],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'Forbidden - perhaps check your credentials?',
			testData(
				'should keep the status message when a 403 error has only the status text',
				{ resource: 'execution', operation: 'getExecution', executionId: '123' },
				[
					{
						method: 'get',
						path: '/executions/123',
						statusCode: 403,
						responseBody: { message: 'Forbidden' },
					},
				],
				[],
			),
		),
	);
});
