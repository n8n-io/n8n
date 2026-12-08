import { describe, expect, it } from 'vitest';

import { workflowGraphSchema } from '../../server/start-execution.schema';
import { findActionTargetPath } from '../attachments';
import { GraphValidationError } from '../graph-validation.error';
import { validateExecutableGraph } from '../validate-executable-graph';
import type { GraphAttachment, GraphNode, WorkflowGraph } from '../workflow-graph';

/**
 * The example from the design doc, with the search tool attached both to the
 * approval node and directly to the agent:
 *
 *   Trigger -> AI Agent -> Respond
 *   Chat model  -ai_languageModel-> AI Agent
 *   Approval    -ai_tool->          AI Agent
 *   Search tool -ai_tool->          Approval
 *   Search tool -ai_tool->          AI Agent
 *   Calculator  -ai_tool->          AI Agent
 */
function agentGraph(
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
			{ from: 'search', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
			{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		],
	};
}

const tool = (id: string, name = id): GraphNode => ({ id, name, type: 'attached' });

function withAttachments(attachments: GraphAttachment[], extraNodes: GraphNode[] = []) {
	const base = agentGraph();
	return agentGraph({ nodes: [...base.nodes, ...extraNodes], attachments });
}

describe('validateExecutableGraph with attachments', () => {
	it('accepts the agent graph', () => {
		expect(() => validateExecutableGraph(agentGraph())).not.toThrow();
	});

	it('accepts a graph without attachments', () => {
		const graph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'Trigger', type: 'trigger' },
				{ id: 'a', name: 'A', type: 'v1-node' },
			],
			edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 }],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
		expect(() => validateExecutableGraph({ ...graph, attachments: [] })).not.toThrow();
	});

	it.each([
		{
			name: 'a missing sub-node',
			attachment: { from: 'ghost', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
			reason: /Attachment "ghost" -> "AI Agent" references ghost, which is not a node/,
		},
		{
			name: 'a missing node to attach to',
			attachment: { from: 'calc', to: 'ghost', kind: 'ai_tool', inputIndex: 0 },
			reason: /Attachment "Calculator tool" -> "ghost" references ghost, which is not a node/,
		},
	])('rejects an attachment with $name', ({ attachment, reason }) => {
		const graph = withAttachments([...agentGraph().attachments!, attachment]);

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(reason);
	});

	it('rejects an attachment that starts at a node that is not attached', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'respond', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		]);

		expect(() => validateExecutableGraph(graph)).toThrow(
			'starts at "Respond", which is not an attached node',
		);
	});

	it('rejects an attachment with an empty kind', () => {
		const graph = withAttachments([{ from: 'calc', to: 'agent', kind: '', inputIndex: 0 }]);

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow('has no kind');
	});

	it.each([
		{ inputIndex: -1, reason: 'non-negative integers' },
		{ inputIndex: 1.5, reason: 'non-negative integers' },
		{ inputIndex: 101, reason: 'above 100 are not supported yet' },
	])('rejects an attachment with input index $inputIndex', ({ inputIndex, reason }) => {
		const graph = agentGraph({
			attachments: [
				...agentGraph().attachments!.filter((a) => a.from !== 'calc'),
				{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex },
			],
		});

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(reason);
	});

	it('accepts an attachment with the highest supported input index', () => {
		const graph = agentGraph({
			attachments: [
				...agentGraph().attachments!.filter((a) => a.from !== 'calc'),
				{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 100 },
			],
		});

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('rejects a duplicate attachment', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		]);

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(
			'Attachment "Calculator tool" -> "AI Agent" of kind ai_tool into input index 0 appears more than once',
		);
	});

	it('accepts one sub-node attached to one node through two kinds', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'calc', to: 'agent', kind: 'ai_other', inputIndex: 0 },
		]);

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it.each([
		{ name: 'into', edge: { from: 'agent', to: 'calc', outputIndex: 0, inputIndex: 0 } },
		{ name: 'out of', edge: { from: 'calc', to: 'respond', outputIndex: 0, inputIndex: 1 } },
	])('rejects an edge $name an attached node', ({ edge }) => {
		const base = agentGraph();
		const graph: WorkflowGraph = { ...base, edges: [...base.edges, edge] };

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(
			'links attached node "Calculator tool"; an attached node links to other nodes only through attachments',
		);
	});

	it('rejects a cycle of attachments', () => {
		const graph = withAttachments(
			[
				...agentGraph().attachments!,
				{ from: 'x', to: 'y', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'y', to: 'x', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'y', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
			],
			[tool('x', 'X'), tool('y', 'Y')],
		);

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(
			'Attached nodes "X", "Y" form a cycle of attachments',
		);
	});

	it('names only the nodes of the cycle, not the nodes that lead into it', () => {
		// W leads into the cycle X -> Y -> X, and X also has a branch through A that ends.
		const graph = withAttachments(
			[
				...agentGraph().attachments!,
				{ from: 'w', to: 'x', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'x', to: 'a', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'a', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'x', to: 'y', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'y', to: 'x', kind: 'ai_tool', inputIndex: 0 },
			],
			[tool('w', 'W'), tool('x', 'X'), tool('a', 'A'), tool('y', 'Y')],
		);

		expect(() => validateExecutableGraph(graph)).toThrow(
			'Attached nodes "X", "Y" form a cycle of attachments',
		);
	});

	it('rejects an attached node that attaches to itself', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'calc', to: 'calc', kind: 'ai_tool', inputIndex: 0 },
		]);

		expect(() => validateExecutableGraph(graph)).toThrow('form a cycle of attachments');
	});

	it('rejects an attached node with no attachment', () => {
		const graph = withAttachments(agentGraph().attachments!, [tool('loose', 'Loose tool')]);

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(
			'Attached node "Loose tool" does not lead to a node that the trigger reaches',
		);
	});

	it('rejects an attached node that leads only to a node the trigger does not reach', () => {
		const base = agentGraph();
		const graph: WorkflowGraph = {
			nodes: [...base.nodes, { id: 'parked', name: 'Parked', type: 'v1-node' }, tool('p', 'P')],
			edges: base.edges,
			attachments: [
				...base.attachments!,
				{ from: 'p', to: 'parked', kind: 'ai_tool', inputIndex: 0 },
			],
		};

		expect(() => validateExecutableGraph(graph)).toThrow(
			'Attached node "P" does not lead to a node that the trigger reaches',
		);
	});

	it('accepts an attached node that leads to a reachable node through another attached node', () => {
		// The search tool reaches the agent through the approval node alone.
		const graph = agentGraph({
			attachments: agentGraph().attachments!.filter(
				(a) => !(a.from === 'search' && a.to === 'agent'),
			),
		});

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts an attached node that attaches to the trigger', () => {
		const graph = withAttachments(
			[
				...agentGraph().attachments!,
				{ from: 't', to: 'trigger', kind: 'ai_languageModel', inputIndex: 0 },
			],
			[tool('t', 'T')],
		);

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('checks each attached node once, even when many paths lead through it', () => {
		// 40 layers of two attached nodes, each attached to both nodes of the next
		// layer: 2^40 paths. The check ends only if it does not retrace them.
		const layers = 40;
		const nodes: GraphNode[] = [];
		const attachments: GraphAttachment[] = [];
		for (let layer = 0; layer < layers; layer++) {
			nodes.push(tool(`a${layer}`), tool(`b${layer}`));
			const targets = layer === layers - 1 ? ['agent'] : [`a${layer + 1}`, `b${layer + 1}`];
			for (const from of [`a${layer}`, `b${layer}`]) {
				for (const to of targets) attachments.push({ from, to, kind: 'ai_tool', inputIndex: 0 });
			}
		}
		const graph = withAttachments([...agentGraph().attachments!, ...attachments], nodes);

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});
});

