import { setupN8nV2Harness, testData } from './helpers';

const syslogDestination = {
	id: 'destination1',
	type: 'syslog',
	host: 'syslog.example.com',
	port: 1514,
	subscribedEvents: ['n8n.workflow'],
	circuitBreaker: { maxFailures: 3 },
};

const webhookDestination = {
	id: 'destination3',
	type: 'webhook',
	url: 'https://example.com/n8n-events',
	sendHeaders: true,
	specifyHeaders: 'keypair',
};

const sentryDestination = {
	id: 'destination2',
	type: 'sentry',
	dsn: 'https://key@sentry.example.com/1',
};

describe('N8nV2 log streaming operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the type, the fields of that type, and the circuit breaker fields as one object',
			{
				resource: 'logStreaming',
				operation: 'createLogStreamingDestination',
				type: 'syslog',
				host: 'syslog.example.com',
				options: { port: 1514, subscribedEvents: '["n8n.workflow"]', maxFailures: 3 },
			},
			[
				{
					method: 'post',
					path: '/settings/log-streaming/destinations',
					requestBody: {
						type: 'syslog',
						host: 'syslog.example.com',
						port: 1514,
						subscribedEvents: ['n8n.workflow'],
						circuitBreaker: { maxFailures: 3 },
					},
					statusCode: 200,
					responseBody: syslogDestination,
				},
			],
			[syslogDestination],
		),
	);

	harness.setupTest(
		testData(
			'should send keypair as Specify Headers when Send Headers is on and the user does not change Specify Headers',
			{
				resource: 'logStreaming',
				operation: 'createLogStreamingDestination',
				type: 'webhook',
				url: 'https://example.com/n8n-events',
				sendHeaders: true,
				headerParameters: { parameters: [{ name: 'Authorization', value: 'Bearer token' }] },
			},
			[
				{
					method: 'post',
					path: '/settings/log-streaming/destinations',
					requestBody: {
						type: 'webhook',
						url: 'https://example.com/n8n-events',
						sendHeaders: true,
						specifyHeaders: 'keypair',
						headerParameters: { parameters: [{ name: 'Authorization', value: 'Bearer token' }] },
						sendQuery: false,
					},
					statusCode: 200,
					responseBody: webhookDestination,
				},
			],
			[webhookDestination],
		),
	);

	harness.setupTest(
		testData(
			'should send JSON Query as a JSON string when Specify Query is json',
			{
				resource: 'logStreaming',
				operation: 'createLogStreamingDestination',
				type: 'webhook',
				url: 'https://example.com/n8n-events',
				sendQuery: true,
				specifyQuery: 'json',
				jsonQuery: '{"token": "abc"}',
			},
			[
				{
					method: 'post',
					path: '/settings/log-streaming/destinations',
					requestBody: {
						type: 'webhook',
						url: 'https://example.com/n8n-events',
						sendHeaders: false,
						sendQuery: true,
						specifyQuery: 'json',
						jsonQuery: '{"token": "abc"}',
					},
					statusCode: 200,
					responseBody: webhookDestination,
				},
			],
			[webhookDestination],
		),
	);

	harness.setupTest(
		testData(
			'should send all the fields of the destination on an update, also the fields that the user does not change',
			{
				resource: 'logStreaming',
				operation: 'updateLogStreamingDestination',
				destinationId: 'destination3',
				type: 'webhook',
				label: 'My webhook',
				subscribedEvents: '["*"]',
				url: 'https://example.com/n8n-events',
				httpOptions: '{"timeout": 5000}',
			},
			[
				{
					method: 'put',
					path: '/settings/log-streaming/destinations/destination3',
					requestBody: {
						type: 'webhook',
						label: 'My webhook',
						enabled: false,
						subscribedEvents: ['*'],
						anonymizeAuditMessages: false,
						circuitBreaker: { maxFailures: 5, failureWindow: 60000 },
						url: 'https://example.com/n8n-events',
						method: 'POST',
						sendHeaders: false,
						sendQuery: false,
						options: { timeout: 5000 },
					},
					statusCode: 200,
					responseBody: webhookDestination,
				},
			],
			[webhookDestination],
		),
	);

	harness.setupTest(
		testData(
			'should return one item for each destination in the list',
			{ resource: 'logStreaming', operation: 'getLogStreamingDestinations' },
			[
				{
					method: 'get',
					path: '/settings/log-streaming/destinations',
					statusCode: 200,
					responseBody: { data: [syslogDestination, sentryDestination] },
				},
			],
			[syslogDestination, sentryDestination],
		),
	);
});
