import { NodeConnectionTypes, isTriggerNodeType, type INode } from 'n8n-workflow';

import {
	AGENT_TOOL_NODE_TYPE,
	AI_AGENT_NODE_TYPE,
	MIN_AI_AGENT_VERSION,
	findSubNodeDenial,
} from './ai-sub-node-denylist';
import { finalReason, temporaryReason } from './reason';
import { readSubNodeTrees, type SubNodeLink, type SubNodeTreeProblem } from './sub-node-trees';
import type { EngineV2EligibilityWorkflow, EngineV2Reason } from './types';

const SPLIT_IN_BATCHES_NODE_TYPE = 'n8n-nodes-base.splitInBatches';

/**
 * Checks the AI Agent nodes that the trigger reaches, and the sub-node trees of every
 * node that the trigger reaches.
 *
 * Two kinds of rules:
 * - Rules that mirror the sub-node refusals of `V1WorkflowConverter`.
 * - Rules that refuse the sub-nodes that engine v2 does not run yet
 *   (`ai-sub-node-denylist.ts`).
 *
 * `rooted` is the workflow from `rootWorkflow`. The sub-nodes are not in it, so the
 * rules read them from `workflow`.
 */
export function findSubNodeReasons(
	workflow: EngineV2EligibilityWorkflow,
	rooted: EngineV2EligibilityWorkflow,
): EngineV2Reason[] {
	// The converter does not read the sub-nodes of the fired trigger. The check does not
	// know which trigger fires, so it skips the sub-nodes of every trigger.
	const roots = rooted.nodes.filter(
		(node) => node.disabled !== true && !isTriggerNodeType(node.type),
	);
	const { links, problems } = readSubNodeTrees(workflow, roots);

	return dedupe([
		...roots.flatMap(findRootReasons),
		...problems.map(problemReason),
		...links.flatMap(findLinkReasons),
	]);
}

function findRootReasons(node: INode): EngineV2Reason[] {
	if (node.type !== AI_AGENT_NODE_TYPE) return [];
	return agentVersionReasons(node, 'an AI Agent node');
}

function agentVersionReasons(node: INode, what: string): EngineV2Reason[] {
	if (node.typeVersion >= MIN_AI_AGENT_VERSION) return [];
	return [
		temporaryReason(
			node,
			'AI_AGENT_VERSION',
			`it is ${what} of version ${node.typeVersion}, and engine v2 runs only version ${MIN_AI_AGENT_VERSION} or later`,
		),
	];
}

function problemReason(problem: SubNodeTreeProblem): EngineV2Reason {
	const { subNode } = problem;
	if (problem.kind === 'type-mismatch') {
		return finalReason(
			subNode,
			'SUB_NODE_INVALID',
			'invalid',
			`The "${subNode.name}" node has a connection with a type that is different from the type it is stored as. Connect the node again.`,
		);
	}
	const cycle = problem.cycle.map((name) => `"${name}"`).join(', ');
	return finalReason(
		subNode,
		'SUB_NODE_INVALID',
		'invalid',
		`The sub-nodes ${cycle} connect to each other in a cycle. Remove a connection to break the cycle.`,
	);
}

function findLinkReasons(link: SubNodeLink): EngineV2Reason[] {
	const { subNode, parent, connectionType } = link;

	if (isTriggerNodeType(subNode.type)) {
		return [notASubNodeReason(subNode, parent, 'a trigger')];
	}
	if (subNode.type === SPLIT_IN_BATCHES_NODE_TYPE) {
		return [notASubNodeReason(subNode, parent, 'a Loop Over Items node')];
	}

	const reasons: EngineV2Reason[] = [];
	if (subNode.retryOnFail === true) {
		// Not RETRY_ON_FAIL: its advice is an error setting, which a tool can't have either.
		reasons.push(
			temporaryReason(subNode, 'SUB_NODE_RETRY_ON_FAIL', 'it is a sub-node with Retry On Fail'),
		);
	}
	if (subNode.executeOnce === true) {
		reasons.push(
			temporaryReason(subNode, 'SUB_NODE_EXECUTE_ONCE', 'it is a sub-node with Execute Once'),
		);
	}
	// The converter refuses this setting only on a tool. TODO(CET-1298).
	if (
		connectionType === NodeConnectionTypes.AiTool &&
		(subNode.continueOnFail === true || subNode.onError !== undefined)
	) {
		reasons.push(
			temporaryReason(subNode, 'AI_TOOL_ERROR_SETTING', 'it is a tool with an "On Error" setting'),
		);
	}

	if (subNode.type === AGENT_TOOL_NODE_TYPE) {
		reasons.push(...agentVersionReasons(subNode, 'an AI Agent Tool node'));
	}

	const denial = findSubNodeDenial(subNode.type, connectionType);
	if (denial) reasons.push(temporaryReason(subNode, denial.code, denial.cause));

	return reasons;
}

function notASubNodeReason(subNode: INode, parent: INode, what: string): EngineV2Reason {
	return finalReason(
		subNode,
		'SUB_NODE_INVALID',
		'invalid',
		`The "${subNode.name}" node is ${what}, so it cannot be a sub-node of "${parent.name}". Remove the connection between them.`,
	);
}

/** A sub-node can connect to more than one node, but each reason counts once. */
function dedupe(reasons: EngineV2Reason[]): EngineV2Reason[] {
	const byKey = new Map<string, EngineV2Reason>();
	for (const reason of reasons) {
		const key = `${reason.code}|${reason.nodeName ?? ''}|${reason.message}`;
		if (!byKey.has(key)) byKey.set(key, reason);
	}
	return [...byKey.values()];
}
