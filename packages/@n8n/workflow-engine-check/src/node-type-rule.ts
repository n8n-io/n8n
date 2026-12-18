import type { INode } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { AI_AGENT_NODE_TYPE, findSubNodeDenial } from './ai-sub-node-denylist';
import {
	CORE_NODE_PACKAGES,
	NODE_TYPE_DENYLIST,
	type NodeTypeDenylistEntry,
} from './node-type-denylist';
import { makeReason } from './reason';
import type { EngineV2Reason, EngineV2ReasonCode } from './types';

function matchesEntry(nodeType: string, entry: NodeTypeDenylistEntry): boolean {
	return entry.type.endsWith('.') ? nodeType.startsWith(entry.type) : nodeType === entry.type;
}

function findDenialCode(nodeType: string): EngineV2ReasonCode | undefined {
	// The sub-node rules check the version of the AI Agent and its sub-nodes.
	if (nodeType === AI_AGENT_NODE_TYPE) return undefined;
	const entry = NODE_TYPE_DENYLIST.find((candidate) => matchesEntry(nodeType, candidate));
	if (entry) return entry.code;
	if (!CORE_NODE_PACKAGES.some((prefix) => nodeType.startsWith(prefix))) return 'COMMUNITY_NODE';
	return undefined;
}

/**
 * Reports whether engine v2 can run a node of this type. The editor asks this before the
 * node exists, for example in the node creator. Checks that look at the node version or
 * the node settings happen later.
 *
 * `connectionType` is the output the node connects with. Give it for a sub-node, for
 * example the `ai_tool` slot that the node creator was opened from: the sub-node
 * denylist then decides. Without it, or with `main`, the node-type rule decides.
 */
export function isNodeTypeSupported(nodeType: string, connectionType?: string): boolean {
	if (connectionType !== undefined && connectionType !== NodeConnectionTypes.Main) {
		return findSubNodeDenial(nodeType, connectionType) === undefined;
	}
	return findDenialCode(nodeType) === undefined;
}

/**
 * Engine v2 skips disabled nodes, so only enabled nodes count. Give only the nodes in the
 * main flow: the sub-node rules check the sub-nodes.
 */
export function findNodeTypeReasons(nodes: INode[]): EngineV2Reason[] {
	return nodes.flatMap((node) => {
		if (node.disabled === true) return [];
		const code = findDenialCode(node.type);
		if (!code) return [];
		const problem =
			code === 'COMMUNITY_NODE'
				? `Engine v2 does not run community or custom nodes such as "${node.name}" yet.`
				: `Engine v2 does not run the "${node.name}" node yet.`;
		return [makeReason({ code, kind: 'temporary', node, problem })];
	});
}
