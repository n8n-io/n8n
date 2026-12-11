import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import { NodeTypes } from '@nodes-testing/node-types';
import type { IDataObject, INodeParameters, WorkflowTestData } from 'n8n-workflow';

import { N8nV2 } from '../../../v2/N8nV2.node';

type Mock = NonNullable<WorkflowTestData['nock']>['mocks'][number];

const baseUrl = 'https://test.app.n8n.cloud/api/v1';

export const testData = (
	description: string,
	parameters: INodeParameters,
	mocks: Mock[],
	output: IDataObject[],
): WorkflowTestData => ({
	description,
	input: {
		workflowData: {
			nodes: [
				{
					id: 'n8n-node',
					name: 'n8n',
					type: 'n8n-nodes-base.n8n',
					typeVersion: 2,
					position: [0, 0],
					parameters: { resource: 'workflow', ...parameters },
					credentials: { n8nApi: { id: 'n8n-credentials', name: 'n8n account' } },
				},
			],
			connections: {},
		},
	},
	credentials: { n8nApi: { apiKey: 'test-api-key', baseUrl } },
	nock: { baseUrl, mocks },
	output: { nodeData: { n8n: [output.map((json) => ({ json }))] } },
});

export const inTimeZone = (timezone: string, data: WorkflowTestData): WorkflowTestData => ({
	...data,
	input: { workflowData: { ...data.input.workflowData, settings: { timezone } } },
});

export const failsWith = (error: string, data: WorkflowTestData): WorkflowTestData => ({
	...data,
	output: { nodeData: {}, error },
});

export function setupN8nV2Harness() {
	const harness = new NodeTestHarness();
	const getNodeType = NodeTypes.prototype.getByNameAndVersion;
	const n8nV2 = new N8nV2({
		displayName: 'n8n',
		name: 'n8n',
		group: ['transform'],
		description: 'Handle events and perform actions on your n8n instance',
	});

	beforeEach(() => {
		vi.spyOn(NodeTypes.prototype, 'getByNameAndVersion').mockImplementation(function (
			this: NodeTypes,
			type,
			version,
		) {
			return type === 'n8n-nodes-base.n8n' && version === 2
				? n8nV2
				: getNodeType.call(this, type, version);
		});
	});

	return harness;
}
