import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import nock from 'nock';

const hostsPage1 = `<?xml version="1.0" encoding="UTF-8" ?>
<HOST_LIST_OUTPUT>
	<RESPONSE>
		<DATETIME>2026-11-30T08:00:00Z</DATETIME>
		<HOST_LIST>
			<HOST><ID>101</ID><IP>10.0.0.1</IP><TRACKING_METHOD>IP</TRACKING_METHOD></HOST>
		</HOST_LIST>
		<WARNING>
			<CODE>1980</CODE>
			<TEXT>1 record limit exceeded. Use URL to get next batch of results.</TEXT>
			<URL><![CDATA[https://qualysapi.qualys.com/api/5.0/fo/asset/host/?action=list&truncation_limit=1&id_min=102]]></URL>
		</WARNING>
	</RESPONSE>
</HOST_LIST_OUTPUT>`;

const hostsPage2 = `<?xml version="1.0" encoding="UTF-8" ?>
<HOST_LIST_OUTPUT>
	<RESPONSE>
		<DATETIME>2026-11-30T08:00:01Z</DATETIME>
		<HOST_LIST>
			<HOST><ID>102</ID><IP>10.0.0.2</IP><TRACKING_METHOD>IP</TRACKING_METHOD></HOST>
		</HOST_LIST>
	</RESPONSE>
</HOST_LIST_OUTPUT>`;

const detections = `<?xml version="1.0" encoding="UTF-8" ?>
<HOST_LIST_VM_DETECTION_OUTPUT>
	<RESPONSE>
		<DATETIME>2026-11-30T08:00:00Z</DATETIME>
		<HOST_LIST>
			<HOST>
				<ID>101</ID>
				<IP>10.0.0.1</IP>
				<DETECTION_LIST>
					<DETECTION><QID>38170</QID><TYPE>Confirmed</TYPE><SEVERITY>3</SEVERITY><STATUS>Active</STATUS></DETECTION>
					<DETECTION><QID>11827</QID><TYPE>Potential</TYPE><SEVERITY>4</SEVERITY><STATUS>New</STATUS></DETECTION>
				</DETECTION_LIST>
			</HOST>
		</HOST_LIST>
	</RESPONSE>
</HOST_LIST_VM_DETECTION_OUTPUT>`;

const scans = `<?xml version="1.0" encoding="UTF-8" ?>
<SCAN_LIST_OUTPUT>
	<RESPONSE>
		<DATETIME>2026-11-30T08:00:00Z</DATETIME>
		<SCAN_LIST>
			<SCAN>
				<REF>scan/1796000000.12345</REF>
				<TYPE>Scheduled</TYPE>
				<TITLE><![CDATA[Weekly internal]]></TITLE>
				<STATUS><STATE>Finished</STATE></STATUS>
			</SCAN>
		</SCAN_LIST>
	</RESPONSE>
</SCAN_LIST_OUTPUT>`;

describe('Qualys > VMDR workflows', () => {
	const credentials = {
		qualysApiClientApi: {
			accessToken: '',
			pod: 'us1',
			clientGrant: 'oidc',
			clientId: 'test-client-id',
			clientSecret: 'test-client-secret',
			requestedWith: 'n8n application',
		},
		qualysApi: {
			username: 'test-user',
			password: 'test-password',
			requestedWith: 'n8n application',
		},
	};

	beforeAll(() => {
		// The API client credential gets its token before the first request.
		nock('https://gateway.qg1.apps.qualys.com')
			.post('/auth/oidc')
			.matchHeader('clientId', 'test-client-id')
			.matchHeader('clientSecret', 'test-client-secret')
			.reply(200, 'test-token');

		const api = nock('https://qualysapi.qualys.com');

		api
			.get('/api/5.0/fo/asset/host/')
			.query((query) => query.action === 'list' && query.id_min === undefined)
			.reply(200, hostsPage1, { 'Content-Type': 'application/xml' });
		api
			.get('/api/5.0/fo/asset/host/')
			.query({ action: 'list', truncation_limit: '1', id_min: '102' })
			.reply(200, hostsPage2, { 'Content-Type': 'application/xml' });
		api
			.get('/api/5.0/fo/asset/host/vm/detection/')
			.query((query) => query.action === 'list')
			.reply(200, detections, { 'Content-Type': 'application/xml' });
		api
			.get('/api/2.0/fo/scan/')
			.query((query) => query.action === 'list')
			.reply(200, scans, { 'Content-Type': 'application/xml' });
	});

	new NodeTestHarness().setupTests({
		credentials,
		workflowFiles: ['vmdr.workflow.json'],
		customAssertions: () => expect(nock.isDone()).toBe(true),
	});
});
