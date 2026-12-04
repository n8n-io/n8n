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
function agentGraph(
	overrides: { agentTargetIds?: string[]; actionTargets?: GraphNode[]; edges?: GraphEdge[] } = {},
): WorkflowGraph {
	return {
		nodes: [
			{ id: 'trigger', name: 'Trigger', type: 'trigger' },
			{
				id: 'agent',
				name: 'AI Agent',
				type: 'v1-node',
				actionTargetIds: overrides.agentTargetIds ?? ['approval', 'search', 'calc'],
			},
			{ id: 'respond', name: 'Respond', type: 'v1-node' },
		],
		edges: overrides.edges ?? [
			{ from: 'trigger', to: 'agent', outputIndex: 0, inputIndex: 0 },
			{ from: 'agent', to: 'respond', outputIndex: 0, inputIndex: 0 },
		],
		actionTargets: overrides.actionTargets ?? [
			{ id: 'approval', name: 'Approval', type: 'v1-node' },
			{ id: 'search', name: 'Search tool', type: 'v1-node' },
			{ id: 'calc', name: 'Calculator tool', type: 'v1-node' },
		],
	};
}

const target = (id: string, name = id, extra: Partial<GraphNode> = {}): GraphNode => ({
	id,
	name,
	type: 'v1-node',
	...extra,
});

describe('validateExecutableGraph with action targets', () => {
	it('accepts the agent graph', () => {
		expect(() => validateExecutableGraph(agentGraph())).not.toThrow();
	});

	it('accepts a graph without action targets', () => {
		const graph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Trigger', type: 'trigger' },
				{ id: 'a', name: 'A', type: 'v1-node', actionTargetIds: [] },
			],
			edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 }],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
		expect(() => validateExecutableGraph({ ...graph, actionTargets: [] })).not.toThrow();
	});

	it('accepts an action target that targets other action targets', () => {
		const graph = agentGraph({
			agentTargetIds: ['subagent'],
			actionTargets: [
				target('subagent', 'Sub-agent tool', { actionTargetIds: ['search'] }),
				target('search', 'Search tool'),
			],
		});

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts an action target that no node targets', () => {
		expect(() => validateExecutableGraph(agentGraph({ agentTargetIds: ['search'] }))).not.toThrow();
	});

	it.each([
		{
			name: 'the id of a node',
			actionTargets: [target('respond', 'Respond tool')],
			reason: 'Action target "Respond tool" has the id respond, which another node also has',
		},
		{
			name: 'the id of another action target',
			actionTargets: [target('search', 'Search tool'), target('search', 'Second search tool')],
			reason: 'Action target "Second search tool" has the id search, which another node also has',
		},
	])('rejects an action target with $name', ({ actionTargets, reason }) => {
		const graph = agentGraph({ agentTargetIds: [], actionTargets });

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(reason);
	});

	it.each(['trigger', 'batch'] as const)('rejects a %s node as an action target', (type) => {
		const graph = agentGraph({
			agentTargetIds: ['other'],
			actionTargets: [target('other', 'Other', { type })],
		});

		expect(() => validateExecutableGraph(graph)).toThrow(
			`Action target "Other" is a ${type} node, which only runs through edges`,
		);
	});

	it.each([
		{
			name: 'an id that is not an action target',
			agentTargetIds: ['ghost'],
			reason: 'Action target "ghost" of "AI Agent" is not an action target of the graph',
		},
		{
			name: 'a node of the graph',
			agentTargetIds: ['respond'],
			reason: 'Action target "Respond" of "AI Agent" is not an action target of the graph',
		},
		{
			name: 'a target listed twice',
			agentTargetIds: ['search', 'search'],
			reason: 'Action target "Search tool" of "AI Agent" appears more than once',
		},
	])('rejects $name in the action targets of a node', ({ agentTargetIds, reason }) => {
		const graph = agentGraph({ agentTargetIds });

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(reason);
	});

	it('rejects an action target that targets itself', () => {
		const graph = agentGraph({
			agentTargetIds: ['search'],
			actionTargets: [target('search', 'Search tool', { actionTargetIds: ['search'] })],
		});

		expect(() => validateExecutableGraph(graph)).toThrow(
			'Action target "Search tool" of "Search tool" is the node itself',
		);
	});

	it.each([
		{ name: 'into', edge: { from: 'agent', to: 'calc', outputIndex: 0, inputIndex: 0 } },
		{ name: 'out of', edge: { from: 'calc', to: 'respond', outputIndex: 0, inputIndex: 0 } },
	])('rejects an edge $name an action target', ({ edge }) => {
		const graph = agentGraph({ edges: [...agentGraph().edges, edge] });

		expect(() => validateExecutableGraph(graph)).toThrow(
			'links action target "Calculator tool"; an action target has no edges',
		);
	});
});

describe('workflowGraphSchema with action targets', () => {
	it('parses action targets and the action target ids of a node', () => {
		const graph = agentGraph();

		expect(workflowGraphSchema.parse(graph)).toEqual(graph);
	});

	it('parses a graph without action targets', () => {
		const parsed = workflowGraphSchema.parse({
			nodes: [{ id: 'trigger', name: 'Trigger', type: 'trigger' }],
			edges: [],
		});

		expect(parsed.actionTargets).toBeUndefined();
	});

	it('rejects an empty action target id', () => {
		const result = workflowGraphSchema.safeParse({
			nodes: [{ id: 'a', name: 'A', type: 'v1-node', actionTargetIds: [''] }],
			edges: [],
		});

		expect(result.success).toBe(false);
	});
});

describe('isActionTargetOf', () => {
	it('accepts a target that the declaring node lists', () => {
		expect(isActionTargetOf(agentGraph(), 'agent', 'search')).toBe(true);
	});

	it('accepts a target that a declaring action target lists', () => {
		const graph = agentGraph({
			actionTargets: [target('subagent', 'Sub-agent tool', { actionTargetIds: ['search'] })],
		});

		expect(isActionTargetOf(graph, 'subagent', 'search')).toBe(true);
	});

	it.each([
		{
			name: 'a target that the declaring node does not list',
			declaring: 'agent',
			target: 'respond',
		},
		{ name: 'a declaring node without action targets', declaring: 'respond', target: 'search' },
		{ name: 'a declaring node that is not in the graph', declaring: 'ghost', target: 'search' },
	])('rejects $name', ({ declaring, target: targetId }) => {
		expect(isActionTargetOf(agentGraph(), declaring, targetId)).toBe(false);
	});
});
