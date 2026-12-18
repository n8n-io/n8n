import type { INode } from 'n8n-workflow';

import type { HardeningRuleScan } from '../hardening-rule.types';
import type { NodeRuleScanResult } from './node-hardening-rule';

/**
 * A scan that keeps the node when a workflow has a node of one of `nodeTypes` that `matches`
 * accepts. With no such workflow, the rule resolves.
 */
export function scanForNodeType(
	nodeTypes: string[],
	matches: (node: INode) => boolean = () => true,
): HardeningRuleScan<NodeRuleScanResult> {
	let found = false;

	return {
		inspectWorkflow: (_workflowId, nodesGroupedByType) => {
			if (found) return;
			found = nodeTypes.some((type) => (nodesGroupedByType.get(type) ?? []).some(matches));
		},
		produceResult: () => ({ decision: found ? 'kept' : 'resolved' }),
	};
}
