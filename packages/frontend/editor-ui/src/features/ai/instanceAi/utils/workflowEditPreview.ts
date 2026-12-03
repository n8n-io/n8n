import type { InstanceAiWorkflowEditPreview } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import type { IConnections, INode, IWorkflowGroup } from 'n8n-workflow';

import type { IWorkflowDb } from '@/Interface';
import { toDiffWorkflow } from '@/features/workflows/workflowDiff/workflowDiff.utils';

/**
 * The diff keeps one workflow document for each workflow id and version id. The
 * live canvas uses the `latest` document, so the two sides need their own ids.
 */
export const EDIT_DIFF_CURRENT_VERSION_ID = 'instance-ai-edit-current';
export const EDIT_DIFF_PROPOSED_VERSION_ID = 'instance-ai-edit-proposed';

function isNode(value: unknown): value is INode {
	return (
		isRecord(value) &&
		typeof value.id === 'string' &&
		typeof value.name === 'string' &&
		typeof value.type === 'string' &&
		typeof value.typeVersion === 'number' &&
		Array.isArray(value.position) &&
		isRecord(value.parameters)
	);
}

function isNodeGroup(value: unknown): value is IWorkflowGroup {
	return (
		isRecord(value) &&
		typeof value.id === 'string' &&
		typeof value.name === 'string' &&
		Array.isArray(value.nodeIds)
	);
}

function isConnections(value: unknown): value is IConnections {
	return isRecord(value);
}

/**
 * The two workflows that the diff shows: the saved workflow, and the workflow
 * that an approved edit would save. Only the name, nodes, connections and node
 * groups come from the proposal. Settings stay as saved, so they show no change.
 *
 * `resolveNodeDefaults` runs on both sides. A node that the edit did not change
 * then compares equal, whichever side filled in its default parameters.
 */
export function buildEditDiffWorkflows(
	current: IWorkflowDb,
	proposed: InstanceAiWorkflowEditPreview,
	resolveNodeDefaults: (nodes: INode[]) => INode[],
): { current: IWorkflowDb; proposed: IWorkflowDb } {
	const proposedNodes = proposed.nodes.map((node) => ({ parameters: {}, ...node })).filter(isNode);
	const proposedGroups = proposed.nodeGroups?.filter(isNodeGroup);

	return {
		current: toDiffWorkflow({
			id: current.id,
			name: current.name,
			versionId: EDIT_DIFF_CURRENT_VERSION_ID,
			nodes: resolveNodeDefaults(current.nodes),
			connections: current.connections,
			nodeGroups: current.nodeGroups,
			settings: current.settings,
		}),
		proposed: toDiffWorkflow({
			id: current.id,
			name: proposed.name ?? current.name,
			versionId: EDIT_DIFF_PROPOSED_VERSION_ID,
			nodes: resolveNodeDefaults(proposedNodes),
			connections: isConnections(proposed.connections) ? proposed.connections : {},
			nodeGroups: proposedGroups ?? current.nodeGroups,
			settings: current.settings,
		}),
	};
}
