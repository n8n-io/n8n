import { setupN8nV2Harness, testData } from './helpers';

const syslogDestination = {
	id: 'destination1',
	type: 'syslog',
	host: 'syslog.example.com',
	port: 1514,
	subscribedEvents: ['n8n.workflow'],
	circuitBreaker: { maxFailures: 3 },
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
