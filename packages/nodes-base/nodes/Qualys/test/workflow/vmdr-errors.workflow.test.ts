import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import nock from 'nock';

const loginRejected = `<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE SIMPLE_RETURN SYSTEM "https://qualysapi.qualys.com/api/4.0/simple_return.dtd">
<SIMPLE_RETURN>
	<RESPONSE>
		<DATETIME>2026-11-30T08:00:00Z</DATETIME>
		<CODE>2000</CODE>
		<TEXT>Bad Login/Password</TEXT>
	</RESPONSE>
</SIMPLE_RETURN>`;

const rateLimited = `<?xml version="1.0" encoding="UTF-8" ?>
<SIMPLE_RETURN>
	<RESPONSE>
		<DATETIME>2026-11-30T08:00:00Z</DATETIME>
		<CODE>1960</CODE>
		<TEXT>This API cannot be run again for another 3600 seconds.</TEXT>
	</RESPONSE>
</SIMPLE_RETURN>`;

describe('Qualys > VMDR error workflows', () => {
	const credentials = {
		qualysApiClientApi: {
			accessToken: 'revoked-token',
			pod: 'us1',
			clientId: 'test-client-id',
			clientSecret: 'test-client-secret',
			requestedWith: 'n8n application',
		},
		qualysApi: {
			username: 'test-user',
			password: 'wrong-password',
			requestedWith: 'n8n application',
		},
	};

	beforeAll(() => {
		const api = nock('https://qualysapi.qualys.com');

		// n8n sends a rejected request once more for every credential type. The
		// second 401 becomes the node's error.
		api
			.get('/api/5.0/fo/asset/host/')
			.query(true)
			.times(2)
			.reply(401, loginRejected, { 'Content-Type': 'application/xml' });

		api
			.get('/api/5.0/fo/asset/host/vm/detection/')
			.query(true)
			.times(2)
			.reply(401, loginRejected, { 'Content-Type': 'application/xml' });

		// The wait is longer than the node waits for, so it fails at once.
		api.get('/api/2.0/fo/scan/').query(true).reply(409, rateLimited, {
			'Content-Type': 'application/xml',
			'X-RateLimit-ToWait-Sec': '3600',
		});

		// "Invalid Filter" fails validation before it sends a request.
	});

	new NodeTestHarness().setupTests({
		credentials,
		workflowFiles: ['vmdr-errors.workflow.json'],
		customAssertions: () => expect(nock.isDone()).toBe(true),
	});
});
