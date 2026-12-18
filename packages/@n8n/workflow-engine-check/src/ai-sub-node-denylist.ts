import { NodeConnectionTypes } from 'n8n-workflow';

import { CORE_NODE_PACKAGES, NODE_TYPE_DENYLIST } from './node-type-denylist';
import type { EngineV2ReasonCode } from './types';

export const AI_AGENT_NODE_TYPE = '@n8n/n8n-nodes-langchain.agent';

/** Versions before 3 run the agent loop inside the node, so engine v2 cannot spawn its tools. */
export const MIN_AI_AGENT_VERSION = 3;

/** An AI Agent as a tool. It declares its own tool calls like the AI Agent, from the same version. */
export const AGENT_TOOL_NODE_TYPE = '@n8n/n8n-nodes-langchain.agentTool';

export interface AiSubNodeDenylistEntry {
	/** A node type. `*` matches any text. */
	type: string;
	/** The connection type that the entry applies to. Without it, the entry applies to all. */
	connectionType?: string;
	code: EngineV2ReasonCode;
	/** Completes "Engine v2 cannot run the X node yet, because …". */
	cause: string;
	/** The Linear ticket that removes this entry. */
	ticket: `${string}-${number}`;
}

const AI = '@n8n/n8n-nodes-langchain.';

/**
 * Connection types of sub-nodes that no test covers under an AI Agent. The document
 * loaders and text splitters connect only to a vector store that inserts documents, and
 * the retrievers connect only to chains. Engine v2 refuses these in the main flow. A
 * reranker can connect to a vector store under an AI Agent.
 */
const UNTESTED_CONNECTION_TYPES = [
	NodeConnectionTypes.AiDocument,
	NodeConnectionTypes.AiReranker,
	NodeConnectionTypes.AiRetriever,
	NodeConnectionTypes.AiTextSplitter,
];

/**
 * The sub-nodes that engine v2 does not run yet. Engine v2 runs every other sub-node of
 * an AI Agent of version `MIN_AI_AGENT_VERSION` or later. The first matching entry wins.
 * Remove an entry in the PR that makes engine v2 run the sub-node, with a test that
 * compares the run on engine v1 and engine v2.
 *
 * Also refused, without an entry: a sub-node from a community package, and a tool of an
 * `n8n-nodes-base` node in `NODE_TYPE_DENYLIST`.
 */
export const AI_SUB_NODE_DENYLIST: readonly AiSubNodeDenylistEntry[] = [
	{
		type: `${AI}toolWorkflow`,
		code: 'AI_WORKFLOW_TOOL',
		cause: 'it is a Call n8n Workflow tool',
		ticket: 'CET-780',
	},
	{
		type: `${AI}chatHitlTool`,
		code: 'AI_TOOL_NOT_SUPPORTED',
		cause: 'it is the Chat approval tool, which sends a chat reply',
		ticket: 'CET-1187',
	},
	{
		type: `${AI}chatTool`,
		code: 'AI_TOOL_NOT_SUPPORTED',
		cause: 'it is the Chat node as a tool, which sends a chat message',
		ticket: 'CET-1187',
	},
	// The AI vendor nodes as tools.
	...['alibabaCloud', 'anthropic', 'googleGemini', 'minimax', 'moonshot', 'ollama'].map(
		(name): AiSubNodeDenylistEntry => ({
			type: `${AI}${name}Tool`,
			code: 'AI_TOOL_NOT_SUPPORTED',
			cause: 'it is an AI vendor node as a tool, and no test covers it on engine v2 yet',
			ticket: 'CET-1305',
		}),
	),
	{
		type: `${AI}toolHttpRequest`,
		code: 'AI_TOOL_NOT_SUPPORTED',
		cause: 'it is the deprecated HTTP Request tool. Use the HTTP Request node as a tool',
		ticket: 'CET-780',
	},
	{
		type: `${AI}vectorStoreInMemory`,
		connectionType: NodeConnectionTypes.AiTool,
		code: 'AI_TOOL_NOT_SUPPORTED',
		cause: 'it is the Simple Vector Store, which keeps the documents in the process',
		ticket: 'CET-780',
	},
	{
		type: `${AI}vectorStoreInMemory`,
		code: 'AI_NODE',
		cause: 'it is the Simple Vector Store, which keeps the documents in the process',
		ticket: 'CET-780',
	},
	{
		type: `${AI}memoryBufferWindow`,
		code: 'AI_MEMORY_NODE',
		cause: 'it is Simple Memory, which keeps the chat history in the process',
		ticket: 'CET-780',
	},
	...['memoryLakebaseChat', 'memoryXata'].map(
		(name): AiSubNodeDenylistEntry => ({
			type: `${AI}${name}`,
			code: 'AI_MEMORY_NODE',
			cause: 'it is a memory sub-node that no test covers on engine v2 yet',
			ticket: 'CET-780',
		}),
	),
	...UNTESTED_CONNECTION_TYPES.map(
		(connectionType): AiSubNodeDenylistEntry => ({
			type: '*',
			connectionType,
			code: 'AI_NODE',
			cause: 'it is a sub-node that no test covers under an AI Agent on engine v2 yet',
			ticket: 'CET-780',
		}),
	),
	// The text completion models. The chat models are `lmChat*`.
	...['lmCohere', 'lmLemonade', 'lmOllama', 'lmOpenAi', 'lmOpenHuggingFaceInference'].map(
		(name): AiSubNodeDenylistEntry => ({
			type: `${AI}${name}`,
			code: 'AI_NODE',
			cause: 'it is a text completion model, and the AI Agent needs a chat model',
			ticket: 'CET-780',
		}),
	),
	{
		type: `${AI}modelSelector`,
		code: 'AI_NODE',
		cause: 'it is a Model Selector, and no test covers it on engine v2 yet',
		ticket: 'CET-780',
	},
];

export interface AiSubNodeDenial {
	code: EngineV2ReasonCode;
	cause: string;
}

function matchesType(nodeType: string, pattern: string): boolean {
	const parts = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
	return new RegExp(`^${parts.join('.*')}$`).test(nodeType);
}

const APP_TOOL_PATTERN = /^(n8n-nodes-base\.\w+)Tool$/;

/**
 * Reports why engine v2 does not run a sub-node of this type on this connection type, or
 * `undefined` when it runs it. This is a type-only check: the sub-node rules also check
 * the version and the settings of the sub-node.
 */
export function findSubNodeDenial(
	nodeType: string,
	connectionType: string,
): AiSubNodeDenial | undefined {
	if (!CORE_NODE_PACKAGES.some((prefix) => nodeType.startsWith(prefix))) {
		return { code: 'COMMUNITY_NODE', cause: 'it is a community or custom node' };
	}
	const entry = AI_SUB_NODE_DENYLIST.find(
		(candidate) =>
			(candidate.connectionType === undefined || candidate.connectionType === connectionType) &&
			matchesType(nodeType, candidate.type),
	);
	if (entry) return { code: entry.code, cause: entry.cause };

	// A node of n8n-nodes-base as a tool runs the code of the node.
	const baseType = APP_TOOL_PATTERN.exec(nodeType)?.[1];
	if (baseType !== undefined && NODE_TYPE_DENYLIST.some((denied) => denied.type === baseType)) {
		return { code: 'AI_TOOL_NOT_SUPPORTED', cause: 'engine v2 does not run this node yet' };
	}
	return undefined;
}
