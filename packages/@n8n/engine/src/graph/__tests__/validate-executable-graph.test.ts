import { describe, expect, it } from 'vitest';

import { workflowGraphSchema } from '../../server/start-execution.schema';
import { GraphValidationError } from '../graph-validation.error';
import {
	MAX_RETRY_ATTEMPTS,
	MAX_RETRY_DELAY_MS,
	validateExecutableGraph,
} from '../validate-executable-graph';
import type { GraphNode, RetryPolicy, WorkflowGraph } from '../workflow-graph';

const validGraph: WorkflowGraph = {
	nodes: [
		{ id: 'trigger', name: 'T', type: 'trigger' },
		{ id: 'a', name: 'A', type: 'v1-node' },
	],
	edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 }],
};

describe('validateExecutableGraph', () => {
	it('accepts a graph with a trigger and forward edges', () => {
		expect(() => validateExecutableGraph(validGraph)).not.toThrow();
	});

	it('rejects a graph without a trigger node', () => {
		const graph: WorkflowGraph = {
			nodes: [{ id: 'a', name: 'A', type: 'v1-node' }],
			edges: [],
		};

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow('no trigger node');
	});

	it('rejects a graph with more than one trigger node', () => {
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'trigger-2', name: 'T2', type: 'trigger' }],
			edges: validGraph.edges,
		};

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow('one trigger node');
	});

	it('rejects an edge feeding a reachable node from one the trigger cannot reach', () => {
		// nothing ever reaches r, so it never settles and a would wait forever
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'r', name: 'R', type: 'v1-node' }],
			edges: [...validGraph.edges, { from: 'r', to: 'a', outputIndex: 0, inputIndex: 1 }],
		};

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow('"A" would wait on "R" forever');
	});

	it('accepts a disconnected island that feeds nothing reachable', () => {
		// parked nodes are v1-legal and never considered
		const graph: WorkflowGraph = {
			nodes: [
				...validGraph.nodes,
				{ id: 'r', name: 'R', type: 'v1-node' },
				{ id: 's', name: 'S', type: 'v1-node' },
			],
			edges: [...validGraph.edges, { from: 'r', to: 's', outputIndex: 0, inputIndex: 0 }],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts a node without edges, such as a tool that only an action runs', () => {
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'tool', name: 'Tool', type: 'v1-node' }],
			edges: validGraph.edges,
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts a fan-out: several edges leaving one output slot', () => {
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'b', name: 'B', type: 'v1-node' }],
			edges: [...validGraph.edges, { from: 'trigger', to: 'b', outputIndex: 0, inputIndex: 0 }],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it.each([
		{ slot: 'input', edge: { from: 'trigger', to: 'a', outputIndex: 0, inputIndex: -1 } },
		{ slot: 'input', edge: { from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 1.5 } },
		{ slot: 'input', edge: { from: 'trigger', to: 'a', outputIndex: 0, inputIndex: NaN } },
		{ slot: 'output', edge: { from: 'trigger', to: 'a', outputIndex: NaN, inputIndex: 0 } },
	])('rejects an edge whose $slot slot index is $edge', ({ edge }) => {
		const graph: WorkflowGraph = { nodes: validGraph.nodes, edges: [edge] };

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow('non-negative integer');
		expect(() => validateExecutableGraph(graph)).toThrow('Edge "T" -> "A"');
	});

	it('rejects an edge whose input slot index is above 100', () => {
		const graph: WorkflowGraph = {
			nodes: validGraph.nodes,
			edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 101 }],
		};

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow('above 100');
		expect(() => validateExecutableGraph(graph)).toThrow('Edge "T" -> "A"');
	});

	it('accepts a fan-out across output slots (If/Switch shape)', () => {
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'b', name: 'B', type: 'v1-node' }],
			edges: [...validGraph.edges, { from: 'a', to: 'b', outputIndex: 1, inputIndex: 0 }],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts a fan-in: edges into distinct input slots of one node', () => {
		const graph: WorkflowGraph = {
			nodes: [
				...validGraph.nodes,
				{ id: 'b', name: 'B', type: 'v1-node' },
				{ id: 'm', name: 'M', type: 'v1-node' },
			],
			edges: [
				...validGraph.edges,
				{ from: 'trigger', to: 'b', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'm', outputIndex: 0, inputIndex: 0 },
				{ from: 'b', to: 'm', outputIndex: 0, inputIndex: 1 },
			],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('rejects two edges with the same ends and slots', () => {
		const graph: WorkflowGraph = {
			nodes: validGraph.nodes,
			edges: [...validGraph.edges, ...validGraph.edges],
		};

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(
			'Edge "T" -> "A" from output slot 0 into input slot 0 appears more than once',
		);
	});

	it('accepts two outputs of one node into the same input slot', () => {
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'b', name: 'B', type: 'v1-node' }],
			edges: [
				...validGraph.edges,
				{ from: 'a', to: 'b', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'b', outputIndex: 1, inputIndex: 0 },
			],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts one output into two input slots of one node', () => {
		const graph: WorkflowGraph = {
			...validGraph,
			edges: [...validGraph.edges, { from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 1 }],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts two edges into the same input slot of one node', () => {
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'b', name: 'B', type: 'v1-node' }],
			edges: [
				...validGraph.edges,
				{ from: 'trigger', to: 'b', outputIndex: 0, inputIndex: 0 },
				{ from: 'a', to: 'b', outputIndex: 0, inputIndex: 0 },
			],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('accepts a well-formed loop', () => {
		// trigger -> B, B loop slot -> x, x returns to B, B done slot -> d
		const graph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'T', type: 'trigger' },
				{ id: 'B', name: 'B', type: 'batch', config: { batchSize: 1 } },
				{ id: 'x', name: 'X', type: 'v1-node' },
				{ id: 'd', name: 'D', type: 'v1-node' },
			],
			edges: [
				{ from: 'trigger', to: 'B', outputIndex: 0, inputIndex: 0 },
				{ from: 'B', to: 'x', outputIndex: 1, inputIndex: 0 },
				{ from: 'x', to: 'B', outputIndex: 0, inputIndex: 0, isBackEdge: true },
				{ from: 'B', to: 'd', outputIndex: 0, inputIndex: 0 },
			],
		};

		expect(() => validateExecutableGraph(graph)).not.toThrow();
	});

	it('applies the loop rules, so a back-edge to a plain node is rejected', () => {
		const graph: WorkflowGraph = {
			nodes: [...validGraph.nodes, { id: 'b', name: 'B', type: 'v1-node' }],
			edges: [
				...validGraph.edges,
				{ from: 'a', to: 'b', outputIndex: 0, inputIndex: 0 },
				{ from: 'b', to: 'a', outputIndex: 0, inputIndex: 0, isBackEdge: true },
			],
		};

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow(/not a batch node/);
	});
});

