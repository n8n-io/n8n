import { NodeConnectionTypes, isTriggerNodeType, type INode } from 'n8n-workflow';

import {
	AI_AGENT_NODE_TYPE,
	MIN_AI_AGENT_VERSION,
	TOOL_WORKFLOW_NODE_TYPE,
	isSupportedSubNodeType,
} from './ai-node-allowlist';
import { finalReason, makeReason, temporaryReason } from './reason';
import { readSubNodeTrees, type SubNodeLink, type SubNodeTreeProblem } from './sub-node-trees';
import type { EngineV2EligibilityWorkflow, EngineV2Reason } from './types';

const SPLIT_IN_BATCHES_NODE_TYPE = 'n8n-nodes-base.splitInBatches';

/**
 * Checks the AI Agent nodes that the trigger reaches, and the sub-node trees of every
 * node that the trigger reaches.
 *
 * Two kinds of rules:
 * - Rules that mirror the sub-node refusals of `V1WorkflowConverter`.
 * - Rules that allow only the AI nodes that engine v2 is tested with
 *   (`ai-node-allowlist.ts`). Engine v2 can run more, but the check refuses the rest
 *   until a test covers them.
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
	if (node.type !== AI_AGENT_NODE_TYPE || node.typeVersion >= MIN_AI_AGENT_VERSION) return [];
	return [
		temporaryReason(
			node,
			'AI_AGENT_VERSION',
			`it is an AI Agent node of version ${node.typeVersion}, and engine v2 runs only version ${MIN_AI_AGENT_VERSION} or later`,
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

	if (subNode.type === TOOL_WORKFLOW_NODE_TYPE) {
		reasons.push(temporaryReason(subNode, 'AI_WORKFLOW_TOOL', 'it is a Call n8n Workflow tool'));
	} else if (!isSupportedSubNodeType(subNode.type, connectionType)) {
		reasons.push(unsupportedSubNodeReason(subNode, connectionType));
	}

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

function unsupportedSubNodeReason(subNode: INode, connectionType: string): EngineV2Reason {
	switch (connectionType) {
		case NodeConnectionTypes.AiMemory:
			return temporaryReason(subNode, 'AI_MEMORY_NODE', 'it is a memory sub-node');
		case NodeConnectionTypes.AiOutputParser:
			return temporaryReason(subNode, 'AI_OUTPUT_PARSER', 'it is an output parser sub-node');
		case NodeConnectionTypes.AiTool:
			return temporaryReason(
				subNode,
				'AI_TOOL_NOT_SUPPORTED',
				'engine v2 runs only some tools, and this tool is not one of them',
			);
		default:
			return makeReason({
				code: 'AI_NODE',
				kind: 'temporary',
				node: subNode,
				problem: `Engine v2 does not run the "${subNode.name}" node yet.`,
			});
	}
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
