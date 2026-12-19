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
		testServicePath: '/sap/opu/odata4/sap/api_cost_center/srvd_a2x/sap/costcenter/0001',
	},
};

const SESSION = /SAP_SESSIONID_S4H_100=recorded/;

/** CSRF token fetch at the service root, once per node run */
const tokenFetch = () =>
	replay(recorded('fixtures/s4hana-v4-cost-center-csrf.json'), { 'x-csrf-token': 'Fetch' });

describe('SAP OData node, write operations against recorded S/4HANA answers', () => {
	afterEach(() => {
		expect(nock.pendingMocks()).toEqual([]);
		nock.cleanAll();
	});

	describe('Entity -> Create with deep insert (V4)', () => {
		beforeAll(() => {
			tokenFetch();
			replay(recorded('fixtures/s4hana-v4-cost-center-create.json'), {
				'x-csrf-token': 'recorded-csrf-token',
				cookie: SESSION,
			});
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/entity-create.workflow.json'],
		});
	});

	describe('Entity -> Update with If-Match * chosen explicitly (V4)', () => {
		beforeAll(() => {
			tokenFetch();
			replay(recorded('fixtures/s4hana-v4-cost-center-update.json'), {
				'x-csrf-token': 'recorded-csrf-token',
				cookie: SESSION,
				'if-match': '*',
			});
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/entity-update.workflow.json'],
		});
	});

	describe('Entity -> Delete with If-Match * chosen explicitly (V4)', () => {
		beforeAll(() => {
			tokenFetch();
			replay(recorded('fixtures/s4hana-v4-cost-center-delete.json'), {
				'x-csrf-token': 'recorded-csrf-token',
				cookie: SESSION,
				'if-match': '*',
			});
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/entity-delete.workflow.json'],
		});
	});
});

// No S/4HANA recordings exist for these operations: the answers come from the
// local CAP mock (sap-node-mock-cap), OData V4. The workflows run the hidden
// Function Import operation, the picker values and the ETag option through
// the engine, which the unit tests set by hand.
describe('SAP OData node, calls against recorded CAP mock answers', () => {
	afterEach(() => {
		expect(nock.pendingMocks()).toEqual([]);
		nock.cleanAll();
	});

	describe('Function Import with a picker value (V4, CAP mock)', () => {
		beforeAll(() => {
			replay(recorded('fixtures/cap-v4-zmock-metadata.json'), {}, true);
			replay(recorded('fixtures/cap-v4-zmock-function-import.json'));
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/functionImport.workflow.json'],
		});
	});

	describe('Call on Entity with an action and the ETag option (V4, CAP mock)', () => {
		beforeAll(() => {
			replay(recorded('fixtures/cap-v4-zmock-metadata.json'), {}, true);
			replay(recorded('fixtures/cap-v4-zmock-csrf.json'), { 'x-csrf-token': 'Fetch' });
			replay(recorded('fixtures/cap-v4-zmock-bound-action.json'), {
				'x-csrf-token': 'recorded-csrf-token',
				cookie: /SAP_SESSIONID=recorded/,
				'if-match': 'W/"1"',
			});
		});

		new NodeTestHarness().setupTests({
			credentials,
			workflowFiles: ['workflows/entity-callEntityOperation.workflow.json'],
		});
	});
});
