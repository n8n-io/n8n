import type { StepExecutionContext, WorkflowGraph } from '@n8n/engine';
import { describe, expect, it } from 'vitest';

import type { V1NodeStepConfig } from '../types';
import { toV1ExecuteMode, toV1Execution, toV1Node, toV1Sources } from '../v1-adapters';
import { V1WorkflowConverter } from '../v1-workflow-converter';
import { items, v1Workflow } from './fixtures';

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

	// Dashed arrows are attachments, labelled with their kind.
	describe('attachments', () => {
		const config = (nodeType: string) => ({
			nodeType,
			typeVersion: 1,
			parameters: {},
			continueOnFail: false,
		});
		const trigger = { id: 't', name: 'Trigger', type: 'trigger' as const };
		const root = (id: string, name: string) => ({
			id,
			name,
			type: 'v1-node' as const,
			config: config('@n8n/n8n-nodes-langchain.agent'),
		});
		const attached = (id: string, name: string, nodeType = 'test.subNode') => ({
			id,
			name,
			type: 'attached' as const,
			config: config(nodeType),
		});
		const fromTrigger = { from: 't', to: 'agent', outputIndex: 0, inputIndex: 0 };

		it('turns each attachment of a root node into a v1 connection of its kind', () => {
			//                     ┌────────┐
			// Trigger ───────────►│AI Agent│
			//                     └▲─▲─▲─▲─┘
			//  Chat Model ┄┄┄┄┄┄┄┄┄┘ ┆ ┆ ┆ ai_languageModel
			//  Memory ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ┆ ┆ ai_memory
			//  Calculator ┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ┆ ai_tool
			//  Parser ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ai_outputParser
			const withSubNodes: WorkflowGraph = {
				nodes: [
					trigger,
					root('agent', 'AI Agent'),
					attached('model', 'Chat Model'),
					attached('memory', 'Memory'),
					attached('calculator', 'Calculator'),
					attached('parser', 'Parser'),
				],
				edges: [fromTrigger],
				attachments: [
					{ from: 'model', to: 'agent', kind: 'ai_languageModel', inputIndex: 0 },
					{ from: 'memory', to: 'agent', kind: 'ai_memory', inputIndex: 0 },
					{ from: 'calculator', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
					{ from: 'parser', to: 'agent', kind: 'ai_outputParser', inputIndex: 0 },
				],
			};

			const execution = toV1Execution(withSubNodes, {}, 'agent', 0);

			expect(execution.connections).toEqual({
				Trigger: { main: [[{ node: 'AI Agent', type: 'main', index: 0 }]] },
				'Chat Model': {
					ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
				},
				Memory: { ai_memory: [[{ node: 'AI Agent', type: 'ai_memory', index: 0 }]] },
				Calculator: { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] },
				Parser: {
					ai_outputParser: [[{ node: 'AI Agent', type: 'ai_outputParser', index: 0 }]],
				},
			});
			expect(execution.nodes.map((node) => node.name)).toEqual([
				'Trigger',
				'AI Agent',
				'Chat Model',
				'Memory',
				'Calculator',
				'Parser',
			]);
		});

		it('keeps the input index of an attachment', () => {
			// Chat Model ┄┄ ai_languageModel, input 0 ┄┄► AI Agent
			// Fallback ┄┄┄┄ ai_languageModel, input 1 ┄┄► AI Agent
			const withFallback: WorkflowGraph = {
				nodes: [
					trigger,
					root('agent', 'AI Agent'),
					attached('model', 'Chat Model'),
					attached('fallback', 'Fallback'),
				],
				edges: [fromTrigger],
				attachments: [
					{ from: 'model', to: 'agent', kind: 'ai_languageModel', inputIndex: 0 },
					{ from: 'fallback', to: 'agent', kind: 'ai_languageModel', inputIndex: 1 },
				],
			};

			const { connections } = toV1Execution(withFallback, {}, 'agent', 0);

			expect(connections.Fallback).toEqual({
				ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 1 }]],
			});
		});

		it('turns the attachments of a nested agent into connections to it, and a shared model into one output to both agents', () => {
			//                     ┌────────┐
			// Trigger ───────────►│AI Agent│
			//                     └▲─▲─────┘
			//  Chat Model ┄┄┄┄┄┄┄┄┄┘ ┆ ai_languageModel
			//  Researcher ┄┄┄┄┄┄┄┄┄┄┄┘ ai_tool (a nested agent)
			//    ▲ ▲
			//    ┆ └┄┄ Chat Model    ai_languageModel (the same model)
			//    └┄┄┄┄ Search        ai_tool
			const nested: WorkflowGraph = {
				nodes: [
					trigger,
					root('agent', 'AI Agent'),
					attached('model', 'Chat Model'),
					attached('researcher', 'Researcher', '@n8n/n8n-nodes-langchain.agentTool'),
					attached('search', 'Search'),
				],
				edges: [fromTrigger],
				attachments: [
					{ from: 'model', to: 'agent', kind: 'ai_languageModel', inputIndex: 0 },
					{ from: 'model', to: 'researcher', kind: 'ai_languageModel', inputIndex: 0 },
					{ from: 'researcher', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
					{ from: 'search', to: 'researcher', kind: 'ai_tool', inputIndex: 0 },
				],
			};

			const { connections } = toV1Execution(nested, {}, 'agent', 0);

			expect(connections['Chat Model']).toEqual({
				ai_languageModel: [
					[
						{ node: 'AI Agent', type: 'ai_languageModel', index: 0 },
						{ node: 'Researcher', type: 'ai_languageModel', index: 0 },
					],
				],
			});
			expect(connections.Researcher).toEqual({
				ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]],
			});
			expect(connections.Search).toEqual({
				ai_tool: [[{ node: 'Researcher', type: 'ai_tool', index: 0 }]],
			});
		});

		it('connects a tool to the approval node in front of it', () => {
			// Search ┄┄ ai_tool ┄┄► Approval ┄┄ ai_tool ┄┄► AI Agent
			const behindApproval: WorkflowGraph = {
				nodes: [
					trigger,
					root('agent', 'AI Agent'),
					attached('approval', 'Approval', 'n8n-nodes-base.slackHitlTool'),
					attached('search', 'Search'),
				],
				edges: [fromTrigger],
				attachments: [
					{ from: 'search', to: 'approval', kind: 'ai_tool', inputIndex: 0 },
					{ from: 'approval', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
				],
			};

			const { connections } = toV1Execution(behindApproval, {}, 'agent', 0);

			expect(connections.Search).toEqual({
				ai_tool: [[{ node: 'Approval', type: 'ai_tool', index: 0 }]],
			});
			expect(connections.Approval).toEqual({
				ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]],
			});
		});

		it('keeps the credential references of a sub-node that the converter attached', () => {
			const credentials = { openAiApi: { id: 'cred-1', name: 'OpenAI account' } };
			const converted = converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'agent', name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent' },
						{
							id: 'model',
							name: 'Chat Model',
							type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
							credentials,
						},
					],
					{
						Trigger: { main: [[{ node: 'AI Agent', type: 'main', index: 0 }]] },
						'Chat Model': {
							ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
						},
					},
				),
			);

			const execution = toV1Execution(converted, {}, 'agent', 0);

			expect(execution.nodes.find((node) => node.name === 'Chat Model')).toMatchObject({
				type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				credentials,
			});
			expect(execution.connections['Chat Model']).toEqual({
				ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
			});
		});

		it('throws on an attachment of a kind that v1 does not know', () => {
			const unknownKind: WorkflowGraph = {
				nodes: [trigger, root('agent', 'AI Agent'), attached('model', 'Chat Model')],
				edges: [fromTrigger],
				attachments: [{ from: 'model', to: 'agent', kind: 'ai_unknown', inputIndex: 0 }],
			};

			expect(() => toV1Execution(unknownKind, {}, 'agent', 0)).toThrow(
				expect.objectContaining({
					message: 'The graph has an attachment of an unknown kind',
					extra: { kind: 'ai_unknown', from: 'Chat Model', to: 'AI Agent' },
				}),
			);
		});

		it('skips an attachment from or into a node that is not in the graph', () => {
			const withMissingEnds: WorkflowGraph = {
				nodes: [trigger, root('agent', 'AI Agent'), attached('model', 'Chat Model')],
				edges: [fromTrigger],
				attachments: [
					{ from: 'missing', to: 'agent', kind: 'ai_languageModel', inputIndex: 0 },
					{ from: 'model', to: 'missing', kind: 'ai_languageModel', inputIndex: 0 },
				],
			};

			const { connections } = toV1Execution(withMissingEnds, {}, 'agent', 0);

			expect(connections).toEqual({
				Trigger: { main: [[{ node: 'AI Agent', type: 'main', index: 0 }]] },
			});
		});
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