describe('workflowGraphSchema with attachments', () => {
	it('parses attached nodes, action target kinds and attachments', () => {
		const graph = agentGraph();

		expect(workflowGraphSchema.parse(graph)).toEqual(graph);
	});

	it('parses a graph without attachments', () => {
		const parsed = workflowGraphSchema.parse({
			nodes: [{ id: 'trigger', name: 'Trigger', type: 'trigger' }],
			edges: [],
		});

		expect(parsed.attachments).toBeUndefined();
	});

	it.each([
		{ name: 'no input index', attachment: { from: 'calc', to: 'agent', kind: 'ai_tool' } },
		{ name: 'an empty kind', attachment: { from: 'calc', to: 'agent', kind: '', inputIndex: 0 } },
		{
			name: 'a negative input index',
			attachment: { from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: -1 },
		},
	])('rejects an attachment with $name', ({ attachment }) => {
		const result = workflowGraphSchema.safeParse({ ...agentGraph(), attachments: [attachment] });

		expect(result.success).toBe(false);
	});

	it('rejects an empty action target kind', () => {
		const result = workflowGraphSchema.safeParse({
			nodes: [{ id: 'a', name: 'A', type: 'v1-node', actionTargetKinds: [''] }],
			edges: [],
		});

		expect(result.success).toBe(false);
	});
});

