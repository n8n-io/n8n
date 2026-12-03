import { describe, expect, it } from 'vitest';

import { workflowGraphSchema } from '../../server/start-execution.schema';
import { GraphValidationError } from '../graph-validation.error';
import { validateExecutableGraph } from '../validate-executable-graph';
import type { GraphAttachment, GraphNode, WorkflowGraph } from '../workflow-graph';
import { agentGraph, tool, withAttachments } from './agent-graph';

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
			name: 'a missing attached node',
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

	it('accepts one attached node that attaches to one node through two kinds', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'calc', to: 'agent', kind: 'ai_other', inputIndex: 0 },
		]);

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it.each([
		{
			name: 'the same accepted kind into two input indices',
			second: { from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 1 },
			nodes: undefined,
		},
		{
			name: 'two accepted kinds',
			second: { from: 'calc', to: 'agent', kind: 'ai_other', inputIndex: 0 },
			nodes: agentGraph().nodes.map((node) =>
				node.id === 'agent' ? { ...node, actionTargetKinds: ['ai_tool', 'ai_other'] } : node,
			),
		},
	])('rejects two attachments between the same two nodes through $name', ({ second, nodes }) => {
		const graph = agentGraph({ nodes, attachments: [...agentGraph().attachments!, second] });

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(
			'Attached node "Calculator tool" attaches to "AI Agent" more than once through a kind that "AI Agent" accepts as an action target',
		);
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
		expect(() => validateExecutableGraph(agentGraph())).not.toThrow();
	});

	it('accepts an attached node that several nodes share', () => {
		const graph = withAttachments(
			[
				...agentGraph().attachments!,
				{ from: 'model', to: 'second-agent', kind: 'ai_languageModel', inputIndex: 0 },
			],
			[{ id: 'second-agent', name: 'Second agent', type: 'v1-node' }],
		);
		graph.edges.push({ from: 'agent', to: 'second-agent', outputIndex: 0, inputIndex: 0 });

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
