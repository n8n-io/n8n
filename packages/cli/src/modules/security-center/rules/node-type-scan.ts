import type { INode } from 'n8n-workflow';

import type { SecurityRuleResult, SecurityRuleScan } from '../security-rule.types';

/**
 * A scan that reports the workflows with a node of one of `nodeTypes` that `matches` accepts.
 * With no such workflow, the rule resolves. Otherwise, it keeps the item open for a fix.
 */
export function scanForNodeType(
	nodeTypes: string | string[],
	matches: (node: INode) => boolean = () => true,
): SecurityRuleScan {
	const types = Array.isArray(nodeTypes) ? nodeTypes : [nodeTypes];
	const affected = new Set<string>();

	return {
		inspectWorkflow: (workflowId, nodesGroupedByType) => {
			const nodes = types.flatMap((type) => nodesGroupedByType.get(type) ?? []);
			if (nodes.some(matches)) affected.add(workflowId);
		},
		produceResult: (): SecurityRuleResult => ({
			decision: affected.size > 0 ? 'kept' : 'resolved',
			affectedWorkflowIds: [...affected],
		}),
	};
}
