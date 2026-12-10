import type { INodeParameters } from 'n8n-workflow';
import type { RequestHeaderMatcher } from 'nock';

import { setupN8nV2Harness, testData } from './helpers';

const workflow = { id: 'wf1', name: 'Example workflow' };
const otherWorkflow = { id: 'wf2', name: 'Other workflow' };

describe('N8nV2 workflow operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the workflow ID from a workflow URL in the request path',
			{
				operation: 'getWorkflow',
				workflowId: { __rl: true, mode: 'url', value: 'https://test.app.n8n.cloud/workflow/wf1' },
			},
			[{ method: 'get', path: '/workflows/wf1', statusCode: 200, responseBody: workflow }],
			[workflow],
		),
	);

	harness.setupTest(
		testData(
			'should send the JSON fields of a new workflow as objects in the body',
			{
				operation: 'createWorkflow',
				name: 'Example workflow',
				nodes: '[]',
				connections: '{}',
				settings: '{ "executionOrder": "v1" }',
			},
			[
				{
					method: 'post',
					path: '/workflows',
					requestBody: {
						name: 'Example workflow',
						nodes: [],
						connections: {},
						settings: { executionOrder: 'v1' },
					},
					statusCode: 200,
					responseBody: workflow,
				},
			],
			[workflow],
		),
	);

	const createWorkflow = (
		description: string,
		options: INodeParameters,
		idempotencyKey: RequestHeaderMatcher,
	) =>
		testData(
			description,
			{ operation: 'createWorkflow', name: 'Example workflow', options },
			[
				{
					method: 'post',
					path: '/workflows',
					requestHeaders: { 'Idempotency-Key': idempotencyKey },
					statusCode: 200,
					responseBody: workflow,
				},
			],
			[workflow],
		);

	harness.setupTest(
		createWorkflow(
			'should send the idempotency key in the Idempotency-Key header',
			{ idempotencyKey: 'key-1' },
			'key-1',
		),
	);

	harness.setupTest(
		createWorkflow(
			'should send no Idempotency-Key header when the idempotency key is empty',
			{ idempotencyKey: '' },
			(value) => value === undefined,
		),
	);

	harness.setupTest(
		testData(
			'should return the workflows of all pages when Return All is on',
			{ operation: 'getWorkflows', returnAll: true },
			[
				{
					method: 'get',
					path: '/workflows',
					statusCode: 200,
					responseBody: { data: [workflow], nextCursor: 'page2' },
				},
				{
					method: 'get',
					path: '/workflows?cursor=page2',
					statusCode: 200,
					responseBody: { data: [otherWorkflow], nextCursor: null },
				},
			],
			[workflow, otherWorkflow],
		),
	);

	harness.setupTest(
		testData(
			'should keep an option in the request of each page when Return All is on',
			{ operation: 'getWorkflows', returnAll: true, options: { active: true } },
			[
				{
					method: 'get',
					path: '/workflows?active=true',
					statusCode: 200,
					responseBody: { data: [workflow], nextCursor: 'page2' },
				},
				{
					method: 'get',
					path: '/workflows?active=true&cursor=page2',
					statusCode: 200,
					responseBody: { data: [otherWorkflow], nextCursor: null },
				},
			],
			[workflow, otherWorkflow],
		),
	);
});
