import { describe, expect, it } from 'vitest';

import { workflowGraphSchema } from '../../server/start-execution.schema';
import { isActionTargetOf } from '../action-targets';
import { GraphValidationError } from '../graph-validation.error';
import { validateExecutableGraph } from '../validate-executable-graph';
import type { GraphEdge, GraphNode, WorkflowGraph } from '../workflow-graph';

/**
 * An agent that can call two tools, one of them behind an approval:
 *
 *   Trigger -> AI Agent -> Respond
 *   AI Agent targets Approval, Search tool and Calculator tool
 *
 * The agent declares the approval first and the search tool once a human
 * approved, so it lists both.
 */
function agentGraph(overrides: { nodes?: GraphNode[]; edges?: GraphEdge[] } = {}): WorkflowGraph {
	return {
		nodes: overrides.nodes ?? [
			{ id: 'trigger', name: 'Trigger', type: 'trigger' },
			{
				id: 'agent',
				name: 'AI Agent',
				type: 'v1-node',
				actionTargets: ['approval', 'search', 'calc'],
			},
			{ id: 'respond', name: 'Respond', type: 'v1-node' },
			{ id: 'approval', name: 'Approval', type: 'action-target' },
			{ id: 'search', name: 'Search tool', type: 'action-target' },
			{ id: 'calc', name: 'Calculator tool', type: 'action-target' },
		],
		edges: overrides.edges ?? [
			{ from: 'trigger', to: 'agent', outputIndex: 0, inputIndex: 0 },
			{ from: 'agent', to: 'respond', outputIndex: 0, inputIndex: 0 },
		],
	};
}

function withAgentTargets(actionTargets: string[]): WorkflowGraph {
	const graph = agentGraph();
	return agentGraph({
		nodes: graph.nodes.map((node) => (node.id === 'agent' ? { ...node, actionTargets } : node)),
	});
}

describe('validateExecutableGraph with action targets', () => {
	it('accepts the agent graph', () => {
		expect(() => validateExecutableGraph(agentGraph())).not.toThrow();
	});

	it('accepts a graph without action targets', () => {
		const graph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Trigger', type: 'trigger' },
				{ id: 'a', name: 'A', type: 'v1-node', actionTargets: [] },
			],
			edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 }],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts an action-target node that targets other action-target nodes', () => {
		const graph = agentGraph({
			nodes: [
				...agentGraph().nodes.map((node) =>
					node.id === 'calc' ? { ...node, actionTargets: ['search'] } : node,
				),
			],
		});

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts an action-target node that no node targets', () => {
		expect(() => validateExecutableGraph(withAgentTargets(['search']))).not.toThrow();
	});

	it.each([
		{
			name: 'a node that is not in the graph',
			actionTargets: ['ghost'],
			reason: 'Action target "ghost" of "AI Agent" is not a node in the graph',
		},
		{
			name: 'a node that is not an action-target node',
			actionTargets: ['respond'],
			reason: 'Action target "Respond" of "AI Agent" is not an action-target node',
		},
		{
			name: 'the node itself',
			actionTargets: ['agent'],
			reason: 'Action target "AI Agent" of "AI Agent" is the node itself',
		},
		{
			name: 'a target listed twice',
			actionTargets: ['search', 'search'],
			reason: 'Action target "Search tool" of "AI Agent" appears more than once',
		},
	])('rejects $name as an action target', ({ actionTargets, reason }) => {
		const graph = withAgentTargets(actionTargets);

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(reason);
	});

	it.each([
		{ name: 'into', edge: { from: 'agent', to: 'calc', outputIndex: 0, inputIndex: 0 } },
		// Without the action-target rule, the reachability rule would reject this edge.
		{ name: 'out of', edge: { from: 'calc', to: 'respond', outputIndex: 0, inputIndex: 0 } },
	])('rejects an edge $name an action-target node', ({ edge }) => {
		const graph = agentGraph({ edges: [...agentGraph().edges, edge] });

		expect(() => validateExecutableGraph(graph)).toThrow(
			'links action-target node "Calculator tool"; an action-target node has no edges',
		);
	});
});

describe('workflowGraphSchema with action targets', () => {
	it('parses action-target nodes and action targets', () => {
		const graph = agentGraph();

		expect(workflowGraphSchema.parse(graph)).toEqual(graph);
	});

	it('rejects an empty action target id', () => {
		const result = workflowGraphSchema.safeParse({
			nodes: [{ id: 'a', name: 'A', type: 'v1-node', actionTargets: [''] }],
			edges: [],
		});

		expect(result.success).toBe(false);
	});
});

describe('isActionTargetOf', () => {
	it('accepts a target that the declaring node lists', () => {
		expect(isActionTargetOf(agentGraph(), 'agent', 'search')).toBe(true);
	});

	it.each([
		{
			name: 'a target that the declaring node does not list',
			declaring: 'agent',
			target: 'respond',
		},
		{ name: 'a declaring node without action targets', declaring: 'respond', target: 'search' },
		{ name: 'a declaring node that is not in the graph', declaring: 'ghost', target: 'search' },
	])('rejects $name', ({ declaring, target }) => {
		expect(isActionTargetOf(agentGraph(), declaring, target)).toBe(false);
	});
});
