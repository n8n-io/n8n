import type { INode } from 'n8n-workflow';

import type { SecurityRuleResult, SecurityRuleScan } from '../security-rule.types';

/**
 * A scan that reports the workflows with a node of `nodeType` that `matches` accepts. With no
 * such workflow, the rule resolves. Otherwise, it keeps the item open for a fix.
 */
export function scanForNodeType(
	nodeType: string,
	matches: (node: INode) => boolean = () => true,
): SecurityRuleScan {
	const affected = new Set<string>();

	return {
		inspectWorkflow: (workflowId, nodesGroupedByType) => {
			const nodes = nodesGroupedByType.get(nodeType) ?? [];
			if (nodes.some(matches)) affected.add(workflowId);
		},
		produceResult: (): SecurityRuleResult => ({
			decision: affected.size > 0 ? 'kept' : 'resolved',
			affectedWorkflowIds: [...affected],
		}),
	};
}
