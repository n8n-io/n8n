import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import nock from 'nock';

import { HOST, recorded, replay } from './recorded';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

const credentials = {
	sapODataApi: {
		host: HOST,
		authentication: 'basicAuth',
		username: 'test-user',
		password: 'test-password',
		sapClient: '100',
		testServicePath: '/sap/opu/odata/sap/API_BUSINESS_PARTNER',
	},
};

describe('SAP OData node, read operations against recorded S/4HANA answers', () => {
	afterEach(() => nock.cleanAll());

	describe('Entity -> Get (V2)', () => {
		beforeAll(() => {
			replay(recorded('fixtures/s4hana-v2-business-partner-get.json'), { accept: /json/ });
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/entity-get.workflow.json'],
		});
	});

	describe('Entity -> Get Many (V2)', () => {
		beforeAll(() => {
			replay(recorded('fixtures/s4hana-v2-business-partner-getAll.json'), { accept: /json/ });
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/entity-getAll.workflow.json'],
		});
	});

	describe('Metadata -> Get Entity Sets (V2)', () => {
		beforeAll(() => {
			replay(recorded('fixtures/s4hana-v2-business-partner-metadata.json'));
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/metadata-getEntitySets.workflow.json'],
		});
	});
});
