import type { AppTemplateWorkflow } from '../../bindings/app-binding-ports';

type Node = AppTemplateWorkflow['nodes'][number];

export const TRIGGER_NAME = 'When Executed by Another Workflow';

// A type alias, because an interface does not fit the node parameter type.
export type WorkflowInput = {
	name: string;
	type: 'string' | 'number' | 'boolean';
};

type ColumnValue = string | number | boolean;

/** An n8n expression. */
export const expr = (code: string) => `={{ ${code} }}`;

/** Code that reads an input of the trigger. It also works in a later node. */
export const input = (name: string) => `$('${TRIGGER_NAME}').first().json.${name}`;

const tableRef = (table: string) => ({ __rl: true, value: `{{table:${table}}}`, mode: 'id' });

function slug(name: string) {
	return name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/** The entry point that apps can run. It declares the fields that the app sends. */
export function trigger(inputs: WorkflowInput[]): Node {
	return {
		id: slug(TRIGGER_NAME),
		name: TRIGGER_NAME,
		type: 'n8n-nodes-base.executeWorkflowTrigger',
		typeVersion: 1.1,
		position: [0, 0],
		parameters: { workflowInputs: { values: inputs } },
	};
}

/** Adds one row to a table of the template. */
export function insertRow(name: string, table: string, values: Record<string, ColumnValue>): Node {
	return {
		id: slug(name),
		name,
		type: 'n8n-nodes-base.dataTable',
		typeVersion: 1.1,
		position: [0, 0],
		parameters: {
			resource: 'row',
			operation: 'insert',
			dataTableId: tableRef(table),
			columns: { mappingMode: 'defineBelow', value: values, schema: [] },
		},
	};
}

/** Changes the rows that match every condition. A condition value can be an expression. */
export function updateRows(
	name: string,
	table: string,
	conditions: Array<{ column: string; value: ColumnValue }>,
	values: Record<string, ColumnValue>,
): Node {
	return {
		id: slug(name),
		name,
		type: 'n8n-nodes-base.dataTable',
		typeVersion: 1.1,
		position: [0, 0],
		parameters: {
			resource: 'row',
			operation: 'update',
			dataTableId: tableRef(table),
			matchType: 'allConditions',
			filters: {
				conditions: conditions.map(({ column, value }) => ({
					keyName: column,
					condition: 'eq',
					keyValue: value,
				})),
			},
			columns: { mappingMode: 'defineBelow', value: values, schema: [] },
		},
	};
}

/** A workflow that runs its nodes one after the other. */
export function workflow(name: string, nodes: Node[]): AppTemplateWorkflow {
	const connections: AppTemplateWorkflow['connections'] = {};
	nodes.slice(0, -1).forEach((node, index) => {
		connections[node.name] = {
			main: [[{ node: nodes[index + 1].name, type: 'main', index: 0 }]],
		};
	});
	return {
		name,
		settings: { executionOrder: 'v1' },
		nodes: nodes.map((node, index) => ({ ...node, position: [index * 260, 0] })),
		connections,
	};
}
