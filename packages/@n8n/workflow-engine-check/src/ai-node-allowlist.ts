import { NodeConnectionTypes } from 'n8n-workflow';

export const AI_AGENT_NODE_TYPE = '@n8n/n8n-nodes-langchain.agent';

/** Versions before 3 run the agent loop inside the node, so engine v2 cannot spawn its tools. */
export const MIN_AI_AGENT_VERSION = 3;

export const TOOL_WORKFLOW_NODE_TYPE = '@n8n/n8n-nodes-langchain.toolWorkflow';

/**
 * The sub-node types that engine v2 runs, for each connection type. An entry that ends
 * in `*` is a prefix. Every other sub-node is refused, whatever its package. Add a type
 * here in the PR that tests it on engine v2.
 */
export const SUPPORTED_SUB_NODE_TYPES: Readonly<Record<string, readonly string[]>> = {
	[NodeConnectionTypes.AiLanguageModel]: ['@n8n/n8n-nodes-langchain.lmChat*'],
	[NodeConnectionTypes.AiTool]: [
		'@n8n/n8n-nodes-langchain.toolCalculator',
		'n8n-nodes-base.httpRequestTool',
	],
};

function matchesType(nodeType: string, entry: string): boolean {
	return entry.endsWith('*') ? nodeType.startsWith(entry.slice(0, -1)) : nodeType === entry;
}

/** Reports whether engine v2 runs a sub-node of this type on this connection type. */
export function isSupportedSubNodeType(nodeType: string, connectionType: string): boolean {
	return (SUPPORTED_SUB_NODE_TYPES[connectionType] ?? []).some((entry) =>
		matchesType(nodeType, entry),
	);
}

/**
 * The AI node types that engine v2 runs in some place of a workflow. The node-type rule
 * lets these types through, and the sub-node rules check where they connect and which
 * version they have.
 */
export function isSupportedAiNodeType(nodeType: string): boolean {
	return (
		nodeType === AI_AGENT_NODE_TYPE ||
		Object.values(SUPPORTED_SUB_NODE_TYPES).some((entries) =>
			entries.some((entry) => matchesType(nodeType, entry)),
		)
	);
}
