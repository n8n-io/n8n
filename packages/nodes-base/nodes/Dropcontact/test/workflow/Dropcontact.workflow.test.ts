import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import nock from 'nock';

describe('Dropcontact > Workflows', () => {
	const credentials = { dropcontactApi: { apiKey: 'fake-api-key' } };
	const mock = nock('https://api.dropcontact.com');
	let timer: NodeJS.Timeout;
	const { clearInterval, setInterval } = global;

	beforeAll(() => {
		timer = setInterval(() => vi.advanceTimersByTime(1000), 10);
		vi.useFakeTimers();
		mock
			.post('/v1/enrich/all', {
				data: [{ email: 'lea@example.com' }],
				siren: false,
				language: 'en',
			})
			.reply(200, { request_id: 'Pq3Lm9Xc1Vb', success: true, error: false });
		mock.get('/v1/enrich/all/Pq3Lm9Xc1Vb').reply(200, {
			success: false,
			error: false,
			reason: 'Request not ready yet, try again in 30 seconds',
		});
		mock
			.get('/v1/enrich/all/Pq3Lm9Xc1Vb')
			.reply(200, { success: true, data: [{ email: [{ email: 'lea@example.com' }] }] });
		mock
			.post('/v1/enrich/all', {
				data: [{ email: 'nathan@example.com' }],
				siren: false,
				language: 'en',
			})
			.reply(200, { request_id: 'Rq7Pz3Mn5Yt', success: true, error: false });
		mock
			.post('/v1/enrich/all', {
				data: [{ email: 'jan@example.com' }],
				siren: false,
				language: 'en',
			})
			.reply(200, { request_id: 'Hw4Vb8Nc2Ks', success: true, error: false });
		mock
			.get('/v1/enrich/all/Hw4Vb8Nc2Ks')
			.reply(200, { success: true, data: [{ email: [{ email: 'jan@example.com' }] }] });
		mock
			.get('/v1/enrich/all/kd8Fj2Lq9Xz')
			.reply(200, { success: true, data: [{ email: [{ email: 'anna@example.com' }] }] });
	});

	afterAll(() => {
		clearInterval(timer);
		vi.useRealTimers();
		expect(mock.isDone()).toBe(true);
	});

	new NodeTestHarness().setupTests({ credentials, workflowFiles: ['requests.workflow.json'] });
});
