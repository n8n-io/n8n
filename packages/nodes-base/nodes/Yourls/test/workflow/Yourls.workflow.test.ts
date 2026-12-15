import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import nock from 'nock';

describe('Yourls > Workflows', () => {
	const credentials = {
		yourlsApi: {
			url: 'https://sho.rt',
			signature: 'fake-signature',
		},
	};

	beforeAll(() => {
		const api = nock('https://sho.rt');
		api
			.get('/yourls-api.php')
			.query({
				action: 'shorturl',
				url: 'https://n8n.io/',
				signature: 'fake-signature',
				format: 'json',
			})
			.reply(200, { status: 'success', shorturl: 'https://sho.rt/n8n' });
		api
			.get('/yourls-api.php')
			.query({
				action: 'expand',
				shorturl: 'https://sho.rt/n8n',
				signature: 'fake-signature',
				format: 'json',
			})
			.reply(200, { longurl: 'https://n8n.io/' });
		api
			.get('/yourls-api.php')
			.query({
				action: 'url-stats',
				shorturl: 'https://sho.rt/n8n',
				signature: 'fake-signature',
				format: 'json',
			})
			.reply(200, { link: { clicks: '3' } });
	});

	new NodeTestHarness().setupTests({
		credentials,
		workflowFiles: ['requests.workflow.json'],
		customAssertions: () => expect(nock.pendingMocks()).toEqual([]),
	});
});

// NODE-5993: YOURLS node returns 400 error despite valid credentials and parameters
describe('Yourls > URL Shorten (NODE-5993)', () => {
	const credentials = {
		yourlsApi: {
			url: 'https://my-yourls.com',
			signature: 'valid-signature',
		},
	};

	const shortenResponse = {
		status: 'success',
		code: '',
		message: 'https://test.com/test added to database',
		errorCode: '',
		statusCode: '200',
		url: {
			keyword: 'abc123',
			url: 'https://test.com/test',
			title: 'Test',
			date: '2026-09-16 19:19:05',
			ip: '127.0.0.1',
		},
		title: 'Test',
		shorturl: 'https://my-yourls.com/abc123',
	};

	let scope: nock.Scope;

	beforeEach(() => {
		scope = nock('https://my-yourls.com')
			.get('/yourls-api.php')
			.query({
				action: 'shorturl',
				url: 'https://test.com/test',
				signature: 'valid-signature',
				format: 'json',
			})
			.reply(function (_uri, requestBody) {
				const hasBody =
					(typeof requestBody === 'string' && requestBody.length > 0) ||
					(typeof requestBody === 'object' && requestBody !== null);
				if (hasBody || this.req.headers['content-type'] || this.req.headers['content-length']) {
					return [400, 'Bad Request'];
				}
				return [200, shortenResponse];
			});
	});

	afterEach(() => {
		nock.cleanAll();
	});

	new NodeTestHarness().setupTest(
		{
			description: 'shortens a URL without sending a body or content headers on the GET request',
			input: {
				workflowData: {
					nodes: [
						{
							id: 'trigger',
							name: 'Trigger',
							type: 'n8n-nodes-base.manualTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
						{
							id: 'yourls-shorten',
							name: 'URL Shorten',
							type: 'n8n-nodes-base.yourls',
							typeVersion: 1,
							position: [300, 0],
							credentials: {
								yourlsApi: {
									id: '1',
									name: 'Yourls account',
								},
							},
							parameters: {
								resource: 'url',
								operation: 'shorten',
								url: 'https://test.com/test',
								additionalFields: {},
							},
						},
					],
					connections: {
						Trigger: {
							main: [[{ node: 'URL Shorten', type: 'main', index: 0 }]],
						},
					},
				},
			},
			output: {
				nodeData: {
					'URL Shorten': [[{ json: shortenResponse }]],
				},
			},
		},
		{
			credentials,
			customAssertions: () => expect(scope.isDone()).toBe(true),
		},
	);
});