describe('validateExecutableGraph retry policy', () => {
	const withPolicy = (
		retryPolicy: RetryPolicy,
		type: GraphNode['type'] = 'v1-node',
	): WorkflowGraph => ({
		...validGraph,
		nodes: [
			{ id: 'trigger', name: 'T', type: 'trigger' },
			{ id: 'a', name: 'A', type, retryPolicy },
		],
	});
	const policy = (attempts: number, initialDelayMs?: number): RetryPolicy => ({
		retryOn: 'any-error',
		stopAfter: { attempts },
		...(initialDelayMs === undefined ? {} : { initialDelayMs }),
	});

	it('accepts the bounds of a policy', () => {
		expect(() => validateExecutableGraph(withPolicy(policy(1, 0)))).not.toThrow();
		expect(() =>
			validateExecutableGraph(withPolicy(policy(MAX_RETRY_ATTEMPTS, MAX_RETRY_DELAY_MS))),
		).not.toThrow();
		expect(() => validateExecutableGraph(withPolicy(policy(3)))).not.toThrow();
	});

	it('rejects a policy on a step that the engine runs itself', () => {
		const graph = withPolicy(policy(3), 'wait');

		expect(() => validateExecutableGraph(graph)).toThrow(GraphValidationError);
		expect(() => validateExecutableGraph(graph)).toThrow('only a v1-node step can retry');
	});

	it.each([0, 1.5, Number.NaN, MAX_RETRY_ATTEMPTS + 1])('rejects %s attempts', (attempts) => {
		expect(() => validateExecutableGraph(withPolicy(policy(attempts)))).toThrow(
			'the number of attempts is a whole number from 1 to',
		);
	});

	it.each([-1, Number.POSITIVE_INFINITY, MAX_RETRY_DELAY_MS + 1])(
		'rejects initialDelayMs %s',
		(initialDelayMs) => {
			expect(() => validateExecutableGraph(withPolicy(policy(3, initialDelayMs)))).toThrow(
				'the delay is a number of milliseconds',
			);
		},
	);
});

describe('workflowGraphSchema retry policy', () => {
	it('parses the retry policy of a node', () => {
		const graph: WorkflowGraph = {
			nodes: [
				{ id: 'trigger', name: 'T', type: 'trigger' },
				{
					id: 'a',
					name: 'A',
					type: 'v1-node',
					retryPolicy: { retryOn: 'any-error', stopAfter: { attempts: 3 }, initialDelayMs: 1_000 },
				},
			],
			edges: [{ from: 'trigger', to: 'a', outputIndex: 0, inputIndex: 0 }],
		};

		expect(workflowGraphSchema.parse(graph)).toEqual(graph);
	});

	it('rejects an error class that it does not know', () => {
		expect(() =>
			workflowGraphSchema.parse({
				nodes: [
					{
						id: 'a',
						name: 'A',
						type: 'v1-node',
						retryPolicy: { retryOn: 'timeouts', stopAfter: { attempts: 3 } },
					},
				],
				edges: [],
			}),
		).toThrow();
	});
});
