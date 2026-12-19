import type { StepExecutionContext, WorkflowGraph } from '@n8n/engine';
import { UnexpectedError } from '@n8n/errors';
import type { IConnections, NodeConnectionType } from 'n8n-workflow';
import { Workflow } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import type { SubNode, V1NodeStepConfig } from '../types';
import {
	toV1ExecuteMode,
	toV1Execution,
	toV1Node,
	toV1Sources,
	toV1Workflow,
	withSubNodes,
} from '../v1-adapters';
import { V1WorkflowConverter } from '../v1-workflow-converter';
import { items, testNodeTypes, v1Workflow } from './fixtures';

const converter = new V1WorkflowConverter();

// The shared fixture graph, in the notation of the converter tests
// (oN / iN mark output / input slots, (back) the loop-return edge):
//
// ┌───────┐    ┌─┐ o1    i1 ┌─┐    ┌────┐ o1    ┌────┐
// │Trigger├───►│A├─────────►│B├───►│Loop├──────►│Body│
// └───────┘    └─┘          └─┘    └─▲──┘       └──┬─┘
//                                    └───(back)────┘
const graph = converter.convert(
	v1Workflow(
		[
			{ id: 't', name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
			{ id: 'a', name: 'A', type: 'test.echoParam' },
			{ id: 'b', name: 'B', type: 'test.echoParam' },
			{ id: 'loop', name: 'Loop', type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 },
			{ id: 'body', name: 'Body', type: 'n8n-nodes-base.noOp' },
		],
		{
			Trigger: { main: [[{ node: 'A', type: 'main', index: 0 }]] },
			A: { main: [[], [{ node: 'B', type: 'main', index: 1 }]] },
			B: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
			Loop: { main: [[], [{ node: 'Body', type: 'main', index: 0 }]] },
			Body: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
		},
	),
);

describe('toV1Execution', () => {
	it('rebuilds v1 nodes, including the trigger', () => {
		const execution = toV1Execution(graph, {}, 'a', 0);

		expect(execution.nodes.map((node) => node.name).sort()).toEqual([
			'A',
			'B',
			'Body',
			'Loop',
			'Trigger',
		]);
		expect(execution.nodes.find((node) => node.name === 'Trigger')).toMatchObject({
			type: 'n8n-nodes-base.manualTrigger',
		});
		expect(execution.nodes.find((node) => node.name === 'A')).toMatchObject({
			type: 'test.echoParam',
			typeVersion: 1,
			continueOnFail: false,
		});
	});

	it('restores the credential references a node was converted with', () => {
		const credentials = { httpHeaderAuth: { id: 'cred-1', name: 'Header Auth account' } };
		const [graphNode] = converter.convert(
			v1Workflow([{ id: 'http', name: 'HTTP', type: 'test.echoParam', credentials }]),
		).nodes;

		expect(toV1Node(graphNode, graphNode.config as V1NodeStepConfig)).toMatchObject({
			credentials,
		});
	});

	it('rebuilds the trigger with its own v1 identity, so expressions can read it', () => {
		const production = converter.convert(
			v1Workflow([
				{
					id: 't',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					parameters: { path: 'abc' },
				},
			]),
		);

		const execution = toV1Execution(production, {}, 't', 0);

		expect(execution.nodes).toEqual([
			expect.objectContaining({
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				parameters: { path: 'abc' },
			}),
		]);
	});

	it('falls back to a manual trigger stub for a graph converted before the config existed', () => {
		const legacy: WorkflowGraph = {
			nodes: [{ id: 't', name: 'Webhook', type: 'trigger' }],
			edges: [],
		};

		const execution = toV1Execution(legacy, {}, 't', 0);

		expect(execution.nodes).toEqual([
			expect.objectContaining({
				name: 'Webhook',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				parameters: {},
			}),
		]);
	});

	it('rebuilds name-keyed connections preserving slots', () => {
		const execution = toV1Execution(graph, {}, 'a', 0);

		expect(execution.connections.A).toEqual({
			main: [[], [{ node: 'B', type: 'main', index: 1 }]],
		});
	});

	it('rebuilds run data with input provenance from the edges', () => {
		const execution = toV1Execution(graph, { a: { 0: items({ x: 1 }) } }, 'a', 0);

		expect(execution.runData).toEqual({
			A: [
				{
					startTime: 0,
					executionTime: 0,
					executionIndex: 0,
					source: [{ previousNode: 'Trigger', previousNodeOutput: 0 }],
					data: { main: [[{ json: { x: 1 } }]] },
				},
			],
		});
		expect(toV1Sources(graph, {}, 'b', 0)).toEqual([
			null,
			{ previousNode: 'A', previousNodeOutput: 1 },
		]);
	});

	it('names the pass of a predecessor inside the loop', () => {
		expect(toV1Sources(graph, {}, 'body', 2)).toEqual([
			{ previousNode: 'Loop', previousNodeOutput: 1, previousNodeRun: 2 },
		]);
	});

	it('names the last pass of a loop for the node after it', () => {
		// Trigger -> Loop, Loop o1 -> Body -> (back) Loop, Loop o0 -> After
		const withExit = converter.convert(
			v1Workflow(
				[
					{ id: 't', name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
					{ id: 'loop', name: 'Loop', type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 },
					{ id: 'body', name: 'Body', type: 'n8n-nodes-base.noOp' },
					{ id: 'after', name: 'After', type: 'n8n-nodes-base.noOp' },
				],
				{
					Trigger: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
					Loop: {
						main: [
							[{ node: 'After', type: 'main', index: 0 }],
							[{ node: 'Body', type: 'main', index: 0 }],
						],
					},
					Body: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
				},
			),
		);
		const outputsByNode = { loop: { 0: items({}), 1: items({}), 2: items({}) } };

		expect(toV1Sources(withExit, outputsByNode, 'after', 0)).toEqual([
			{ previousNode: 'Loop', previousNodeOutput: 0, previousNodeRun: 2 },
		]);
	});

	describe('a slot that several edges feed, around a loop', () => {
		it("reads the loop's done edge at the loop's last pass", () => {
			// Trigger ──► Loop ─o1─► Body ─(back)─► Loop, Loop o0 ──► Done, Trigger ──► Side ──► Done
			const afterLoop: WorkflowGraph = {
				nodes: [
					{ id: 't', name: 'Trigger', type: 'trigger' },
					{ id: 'loop', name: 'Loop', type: 'batch', config: { batchSize: 1 } },
					{ id: 'body', name: 'Body', type: 'v1-node' },
					{ id: 'side', name: 'Side', type: 'v1-node' },
					{ id: 'done', name: 'Done', type: 'v1-node' },
				],
				edges: [
					{ from: 't', to: 'loop', outputIndex: 0, inputIndex: 0 },
					{ from: 'loop', to: 'body', outputIndex: 1, inputIndex: 0 },
					{ from: 'body', to: 'loop', outputIndex: 0, inputIndex: 0, isBackEdge: true },
					{ from: 'loop', to: 'done', outputIndex: 0, inputIndex: 0 },
					{ from: 't', to: 'side', outputIndex: 0, inputIndex: 0 },
					{ from: 'side', to: 'done', outputIndex: 0, inputIndex: 0 },
				],
			};
			const outputsByNode = {
				loop: { 0: [null, [{ json: {} }]], 1: [[{ json: {} }], null] },
				side: { 0: items({}) },
			};

			expect(toV1Sources(afterLoop, outputsByNode, 'done', 0)).toEqual([
				{ previousNode: 'Loop', previousNodeOutput: 0, previousNodeRun: 1 },
			]);
		});

		it('reads each edge inside a loop body at the same pass', () => {
			// Trigger ──► Loop ─o1─► If ─o0─► A ─┐
			//                          └─o1─► B ─┴─► Join ─(back)─► Loop
			const bodyJoin: WorkflowGraph = {
				nodes: [
					{ id: 't', name: 'Trigger', type: 'trigger' },
					{ id: 'loop', name: 'Loop', type: 'batch', config: { batchSize: 1 } },
					{ id: 'i', name: 'If', type: 'v1-node' },
					{ id: 'a', name: 'A', type: 'v1-node' },
					{ id: 'b', name: 'B', type: 'v1-node' },
					{ id: 'j', name: 'Join', type: 'v1-node' },
				],
				edges: [
					{ from: 't', to: 'loop', outputIndex: 0, inputIndex: 0 },
					{ from: 'loop', to: 'i', outputIndex: 1, inputIndex: 0 },
					{ from: 'i', to: 'a', outputIndex: 0, inputIndex: 0 },
					{ from: 'i', to: 'b', outputIndex: 1, inputIndex: 0 },
					{ from: 'a', to: 'j', outputIndex: 0, inputIndex: 0 },
					{ from: 'b', to: 'j', outputIndex: 0, inputIndex: 0 },
					{ from: 'j', to: 'loop', outputIndex: 0, inputIndex: 0, isBackEdge: true },
				],
			};
			// A ran on pass 0 only; on pass 1 only B sent items.
			const outputsByNode = {
				i: { 0: [[{ json: {} }], null], 1: [null, [{ json: {} }]] },
				a: { 0: items({}) },
				b: { 1: items({}) },
			};

			expect(toV1Sources(bodyJoin, outputsByNode, 'j', 1)).toEqual([
				{ previousNode: 'B', previousNodeOutput: 0, previousNodeRun: 1 },
			]);
		});
	});

	it('rebuilds run data inside a loop with the pass each run read', () => {
		const execution = toV1Execution(
			graph,
			{
				loop: { 0: [null, [{ json: { p: 0 } }]], 1: [null, [{ json: { p: 1 } }]] },
				body: { 0: items({ p: 0 }), 1: items({ p: 1 }) },
			},
			'body',
			1,
		);

		expect(execution.runData.Body.map((run) => run.source)).toEqual([
			[{ previousNode: 'Loop', previousNodeOutput: 1 }],
			[{ previousNode: 'Loop', previousNodeOutput: 1, previousNodeRun: 1 }],
		]);
	});

	it('keeps back edges in connections but not in provenance', () => {
		const execution = toV1Execution(graph, {}, 'a', 0);

		expect(execution.connections.Body).toEqual({
			main: [[{ node: 'Loop', type: 'main', index: 0 }]],
		});
		expect(toV1Sources(graph, {}, 'loop', 0)).toEqual([
			{ previousNode: 'B', previousNodeOutput: 0 },
		]);
	});

	it('omits nodes whose config is unreadable', () => {
		const brokenGraph = {
			nodes: [
				{ id: 'ok', name: 'OK', type: 'v1-node' as const, config: graph.nodes[1].config },
				{ id: 'bad', name: 'Bad', type: 'v1-node' as const, config: 'nonsense' },
			],
			edges: [],
		};

		const execution = toV1Execution(brokenGraph, {}, 'ok', 0);
		expect(execution.nodes.map((node) => node.name)).toEqual(['OK']);
	});

	describe('run data across loop iterations', () => {
		// Body and Loop are members; Trigger, A and B are not
		const outputs = {
			a: { 0: items({ from: 'a' }) },
			body: { 0: items({ pass: 0 }), 1: items({ pass: 1 }), 2: items({ pass: 2 }) },
		};

		it('shows a member runs through the active pass, so the last one is that pass', () => {
			const execution = toV1Execution(graph, outputs, 'body', 1);

			expect(execution.runData.Body).toHaveLength(2);
			expect(execution.runData.Body[1].data!.main[0]).toEqual([{ json: { pass: 1 } }]);
		});

		it('pads a member skipped on the active pass, rather than showing its last one', () => {
			// Body ran on passes 0 and 1 and was skipped on 2, so pass 2 must read as
			// empty and not as pass 1
			const skipped = { body: { 0: items({ pass: 0 }), 1: items({ pass: 1 }) } };
			const execution = toV1Execution(graph, skipped, 'body', 2);

			// one slot holding no items. Zero slots would read to v1 as no data at
			// all, and an expression naming Body would throw instead of see nothing
			expect(execution.runData.Body).toHaveLength(3);
			expect(execution.runData.Body[2].data!.main).toEqual([[]]);
		});

		it('shows a node in no loop iteration 0 alone, seen from inside the loop', () => {
			const execution = toV1Execution(graph, outputs, 'body', 2);

			expect(execution.runData.A).toHaveLength(1);
		});

		it('shows every pass to a node outside all loops, so it reads the final one', () => {
			// from A, an expression naming Body should read the final pass, as v1 does
			const execution = toV1Execution(graph, outputs, 'a', 0);

			expect(execution.runData.Body).toHaveLength(3);
			expect(execution.runData.Body[2].data!.main[0]).toEqual([{ json: { pass: 2 } }]);
		});

		it('never invents runs for a node that has not executed', () => {
			const execution = toV1Execution(graph, outputs, 'body', 2);

			expect(execution.runData.B).toBeUndefined();
		});
	});
});

describe('toV1ExecuteMode', () => {
	const context = (overrides: Partial<StepExecutionContext>): StepExecutionContext => ({
		executionId: 'exec-1',
		stepId: 'step-1',
		workflowId: 'wf-1',
		mode: 'production',
		iteration: 0,
		callerContext: { hostMode: 'trigger' },
		responseExpectation: { kind: 'none' },
		...overrides,
	});

	it('returns the host mode when v1 knows it', () => {
		expect(toV1ExecuteMode(context({ callerContext: { hostMode: 'webhook' } }))).toBe('webhook');
	});

	it('throws when the host mode is not one v1 knows', () => {
		expect(() => toV1ExecuteMode(context({ callerContext: { hostMode: 'production' } }))).toThrow(
			'unknown v1 execution mode',
		);
	});
});

describe('withSubNodes', () => {
	type Link = [source: string, type: NodeConnectionType, target: string, index?: number];

	const workflowWith = (links: Link[], rootChildren: string[] = []) => {
		const connections: IConnections = {
			Manual: { main: [[{ node: 'Root', type: 'main', index: 0 }]] },
		};
		if (rootChildren.length > 0) {
			connections.Root = {
				main: [rootChildren.map((node) => ({ node, type: 'main', index: 0 }))],
			};
		}
		for (const [source, type, node, index = 0] of links) {
			const byType = (connections[source] ??= {});
			const slot = byType[type]?.[0] ?? [];
			slot.push({ node, type, index });
			byType[type] = [slot];
		}
		const names = new Set([
			'Root',
			...rootChildren,
			...links.flatMap(([source, , target]) => [source, target]),
		]);
		return v1Workflow(
			[
				{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
				...[...names].map((name) => ({ id: name, name, type: 'n8n-nodes-base.noOp' })),
			],
			connections,
		);
	};

	const subNodeLink = (type: NodeConnectionType, node: string, index = 0) => ({
		[type]: [[{ node, type, index }]],
	});

	const stepExecution = (subGraph: WorkflowGraph, stepName = 'Root') => {
		const step = subGraph.nodes.find((node) => node.name === stepName)!;
		return withSubNodes(
			toV1Execution(subGraph, {}, step.id, 0),
			step.name,
			(step.config as V1NodeStepConfig).subNodes,
		);
	};

	it('adds each sub-node of the step node, connected to its parent with the stored type and index, and none of another root', () => {
		const subGraph = converter.convert(
			workflowWith(
				[
					['Model', 'ai_languageModel', 'Root', 0],
					['Fallback', 'ai_languageModel', 'Root', 1],
					['Memory', 'ai_memory', 'Model'],
					['OtherModel', 'ai_languageModel', 'Other'],
				],
				['Other'],
			),
		);

		const execution = stepExecution(subGraph);

		expect(execution.nodes.map((node) => node.name).sort()).toEqual([
			'Fallback',
			'Manual',
			'Memory',
			'Model',
			'Other',
			'Root',
		]);
		expect(execution.nodes.find((node) => node.name === 'Memory')).toMatchObject({
			id: 'Memory',
			type: 'n8n-nodes-base.noOp',
		});
		expect(execution.connections).toEqual({
			Model: subNodeLink('ai_languageModel', 'Root', 0),
			Fallback: subNodeLink('ai_languageModel', 'Root', 1),
			Memory: subNodeLink('ai_memory', 'Model'),
			Manual: { main: [[{ node: 'Root', type: 'main', index: 0 }]] },
			Root: { main: [[{ node: 'Other', type: 'main', index: 0 }]] },
		});
	});

	it('adds the tree of a tool step from its own config, and no sub-node of the root it is a tool of', () => {
		const subGraph = converter.convert(
			workflowWith([
				['Tool', 'ai_tool', 'Root'],
				['ToolModel', 'ai_languageModel', 'Tool'],
				['RootModel', 'ai_languageModel', 'Root'],
			]),
		);

		const execution = stepExecution(subGraph, 'Tool');

		expect(execution.nodes.map((node) => node.name).sort()).toEqual([
			'Manual',
			'Root',
			'Tool',
			'ToolModel',
		]);
		expect(execution.connections).toEqual({
			ToolModel: subNodeLink('ai_languageModel', 'Tool'),
			Manual: { main: [[{ node: 'Root', type: 'main', index: 0 }]] },
		});
	});

	it('returns the tools of each parent in the order of v1 when a tool is a tool of two parents', () => {
		// Root lists [Y, M] and M lists [X, Y]. Only the key order X, Y, M agrees with both lists.
		const original = workflowWith([
			['X', 'ai_tool', 'M'],
			['Y', 'ai_tool', 'Root'],
			['Y', 'ai_tool', 'M'],
			['M', 'ai_tool', 'Root'],
		]);
		const subGraph = converter.convert(original);
		const execution = stepExecution(subGraph);
		const rebuilt = toV1Workflow(
			'wf-1',
			execution.nodes.find((node) => node.name === 'Root')!,
			execution,
			testNodeTypes,
		);
		// The test node types do not include the manual trigger, and no assertion reads it.
		const v1 = new Workflow({
			...original,
			nodes: original.nodes.filter((node) => node.name !== 'Manual'),
			nodeTypes: testNodeTypes,
		});

		for (const parent of ['Root', 'M']) {
			expect(rebuilt.getParentNodes(parent, 'ai_tool', 1)).toEqual(
				v1.getParentNodes(parent, 'ai_tool', 1),
			);
		}
		expect(v1.getParentNodes('M', 'ai_tool', 1)).toEqual(['Y', 'X']);
	});

	it('adds a tool that is both a graph node and a sub-node only once', () => {
		const subGraph = converter.convert(workflowWith([['Tool', 'ai_tool', 'Root']]));
		expect(subGraph.nodes.map((node) => node.name)).toContain('Tool');

		const execution = stepExecution(subGraph);

		expect(execution.nodes.filter((node) => node.name === 'Tool')).toHaveLength(1);
		expect(execution.connections.Tool).toEqual(subNodeLink('ai_tool', 'Root'));
	});

	it('connects a sub-node linked to one parent at two connection indexes at both indexes', () => {
		const subGraph = converter.convert(
			workflowWith([
				['Model', 'ai_languageModel', 'Root', 0],
				['Model', 'ai_languageModel', 'Root', 1],
			]),
		);

		const execution = stepExecution(subGraph);

		expect(execution.nodes.filter((node) => node.name === 'Model')).toHaveLength(1);
		expect(execution.connections.Model).toEqual({
			ai_languageModel: [
				[
					{ node: 'Root', type: 'ai_languageModel', index: 0 },
					{ node: 'Root', type: 'ai_languageModel', index: 1 },
				],
			],
		});
	});

	it('links the sub-node of a sub-node of two parents to it once', () => {
		const subGraph = converter.convert(
			workflowWith([
				['Shared', 'ai_tool', 'Root'],
				['Shared', 'ai_tool', 'M'],
				['M', 'ai_tool', 'Root'],
				['Inner', 'ai_languageModel', 'Shared'],
			]),
		);

		const execution = stepExecution(subGraph);

		expect(execution.connections.Inner).toEqual(subNodeLink('ai_languageModel', 'Shared'));
	});

	const subNode = (name: string, subNodes?: SubNode[]): SubNode => ({
		id: name,
		name,
		connectionType: 'ai_tool',
		connectionIndex: 0,
		config: {
			nodeType: 'n8n-nodes-base.noOp',
			typeVersion: 1,
			parameters: {},
			continueOnFail: false,
			...(subNodes ? { subNodes } : {}),
		},
	});

	it('keeps the main connections of a graph node that is also a sub-node', () => {
		const execution = withSubNodes(toV1Execution(graph, {}, 'a', 0), 'A', [subNode('B')]);

		expect(execution.connections.B).toEqual({
			main: [[{ node: 'Loop', type: 'main', index: 0 }]],
			...subNodeLink('ai_tool', 'A'),
		});
	});

	it('throws when the sub-node lists of two parents order the same sub-nodes both ways', () => {
		const build = () =>
			withSubNodes(toV1Execution(graph, {}, 'a', 0), 'A', [
				subNode('P'),
				subNode('Q'),
				subNode('C', [subNode('Q'), subNode('P')]),
			]);

		expect(build).toThrow(UnexpectedError);
		expect(build).toThrow(
			'The sub-node lists in the tree order the same sub-nodes in conflicting ways',
		);
	});
});
