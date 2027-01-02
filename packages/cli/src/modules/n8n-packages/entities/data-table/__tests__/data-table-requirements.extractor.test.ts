import type { WorkflowEntity } from '@n8n/db';

import { DataTableRequirementsExtractor } from '../data-table-requirements.extractor';

function makeWorkflow(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
	return {
		id: 'wf-abc1234567',
		name: 'My Workflow',
		nodes: [],
		connections: {},
		versionId: 'v1',
		active: false,
		isArchived: false,
		settings: undefined,
		parentFolder: null,
		...overrides,
	} as unknown as WorkflowEntity;
}

function makeDataTableNode(
	overrides: Partial<{
		id: string;
		type: string;
		dataTableId: { mode: string; value: string };
	}> = {},
): WorkflowEntity['nodes'][number] {
	return {
		id: overrides.id ?? 'n1',
		name: 'Data table',
		type: overrides.type ?? 'n8n-nodes-base.dataTable',
		typeVersion: 1,
		position: [0, 0],
		parameters: {
			dataTableId: {
				__rl: true,
				...(overrides.dataTableId ?? { mode: 'list', value: 'dt-1' }),
			},
		},
	};
}

describe('DataTableRequirementsExtractor', () => {
	const extractor = new DataTableRequirementsExtractor();

	it.each([
		{ name: 'mode "list"', node: { dataTableId: { mode: 'list', value: 'dt-1' } } },
		{ name: 'mode "id"', node: { dataTableId: { mode: 'id', value: 'dt-1' } } },
		{ name: 'the dataTableTool node type', node: { type: 'n8n-nodes-base.dataTableTool' } },
	])('extracts a requirement for $name', ({ node }) => {
		const workflow = makeWorkflow({ id: 'wf-1', nodes: [makeDataTableNode(node)] });

		expect(extractor.extract(workflow)).toEqual([{ workflowId: 'wf-1', dataTableId: 'dt-1' }]);
	});

	it.each([
		{
			name: 'mode "name", which has no static id',
			dataTableId: { mode: 'name', value: 'Customers' },
		},
		{ name: 'an expression', dataTableId: { mode: 'id', value: '={{ $json.tableId }}' } },
		{ name: 'a slot with no value selected yet', dataTableId: { mode: 'list', value: '' } },
	])('skips $name', ({ dataTableId }) => {
		const workflow = makeWorkflow({ nodes: [makeDataTableNode({ dataTableId })] });

		expect(extractor.extract(workflow)).toEqual([]);
	});

	it('dedupes when the same table id appears in two nodes of one workflow', () => {
		const workflow = makeWorkflow({
			id: 'wf-dup',
			nodes: [
				makeDataTableNode({ id: 'n1', dataTableId: { mode: 'list', value: 'dt-shared' } }),
				makeDataTableNode({ id: 'n2', dataTableId: { mode: 'id', value: 'dt-shared' } }),
			],
		});

		expect(extractor.extract(workflow)).toEqual([
			{ workflowId: 'wf-dup', dataTableId: 'dt-shared' },
		]);
	});
});