describe('findActionTargetPath', () => {
	it('finds a tool attached directly to the declaring node', () => {
		expect(findActionTargetPath(agentGraph(), 'agent', 'calc')).toEqual({
			kind: 'ai_tool',
			attachedToNodeId: 'agent',
		});
	});

	it('finds a tool through an approval node', () => {
		const graph = agentGraph({
			attachments: agentGraph().attachments!.filter(
				(a) => !(a.from === 'search' && a.to === 'agent'),
			),
		});

		expect(findActionTargetPath(graph, 'agent', 'search')).toEqual({
			kind: 'ai_tool',
			attachedToNodeId: 'approval',
		});
	});

	it('lets the approval node target its own tool', () => {
		expect(findActionTargetPath(agentGraph(), 'approval', 'search')).toEqual({
			kind: 'ai_tool',
			attachedToNodeId: 'approval',
		});
	});

	describe('with two paths to one tool', () => {
		it('takes the direct attachment without a named hop', () => {
			expect(findActionTargetPath(agentGraph(), 'agent', 'search')).toEqual({
				kind: 'ai_tool',
				attachedToNodeId: 'agent',
			});
		});

		it('takes the direct attachment even when the list names the other path first', () => {
			// The search tool attaches to the approval node before it attaches to the agent.
			const attachments = agentGraph().attachments!;
			expect(attachments.findIndex((a) => a.from === 'search' && a.to === 'approval')).toBeLessThan(
				attachments.findIndex((a) => a.from === 'search' && a.to === 'agent'),
			);

			expect(findActionTargetPath(agentGraph(), 'agent', 'search')?.attachedToNodeId).toBe('agent');
		});

		it('takes the path through the approval node when the hop names it', () => {
			expect(findActionTargetPath(agentGraph(), 'agent', 'search', 'approval')).toEqual({
				kind: 'ai_tool',
				attachedToNodeId: 'approval',
			});
		});

		it('takes the direct path when the hop names the declaring node', () => {
			expect(findActionTargetPath(agentGraph(), 'agent', 'search', 'agent')).toEqual({
				kind: 'ai_tool',
				attachedToNodeId: 'agent',
			});
		});

		it('returns null when the named hop is on no path', () => {
			expect(findActionTargetPath(agentGraph(), 'agent', 'search', 'calc')).toBeNull();
			expect(findActionTargetPath(agentGraph(), 'agent', 'search', 'ghost')).toBeNull();
		});
	});

	it('takes the first valid path in the order of the attachments without a direct one', () => {
		const graph = withAttachments(
			[
				{ from: 'gate-1', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'gate-2', to: 'agent', kind: 'ai_tool', inputIndex: 1 },
				{ from: 'search', to: 'gate-2', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'search', to: 'gate-1', kind: 'ai_tool', inputIndex: 0 },
			],
			[
				{ id: 'gate-1', name: 'Gate 1', type: 'attached', actionTargetKinds: ['ai_tool'] },
				{ id: 'gate-2', name: 'Gate 2', type: 'attached', actionTargetKinds: ['ai_tool'] },
			],
		);

		expect(findActionTargetPath(graph, 'agent', 'search')?.attachedToNodeId).toBe('gate-2');
	});

	it('skips a first hop that does not lead to the declaring node', () => {
		const graph = withAttachments(
			[
				{ from: 'search', to: 'other-gate', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'other-gate', to: 'respond', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'search', to: 'approval', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'approval', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
			],
			[{ id: 'other-gate', name: 'Other', type: 'attached', actionTargetKinds: ['ai_tool'] }],
		);

		expect(findActionTargetPath(graph, 'agent', 'search')?.attachedToNodeId).toBe('approval');
	});

	it('rejects a target attached through a kind the declaring node does not allow', () => {
		expect(findActionTargetPath(agentGraph(), 'agent', 'model')).toBeNull();
	});

	it('rejects a path with a hop of a kind that its node does not allow', () => {
		const nodes = agentGraph().nodes.map((node) =>
			node.id === 'approval' ? { ...node, actionTargetKinds: undefined } : node,
		);
		const graph = agentGraph({
			nodes,
			attachments: agentGraph().attachments!.filter(
				(a) => !(a.from === 'search' && a.to === 'agent'),
			),
		});

		expect(findActionTargetPath(graph, 'agent', 'search')).toBeNull();
	});

	it('rejects a declaring node that allows no kinds', () => {
		const nodes = agentGraph().nodes.map((node) =>
			node.id === 'agent' ? { ...node, actionTargetKinds: undefined } : node,
		);

		expect(findActionTargetPath(agentGraph({ nodes }), 'agent', 'calc')).toBeNull();
	});

	it.each([
		{ name: 'a node that is not attached', target: 'respond' },
		{ name: 'the declaring node itself', target: 'agent' },
		{ name: 'a node that is not in the graph', target: 'ghost' },
	])('rejects $name as a target', ({ target }) => {
		expect(findActionTargetPath(agentGraph(), 'agent', target)).toBeNull();
	});

	it('rejects the declaring node as its own target, even when it attaches to itself', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'approval', to: 'approval', kind: 'ai_tool', inputIndex: 1 },
		]);

		expect(findActionTargetPath(graph, 'approval', 'approval')).toBeNull();
	});

	it('rejects a node that is not attached as a target, even when it has an attachment', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'respond', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		]);

		expect(findActionTargetPath(graph, 'agent', 'respond')).toBeNull();
	});

	it('ends on a graph whose attachments loop without reaching the declaring node', () => {
		// Gate 2 and Gate 3 form a loop one hop past Gate 1, where the search starts.
		const graph = withAttachments(
			[
				{ from: 'search', to: 'gate-1', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'gate-1', to: 'gate-2', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'gate-2', to: 'gate-3', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'gate-3', to: 'gate-2', kind: 'ai_tool', inputIndex: 0 },
			],
			[
				{ id: 'gate-1', name: 'Gate 1', type: 'attached', actionTargetKinds: ['ai_tool'] },
				{ id: 'gate-2', name: 'Gate 2', type: 'attached', actionTargetKinds: ['ai_tool'] },
				{ id: 'gate-3', name: 'Gate 3', type: 'attached', actionTargetKinds: ['ai_tool'] },
			],
		);

		expect(findActionTargetPath(graph, 'agent', 'search')).toBeNull();
	});

	it('skips a hop into a node that is not in the graph', () => {
		const graph = withAttachments([
			{ from: 'search', to: 'ghost', kind: 'ai_tool', inputIndex: 0 },
			{ from: 'search', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		]);

		expect(findActionTargetPath(graph, 'agent', 'search')).toEqual({
			kind: 'ai_tool',
			attachedToNodeId: 'agent',
		});
	});

	it('rejects a tool that attaches to another node', () => {
		// The calculator attaches to the agent, so the approval node cannot target it.
		expect(findActionTargetPath(agentGraph(), 'approval', 'calc')).toBeNull();
	});

	it('finds nothing in a graph without attachments', () => {
		const { attachments: _, ...graph } = agentGraph();

		expect(findActionTargetPath(graph, 'agent', 'calc')).toBeNull();
	});
});
