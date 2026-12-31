import type { WorkflowEntity } from '@n8n/db';
import type { INodeTypes } from 'n8n-workflow';
import { Workflow } from 'n8n-workflow';

import type { WorkflowTriggerVersion } from './enabled-trigger-nodes';

/** Applies `version` to `dbWorkflow` and builds the active workflow that its triggers are armed on. */
export function createTriggerWorkflow(
	dbWorkflow: WorkflowEntity,
	version: WorkflowTriggerVersion,
	nodeTypes: INodeTypes,
): Workflow {
	// TODO: Remove this mutation once trigger registration accepts immutable version data.
	dbWorkflow.nodes = version.nodes;
	dbWorkflow.connections = version.connections;

	return new Workflow({
		id: dbWorkflow.id,
		name: dbWorkflow.name,
		nodes: dbWorkflow.nodes,
		connections: dbWorkflow.connections,
		active: true,
		nodeTypes,
		staticData: dbWorkflow.staticData,
		settings: dbWorkflow.settings,
	});
}
