import type { INodeParameters } from 'n8n-workflow';
import type { RequestHeaderMatcher } from 'nock';

import { failsWith, setupN8nV2Harness, testData } from './helpers';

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

	const tag = { id: 'tag1', name: 'prod' };

	harness.setupTest(
		testData(
			'should send the tag list as the whole request body and return one item per tag',
			{
				operation: 'updateWorkflowTags',
				workflowId: 'wf1',
				body: '[{"id": "tag1"}, {"id": "tag2"}]',
			},
			[
				{
					method: 'put',
					path: '/workflows/wf1/tags',
					requestBody: [{ id: 'tag1' }, { id: 'tag2' }],
					statusCode: 200,
					responseBody: [tag, { id: 'tag2', name: 'beta' }],
				},
			],
			[tag, { id: 'tag2', name: 'beta' }],
		),
	);

	harness.setupTest(
		testData(
			'should send an empty tag list as the request body',
			{
				operation: 'updateWorkflowTags',
				workflowId: 'wf1',
				body: '[]',
			},
			[
				{
					method: 'put',
					path: '/workflows/wf1/tags',
					requestBody: [],
					statusCode: 200,
					responseBody: [],
				},
			],
			[],
		),
	);

	harness.setupTest(
		failsWith(
			'Could not find workflow with ID: wf1',
			testData(
				'should show the API message in the headline of a 404 error',
				{ operation: 'getWorkflow', workflowId: 'wf1' },
				[
					{
						method: 'get',
						path: '/workflows/wf1',
						statusCode: 404,
						responseBody: { message: 'Could not find workflow with ID: wf1' },
					},
				],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'Workflow name is already in use',
			testData(
				'should show the API message in the headline of a 400 error',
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
						statusCode: 400,
						responseBody: { message: 'Workflow name is already in use' },
					},
				],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'Plan lacks license for this feature',
			testData(
				'should show the API message in the headline of a 403 error',
				{ operation: 'getWorkflows', returnAll: false, limit: 5 },
				[
					{
						method: 'get',
						path: '/workflows?limit=5',
						statusCode: 403,
						responseBody: { message: 'Plan lacks license for this feature' },
					},
				],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'The service was not able to process your request',
			testData(
				'should keep the status message for a 500 error',
				{ operation: 'getWorkflow', workflowId: 'wf1' },
				[
					{
						method: 'get',
						path: '/workflows/wf1',
						statusCode: 500,
						responseBody: { message: 'Internal server error' },
					},
				],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'An invalid cursor was provided',
			testData(
				'should stop on an error in a later page when Return All is on',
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
						statusCode: 400,
						responseBody: { message: 'An invalid cursor was provided' },
					},
				],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'The resource you are requesting could not be found',
			testData(
				'should keep the status message when a 404 error has a plain text body',
				{ operation: 'getWorkflow', workflowId: 'wf1' },
				[{ method: 'get', path: '/workflows/wf1', statusCode: 404, responseBody: 'Not Found' }],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'Bad request - please check your parameters',
			testData(
				'should keep the status message when a 400 error has no message',
				{ operation: 'getWorkflow', workflowId: 'wf1' },
				[{ method: 'get', path: '/workflows/wf1', statusCode: 400, responseBody: {} }],
				[],
			),
		),
	);

	harness.setupTest(
		failsWith(
			'Bad request - please check your parameters',
			testData(
				'should keep the status message when a 400 error has a message that is not a string',
				{ operation: 'getWorkflow', workflowId: 'wf1' },
				[{ method: 'get', path: '/workflows/wf1', statusCode: 400, responseBody: { message: 42 } }],
				[],
			),
		),
	);
});
