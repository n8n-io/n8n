import type { INode } from 'n8n-workflow';

import type { SecurityRuleScan } from '../security-rule.types';

/**
 * A scan that keeps the node when a workflow has a node of one of `nodeTypes` that `matches`
 * accepts. With no such workflow, the rule resolves.
 */
export function scanForNodeType(
	nodeTypes: string[],
	matches: (node: INode) => boolean = () => true,
): SecurityRuleScan {
	let found = false;

	return {
		inspectWorkflow: (_workflowId, nodesGroupedByType) => {
			if (found) return;
			found = nodeTypes.some((type) => (nodesGroupedByType.get(type) ?? []).some(matches));
		},
		produceResult: () => (found ? 'kept' : 'resolved'),
	};
}
