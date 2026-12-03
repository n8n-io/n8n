import type { GraphAttachment, GraphNode, WorkflowGraph } from '../workflow-graph';

/**
 * An agent with a chat model, a plain tool and a tool behind an approval:
 *
 *   Trigger -> AI Agent -> Respond
 *   Chat model  -ai_languageModel-> AI Agent
 *   Approval    -ai_tool->          AI Agent
 *   Search tool -ai_tool->          Approval
 *   Calculator  -ai_tool->          AI Agent
 */
export function agentGraph(
	overrides: { nodes?: GraphNode[]; attachments?: GraphAttachment[] } = {},
): WorkflowGraph {
	return {
		nodes: overrides.nodes ?? [
			{ id: 'trigger', name: 'Trigger', type: 'trigger' },
			{ id: 'agent', name: 'AI Agent', type: 'v1-node', actionTargetKinds: ['ai_tool'] },
			{ id: 'respond', name: 'Respond', type: 'v1-node' },
			{ id: 'model', name: 'Chat model', type: 'attached' },
			{ id: 'approval', name: 'Approval', type: 'attached', actionTargetKinds: ['ai_tool'] },
			{ id: 'search', name: 'Search tool', type: 'attached' },
			{ id: 'calc', name: 'Calculator tool', type: 'attached' },
		],
		edges: [
			{ from: 'trigger', to: 'agent', outputIndex: 0, inputIndex: 0 },
			{ from: 'agent', to: 'respond', outputIndex: 0, inputIndex: 0 },
		],
		attachments: overrides.attachments ?? [
			{ from: 'model', to: 'agent', kind: 'ai_languageModel', inputIndex: 0 },
			{ from: 'approval', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
			{ from: 'search', to: 'approval', kind: 'ai_tool', inputIndex: 0 },
			{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		],
	};
}

export const tool = (id: string, name = id): GraphNode => ({ id, name, type: 'attached' });

export function withAttachments(attachments: GraphAttachment[], extraNodes: GraphNode[] = []) {
	const base = agentGraph();
	return agentGraph({ nodes: [...base.nodes, ...extraNodes], attachments });
}
