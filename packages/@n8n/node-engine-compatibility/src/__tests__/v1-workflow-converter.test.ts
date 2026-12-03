import { validateExecutableGraph } from '@n8n/engine';
import type {
	IConnection,
	IConnections,
	INode,
	IWorkflowBase,
	NodeConnectionType,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import {
	AmbiguousTriggerError,
	NotATriggerError,
	UnknownTriggerError,
	UnsupportedConnectionTypeError,
	UnsupportedCycleError,
	UnsupportedLoopEntryError,
	UnsupportedWorkflowError,
} from '../errors';
import { V1WorkflowConverter } from '../v1-workflow-converter';

const converter = new V1WorkflowConverter();

const manualTrigger: INode = {
	id: 'trigger-uuid',
	name: 'When clicking Execute',
	type: 'n8n-nodes-base.manualTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const node = (id: string, name: string, extra: Partial<INode> = {}): INode => ({
	id,
	name,
	type: 'n8n-nodes-base.noOp',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	...extra,
});

const main = (target: string, index = 0): IConnection => ({ node: target, type: 'main', index });

function workflow(overrides: Partial<IWorkflowBase>): IWorkflowBase {
	return {
		id: 'wf-1',
		name: 'Test workflow',
		active: false,
		isArchived: false,
		nodes: [],
		connections: {},
		settings: {},
		...overrides,
	} as IWorkflowBase;
}

// NOTE: Topology diagrams follow the convention of core's partial-execution
// tests (drawn with https://asciiflow.com/#/). If you update a test, update
// its diagram.
//
// oN / iN  the output / input slot, where it matters
// XX       the node is disabled
// (back)   the loop-return edge expected to be marked `isBackEdge`
describe('V1WorkflowConverter', () => {
	it('emits the nodes in canvas order, top to bottom and then left to right', () => {
		const graph = converter.convert(
			workflow({
				nodes: [
					manualTrigger,
					{ ...node('c-uuid', 'C'), position: [100, 200] },
					{ ...node('b-uuid', 'B'), position: [300, 100] },
					{ ...node('a-uuid', 'A'), position: [0, 100] },
				],
				connections: {
					[manualTrigger.name]: {
						main: [
							[
								{ node: 'A', type: 'main', index: 0 },
								{ node: 'B', type: 'main', index: 0 },
								{ node: 'C', type: 'main', index: 0 },
							],
						],
					},
				},
			}),
		);

		expect(graph.nodes.map(({ name }) => name)).toEqual([manualTrigger.name, 'A', 'B', 'C']);
	});

	describe('idempotent nodes', () => {
		const twoNodes = workflow({
			nodes: [manualTrigger, node('a-uuid', 'A'), node('b-uuid', 'B')],
			connections: {
				[manualTrigger.name]: { main: [[main('A')]] },
				A: { main: [[main('B')]] },
			},
		});

		it('writes the flag on each node that the caller reports as idempotent', () => {
			const graph = converter.convert(twoNodes, undefined, {
				isIdempotent: ({ name }) => name === 'A',
			});

			expect(graph.nodes.find(({ name }) => name === 'A')).toMatchObject({ idempotent: true });
			expect(graph.nodes.find(({ name }) => name === 'B')).not.toHaveProperty('idempotent');
		});

		it('writes no flag when the caller gives no answer', () => {
			const graph = converter.convert(twoNodes);

			for (const graphNode of graph.nodes) expect(graphNode).not.toHaveProperty('idempotent');
		});

		it('does not ask about the trigger, which the engine never runs', () => {
			const graph = converter.convert(twoNodes, undefined, { isIdempotent: () => true });

			expect(graph.nodes.find(({ type }) => type === 'trigger')).not.toHaveProperty('idempotent');
		});
	});

	describe('trigger nodes', () => {
		const trigger = (id: string, name: string, type: string, extra: Partial<INode> = {}): INode =>
			node(id, name, { type, ...extra });

		it.each([
			['a manual trigger', 'n8n-nodes-base.manualTrigger'],
			['a webhook, whose type does not end in "Trigger"', 'n8n-nodes-base.webhook'],
			['a schedule trigger', 'n8n-nodes-base.scheduleTrigger'],
			['a form trigger', 'n8n-nodes-base.formTrigger'],
		])('maps %s to a single trigger graph node', (_name, type) => {
			const graph = converter.convert(workflow({ nodes: [trigger('t-uuid', 'Start', type)] }));

			expect(graph.nodes).toEqual([
				{
					id: 't-uuid',
					name: 'Start',
					type: 'trigger',
					config: { nodeType: type, typeVersion: 1, parameters: {} },
				},
			]);
			expect(graph.edges).toEqual([]);
		});

		it('keeps the trigger v1 identity, which expressions read back', () => {
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger('t-uuid', 'Webhook', 'n8n-nodes-base.webhook', {
							typeVersion: 2,
							parameters: { path: 'abc', httpMethod: 'POST' },
						}),
					],
				}),
			);

			expect(graph.nodes).toEqual([
				{
					id: 't-uuid',
					name: 'Webhook',
					type: 'trigger',
					config: {
						nodeType: 'n8n-nodes-base.webhook',
						typeVersion: 2,
						parameters: { path: 'abc', httpMethod: 'POST' },
					},
				},
			]);
		});

		it('takes the named trigger, where guessing would give up', () => {
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger('webhook-uuid', 'Webhook', 'n8n-nodes-base.webhook'),
						trigger('sched-uuid', 'Schedule', 'n8n-nodes-base.scheduleTrigger'),
					],
				}),
				'Schedule',
			);

			expect(graph.nodes).toEqual([
				expect.objectContaining({ id: 'sched-uuid', name: 'Schedule', type: 'trigger' }),
			]);
		});

		it('rejects a name that points at a node which is not a trigger', () => {
			expect(() =>
				converter.convert(workflow({ nodes: [manualTrigger, node('a-uuid', 'A')] }), 'A'),
			).toThrow(NotATriggerError);
		});

		it('drops another trigger and the branch only it reaches', () => {
			// ┌────────┐    ┌─┐
			// │Webhook ├───►│A│      the fired trigger
			// └────────┘    └─┘
			// ┌────────┐    ┌─┐
			// │Schedule├───►│B│      reachable from Schedule only
			// └────────┘    └─┘
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger('webhook-uuid', 'Webhook', 'n8n-nodes-base.webhook'),
						node('a-uuid', 'A'),
						trigger('sched-uuid', 'Schedule', 'n8n-nodes-base.scheduleTrigger'),
						node('b-uuid', 'B'),
					],
					connections: {
						Webhook: { main: [[main('A')]] },
						Schedule: { main: [[main('B')]] },
					},
				}),
				'Webhook',
			);

			expect(graph.nodes).toEqual([
				expect.objectContaining({ id: 'webhook-uuid', name: 'Webhook', type: 'trigger' }),
				expect.objectContaining({ id: 'a-uuid', type: 'v1-node' }),
			]);
			expect(graph.edges).toEqual([
				{ from: 'webhook-uuid', to: 'a-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('keeps a node both triggers reach, minus the other trigger edge', () => {
			// ┌────────┐    ┌─┐
			// │Webhook ├───►│ │
			// └────────┘    │A│
			// ┌────────┐    │ │
			// │Schedule├───►│ │
			// └────────┘    └─┘
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger('webhook-uuid', 'Webhook', 'n8n-nodes-base.webhook'),
						trigger('sched-uuid', 'Schedule', 'n8n-nodes-base.scheduleTrigger'),
						node('a-uuid', 'A'),
					],
					connections: {
						Webhook: { main: [[main('A')]] },
						Schedule: { main: [[main('A')]] },
					},
				}),
				'Webhook',
			);

			expect(graph.nodes.map((n) => n.id)).toEqual(['webhook-uuid', 'a-uuid']);
			expect(graph.edges).toEqual([
				{ from: 'webhook-uuid', to: 'a-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('converts a workflow whose dropped branch holds a non-main connection', () => {
			// the ai_tool connection is out of reach, so it must not fail the conversion
			const graph = converter.convert(
				workflow({
					nodes: [
						manualTrigger,
						node('a-uuid', 'A'),
						node('tool-uuid', 'Tool'),
						node('agent-uuid', 'Agent'),
					],
					connections: {
						'When clicking Execute': { main: [[main('A')]] },
						Tool: { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
					},
				}),
				'When clicking Execute',
			);

			expect(graph.nodes.map((n) => n.id)).toEqual(['trigger-uuid', 'a-uuid']);
		});

		it('rejects a workflow with several triggers when none is named', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [
							trigger('webhook-uuid', 'Webhook', 'n8n-nodes-base.webhook'),
							trigger('sched-uuid', 'Schedule', 'n8n-nodes-base.scheduleTrigger'),
						],
					}),
				),
			).toThrow(AmbiguousTriggerError);
		});

		it('rejects a name that matches no node', () => {
			expect(() => converter.convert(workflow({ nodes: [manualTrigger] }), 'Ghost')).toThrow(
				UnknownTriggerError,
			);
		});

		it('rejects a named trigger that is disabled, since it cannot fire', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [trigger('t-uuid', 'Webhook', 'n8n-nodes-base.webhook', { disabled: true })],
					}),
					'Webhook',
				),
			).toThrow(UnknownTriggerError);
		});
	});

	describe('a non-trigger root', () => {
		//  ┌───────┐    ┌───┐    ┌───┐
		//  │trigger├───►│ A ├───►│ B │
		//  └───────┘    └───┘    └───┘
		//                 ▲ root
		const wf = workflow({
			nodes: [manualTrigger, node('a-uuid', 'A'), node('b-uuid', 'B')],
			connections: {
				[manualTrigger.name]: { main: [[main('A')]] },
				A: { main: [[main('B')]] },
			},
		});

		it('is refused by default', () => {
			expect(() => converter.convert(wf, 'A')).toThrow(NotATriggerError);
		});

		it('becomes the trigger step when allowed, and the real trigger is left out', () => {
			const graph = converter.convert(wf, 'A', { allowNonTriggerRoot: true });

			expect(graph.nodes.map(({ id, type }) => ({ id, type }))).toEqual([
				{ id: 'a-uuid', type: 'trigger' },
				{ id: 'b-uuid', type: 'v1-node' },
			]);
			expect(graph.edges).toEqual([
				{ from: 'a-uuid', to: 'b-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});
	});

	describe('v1 nodes', () => {
		it('maps a regular node to a v1-node step carrying its config', () => {
			const graph = converter.convert(
				workflow({
					nodes: [
						manualTrigger,
						{
							id: 'set-uuid',
							name: 'Edit Fields',
							type: 'n8n-nodes-base.set',
							typeVersion: 3.4,
							position: [200, 0],
							parameters: { mode: 'manual', includeOtherFields: true },
							continueOnFail: true,
						},
					],
					connections: { 'When clicking Execute': { main: [[main('Edit Fields')]] } },
				}),
			);

			expect(graph.nodes).toContainEqual({
				id: 'set-uuid',
				name: 'Edit Fields',
				type: 'v1-node',
				config: {
					nodeType: 'n8n-nodes-base.set',
					typeVersion: 3.4,
					parameters: { mode: 'manual', includeOtherFields: true },
					continueOnFail: true,
				},
			});
		});

		it('defaults continueOnFail to false when the node omits it', () => {
			const graph = converter.convert(
				workflow({
					nodes: [
						manualTrigger,
						{
							id: 'noop-uuid',
							name: 'No Operation',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							position: [200, 0],
							parameters: {},
						},
					],
					connections: { 'When clicking Execute': { main: [[main('No Operation')]] } },
				}),
			);

			const noOp = graph.nodes.find((n) => n.id === 'noop-uuid');
			expect(noOp?.config).toMatchObject({ continueOnFail: false });
		});

		it('keeps the credential references of a node in its config', () => {
			const credentials = { httpHeaderAuth: { id: 'cred-1', name: 'Header Auth account' } };
			const graph = converter.convert(
				workflow({
					nodes: [manualTrigger, node('http-uuid', 'HTTP Request', { credentials })],
					connections: { 'When clicking Execute': { main: [[main('HTTP Request')]] } },
				}),
			);

			const http = graph.nodes.find((n) => n.id === 'http-uuid');
			expect(http?.config).toMatchObject({ credentials });
		});

		it('leaves the credentials key out of the config of a node without credentials', () => {
			const graph = converter.convert(
				workflow({
					nodes: [manualTrigger, node('noop-uuid', 'No Operation')],
					connections: { 'When clicking Execute': { main: [[main('No Operation')]] } },
				}),
			);

			const noOp = graph.nodes.find((n) => n.id === 'noop-uuid');
			expect(noOp?.config).not.toHaveProperty('credentials');
		});
	});

	describe('unsupported constructs', () => {
		const mergeNode = (parameters: INode['parameters']): INode =>
			node('merge-uuid', 'Merge', { type: 'n8n-nodes-base.merge', typeVersion: 3.2, parameters });

		const toMerge = { 'When clicking Execute': { main: [[main('Merge')]] } };

		it('rejects a Merge in chooseBranch mode', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [manualTrigger, mergeNode({ mode: 'chooseBranch' })],
						connections: toMerge,
					}),
				),
			).toThrow(UnsupportedWorkflowError);
		});

		it.each([2.1, 3.2])('rejects a Merge v%s whose mode is an expression', (typeVersion) => {
			// unknowable at conversion time; v3's noDataExpression only binds the
			// UI, so a hand-authored workflow can still carry one
			expect(() =>
				converter.convert(
					workflow({
						nodes: [manualTrigger, { ...mergeNode({ mode: '={{ $json.mode }}' }), typeVersion }],
						connections: toMerge,
					}),
				),
			).toThrow(UnsupportedWorkflowError);
		});

		it('accepts a Merge in a literal non-chooseBranch mode', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [manualTrigger, mergeNode({ mode: 'append' })],
						connections: toMerge,
					}),
				),
			).not.toThrow();
		});

		it('accepts an expression mode on Merge v1, which predates chooseBranch', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [manualTrigger, { ...mergeNode({ mode: "={{ 'append' }}" }), typeVersion: 1 }],
						connections: toMerge,
					}),
				),
			).not.toThrow();
		});

		const toNoOp = { 'When clicking Execute': { main: [[main('No Operation')]] } };
		const convertNoOp = (extra: Partial<INode>) => () =>
			converter.convert(
				workflow({
					nodes: [manualTrigger, node('noop-uuid', 'No Operation', extra)],
					connections: toNoOp,
				}),
			);

		it.each<{ setting: string; extra: Partial<INode>; error: string }>([
			{ setting: 'Retry On Fail', extra: { retryOnFail: true }, error: 'Retry On Fail' },
			{
				setting: 'Always Output Data',
				extra: { alwaysOutputData: true },
				error: 'Always Output Data',
			},
			{ setting: 'Execute Once', extra: { executeOnce: true }, error: 'Execute Once' },
		])('rejects a node with $setting on', ({ extra, error }) => {
			expect(convertNoOp(extra)).toThrow(UnsupportedWorkflowError);
			expect(convertNoOp(extra)).toThrow(error);
		});

		it('accepts a node with the execution settings explicitly off', () => {
			expect(
				convertNoOp({ retryOnFail: false, alwaysOutputData: false, executeOnce: false }),
			).not.toThrow();
		});

		it('ignores the execution settings of the fired trigger', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [
							{ ...manualTrigger, retryOnFail: true, alwaysOutputData: true, executeOnce: true },
							node('noop-uuid', 'No Operation'),
						],
						connections: toNoOp,
					}),
				),
			).not.toThrow();
		});
	});

	describe('edges', () => {
		it('maps connections to id-keyed edges with slot indexes', () => {
			// ┌───────┐    ┌─┐
			// │trigger├───►│A│
			// └───────┘    └─┘
			const graph = converter.convert(
				workflow({
					nodes: [manualTrigger, node('a-uuid', 'A')],
					connections: { 'When clicking Execute': { main: [[main('A')]] } },
				}),
			);

			expect(graph.edges).toEqual([
				{ from: 'trigger-uuid', to: 'a-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('maps multi-output sources to distinct output slots', () => {
			// ┌───────┐    ┌──┐ o0    ┌─┐
			// │trigger├───►│  ├──────►│A│
			// └───────┘    │IF│       └─┘
			//              │  │ o1    ┌─┐
			//              │  ├──────►│B│
			//              └──┘       └─┘
			const graph = converter.convert(
				workflow({
					nodes: [manualTrigger, node('if-uuid', 'IF'), node('a-uuid', 'A'), node('b-uuid', 'B')],
					connections: {
						'When clicking Execute': { main: [[main('IF')]] },
						IF: { main: [[main('A')], [main('B')]] },
					},
				}),
			);

			expect(graph.edges).toContainEqual({
				from: 'if-uuid',
				to: 'a-uuid',
				outputIndex: 0,
				inputIndex: 0,
			});
			expect(graph.edges).toContainEqual({
				from: 'if-uuid',
				to: 'b-uuid',
				outputIndex: 1,
				inputIndex: 0,
			});
		});

		it('maps multi-input targets to distinct input slots', () => {
			// ┌─┐       i0 ┌─────┐
			// │A├─────────►│     │
			// └─┘          │Merge│
			// ┌─┐       i1 │     │
			// │B├─────────►│     │
			// └─┘          └─────┘
			const graph = converter.convert(
				workflow({
					nodes: [node('a-uuid', 'A'), node('b-uuid', 'B'), node('merge-uuid', 'Merge')],
					connections: {
						A: { main: [[main('Merge', 0)]] },
						B: { main: [[main('Merge', 1)]] },
					},
				}),
			);

			expect(graph.edges).toEqual([
				{ from: 'a-uuid', to: 'merge-uuid', outputIndex: 0, inputIndex: 0 },
				{ from: 'b-uuid', to: 'merge-uuid', outputIndex: 0, inputIndex: 1 },
			]);
		});

		it('drops nodes the trigger cannot reach', () => {
			const graph = converter.convert(
				workflow({ nodes: [manualTrigger, node('orphan-uuid', 'Orphan')], connections: {} }),
			);

			expect(graph.nodes.map((n) => n.id)).toEqual(['trigger-uuid']);
			expect(graph.edges).toEqual([]);
		});

		it('drops connections referencing missing nodes', () => {
			// ┌─────┐    ┌─┐     ┌───────┐    ┌─────────────┐
			// │Ghost├───►│A│◄────┤trigger├───►│Another Ghost│
			// └─────┘    └─┘     └───────┘    └─────────────┘
			// neither ghost exists as a node
			const graph = converter.convert(
				workflow({
					nodes: [manualTrigger, node('a-uuid', 'A')],
					connections: {
						Ghost: { main: [[main('A')]] },
						'When clicking Execute': { main: [[main('A'), main('Another Ghost')]] },
					},
				}),
			);

			expect(graph.edges).toEqual([
				{ from: 'trigger-uuid', to: 'a-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('rejects non-main connection types', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [node('tool-uuid', 'Tool'), node('agent-uuid', 'Agent')],
						connections: {
							Tool: { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
						},
					}),
				),
			).toThrow(UnsupportedConnectionTypeError);
		});
	});

	describe('disabled nodes', () => {
		it('splices out a disabled node, keeping the outer slot indexes', () => {
			//                              XX
			// ┌───────┐    ┌─┐ o1     ┌────────┐     i2 ┌─┐
			// │trigger├───►│A├───────►│Disabled├───────►│S│
			// └───────┘    └─┘        └────────┘        └─┘
			const graph = converter.convert(
				workflow({
					nodes: [
						manualTrigger,
						node('a-uuid', 'A'),
						node('d-uuid', 'Disabled', { disabled: true }),
						node('s-uuid', 'S'),
					],
					connections: {
						'When clicking Execute': { main: [[main('A')]] },
						A: { main: [[], [main('Disabled')]] },
						Disabled: { main: [[main('S', 2)]] },
					},
				}),
			);

			expect(graph.nodes.map((n) => n.id)).toEqual(['trigger-uuid', 'a-uuid', 's-uuid']);
			expect(graph.edges).toContainEqual({
				from: 'a-uuid',
				to: 's-uuid',
				outputIndex: 1,
				inputIndex: 2,
			});
			expect(graph.edges).toHaveLength(2);
		});

		it('splices chained disabled nodes transitively', () => {
			//            XX       XX
			// ┌─┐       ┌──┐     ┌──┐     ┌─┐
			// │A├──────►│D1├────►│D2├────►│B│
			// └─┘       └──┘     └──┘     └─┘
			const graph = converter.convert(
				workflow({
					nodes: [
						node('a-uuid', 'A'),
						node('d1-uuid', 'D1', { disabled: true }),
						node('d2-uuid', 'D2', { disabled: true }),
						node('b-uuid', 'B'),
					],
					connections: {
						A: { main: [[main('D1')]] },
						D1: { main: [[main('D2')]] },
						D2: { main: [[main('B')]] },
					},
				}),
			);

			expect(graph.edges).toEqual([
				{ from: 'a-uuid', to: 'b-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('fans out the splice as a cross-product', () => {
			//              XX
			// ┌──┐       ┌────────┐     ┌──┐
			// │P1├──────►│        ├────►│S1│
			// └──┘       │Disabled│     └──┘
			// ┌──┐       │        │     ┌──┐
			// │P2├──────►│        ├────►│S2│
			// └──┘       └────────┘     └──┘
			const graph = converter.convert(
				workflow({
					nodes: [
						node('p1-uuid', 'P1'),
						node('p2-uuid', 'P2'),
						node('d-uuid', 'Disabled', { disabled: true }),
						node('s1-uuid', 'S1'),
						node('s2-uuid', 'S2'),
					],
					connections: {
						P1: { main: [[main('Disabled')]] },
						P2: { main: [[main('Disabled')]] },
						Disabled: { main: [[main('S1'), main('S2')]] },
					},
				}),
			);

			expect(graph.edges).toHaveLength(4);
			for (const from of ['p1-uuid', 'p2-uuid']) {
				for (const to of ['s1-uuid', 's2-uuid']) {
					expect(graph.edges).toContainEqual({ from, to, outputIndex: 0, inputIndex: 0 });
				}
			}
		});

		it('dedupes identical edges created by the splice', () => {
			//             XX
			//            ┌──┐
			//       ┌───►│D1├────┐
			// ┌─┐   │    └──┘    │   ┌─┐
			// │A├───┤     XX     ├──►│S│
			// └─┘   │    ┌──┐    │   └─┘
			//       └───►│D2├────┘
			//            └──┘
			const graph = converter.convert(
				workflow({
					nodes: [
						node('a-uuid', 'A'),
						node('d1-uuid', 'D1', { disabled: true }),
						node('d2-uuid', 'D2', { disabled: true }),
						node('s-uuid', 'S'),
					],
					connections: {
						A: { main: [[main('D1'), main('D2')]] },
						D1: { main: [[main('S')]] },
						D2: { main: [[main('S')]] },
					},
				}),
			);

			expect(graph.edges).toEqual([
				{ from: 'a-uuid', to: 's-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('drops predecessors feeding input slots other than 0, matching v1 pass-through', () => {
			//                  XX
			// ┌─┐       i0    ┌─────┐
			// │A├────────────►│     │     ┌─┐
			// └─┘             │Merge├────►│S│
			// ┌─┐       i1    │     │     └─┘
			// │B├────────────►│     │
			// └─┘             └─────┘
			const graph = converter.convert(
				workflow({
					nodes: [
						node('a-uuid', 'A'),
						node('b-uuid', 'B'),
						node('merge-uuid', 'Merge', { disabled: true }),
						node('s-uuid', 'S'),
					],
					connections: {
						A: { main: [[main('Merge', 0)]] },
						B: { main: [[main('Merge', 1)]] },
						Merge: { main: [[main('S')]] },
					},
				}),
			);

			expect(graph.edges).toEqual([
				{ from: 'a-uuid', to: 's-uuid', outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('does not take a disabled trigger as the one that fired', () => {
			//    XX
			// ┌───────┐    ┌─┐
			// │Webhook├───►│A│    a trigger, but disabled
			// └───────┘    └─┘
			const graph = converter.convert(
				workflow({
					nodes: [
						node('webhook-uuid', 'Webhook', { type: 'n8n-nodes-base.webhook', disabled: true }),
						node('a-uuid', 'A'),
					],
					connections: { Webhook: { main: [[main('A')]] } },
				}),
			);

			expect(graph.nodes.map((n) => n.id)).toEqual(['a-uuid']);
			expect(graph.edges).toEqual([]);
		});
	});

	describe('loops', () => {
		it('maps Split In Batches to a batch step and marks its loop-back edge', () => {
			// ┌───────┐    ┌────┐ o0    ┌────┐
			// │trigger├───►│    ├──────►│Done│
			// └───────┘    │Loop│       └────┘
			//              │    │ o1    ┌────┐
			//              │    ├──────►│Body│
			//              └─▲──┘       └──┬─┘
			//                └───(back)────┘
			const graph = converter.convert(
				workflow({
					nodes: [
						manualTrigger,
						node('loop-uuid', 'Loop', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
						node('done-uuid', 'Done'),
						node('body-uuid', 'Body'),
					],
					connections: {
						'When clicking Execute': { main: [[main('Loop')]] },
						Loop: { main: [[main('Done')], [main('Body')]] },
						Body: { main: [[main('Loop')]] },
					},
				}),
			);

			// the engine runs a batch node itself, so its config is the batch size, not
			// the v1 node identity the shim carries for every other type
			expect(graph.nodes).toContainEqual({
				id: 'loop-uuid',
				name: 'Loop',
				type: 'batch',
				config: { batchSize: 1 },
			});
			expect(graph.edges).toEqual([
				{ from: 'trigger-uuid', to: 'loop-uuid', outputIndex: 0, inputIndex: 0 },
				{ from: 'loop-uuid', to: 'done-uuid', outputIndex: 0, inputIndex: 0 },
				{ from: 'loop-uuid', to: 'body-uuid', outputIndex: 1, inputIndex: 0 },
				{ from: 'body-uuid', to: 'loop-uuid', outputIndex: 0, inputIndex: 0, isBackEdge: true },
			]);
		});

		it('marks both back edges of nested loops, but not the loop-entry edge', () => {
			// ┌───────┐    ┌─────┐ o0    ┌───┐
			// │trigger├───►│     ├──────►│End│
			// └───────┘    │Outer│       └───┘
			//              │     │ o1    ┌─────┐ o0    ┌───────────┐
			//              │     ├──────►│     ├──────►│After Inner│
			//              └──▲──┘       │Inner│       └─────┬─────┘
			//                 │          │     │ o1    ┌────┐│
			//                 │          │     ├──────►│Body││
			//                 │          └──▲──┘       └──┬─┘│
			//                 │             └───(back)────┘  │
			//                 └───(back)─────────────────────┘
			const graph = converter.convert(
				workflow({
					nodes: [
						manualTrigger,
						node('outer-uuid', 'Outer', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
						node('inner-uuid', 'Inner', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
						node('body-uuid', 'Body'),
						node('after-inner-uuid', 'After Inner'),
						node('end-uuid', 'End'),
					],
					connections: {
						'When clicking Execute': { main: [[main('Outer')]] },
						Outer: { main: [[main('End')], [main('Inner')]] },
						Inner: { main: [[main('After Inner')], [main('Body')]] },
						Body: { main: [[main('Inner')]] },
						'After Inner': { main: [[main('Outer')]] },
					},
				}),
			);

			const backEdges = graph.edges.filter((edge) => edge.isBackEdge);
			expect(backEdges).toEqual([
				{ from: 'body-uuid', to: 'inner-uuid', outputIndex: 0, inputIndex: 0, isBackEdge: true },
				{
					from: 'after-inner-uuid',
					to: 'outer-uuid',
					outputIndex: 0,
					inputIndex: 0,
					isBackEdge: true,
				},
			]);
		});

		it('marks the loop-back edge of a rootless loop regardless of node order', () => {
			// ┌────┐ o1    ┌────┐
			// │Loop├──────►│Body│    nothing else points in
			// └─▲──┘       └──┬─┘
			//   └───(back)────┘
			const graph = converter.convert(
				workflow({
					nodes: [
						node('body-uuid', 'Body'),
						node('loop-uuid', 'Loop', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
					],
					connections: {
						Body: { main: [[main('Loop')]] },
						Loop: { main: [[], [main('Body')]] },
					},
				}),
			);

			expect(graph.edges).toEqual([
				{ from: 'body-uuid', to: 'loop-uuid', outputIndex: 0, inputIndex: 0, isBackEdge: true },
				{ from: 'loop-uuid', to: 'body-uuid', outputIndex: 1, inputIndex: 0 },
			]);
		});

		it('rejects a loop entered mid-body, regardless of node order', () => {
			// ┌─┐ o0    ┌────┐ o1    ┌────┐
			// │T├──────►│Loop├──────►│Body│◄─┐
			// └┬┘       └──▲─┘       └──┬─┘  │
			//  │           └────────────┘    │
			//  └──────────────── o1 ─────────┘
			// two ways into the loop: through Loop and mid-body
			const trigger = node('t-uuid', 'T', { type: 'n8n-nodes-base.manualTrigger' });
			const loop = node('loop-uuid', 'Loop', {
				type: 'n8n-nodes-base.splitInBatches',
				typeVersion: 3,
			});
			const body = node('body-uuid', 'Body');
			const connections = {
				T: { main: [[main('Loop')], [main('Body')]] },
				Loop: { main: [[], [main('Body')]] },
				Body: { main: [[main('Loop')]] },
			};

			for (const nodes of [
				[trigger, loop, body],
				[loop, body, trigger],
			]) {
				expect(() => converter.convert(workflow({ nodes, connections }))).toThrow(
					UnsupportedLoopEntryError,
				);
			}
		});

		it('converts a loop fed by two paths that both arrive at its batch node', () => {
			// ┌───────┐    ┌──┐    ┌────┐ o1    ┌────┐
			// │trigger├───►│P1├───►│    ├──────►│Body│
			// └───┬───┘    └──┘    │Loop│       └──┬─┘
			//     │        ┌──┐    │    │          │
			//     └───────►│P2├───►│    │◄─(back)──┘
			//              └──┘    └────┘
			// one way in, used by both paths
			const graph = converter.convert(
				workflow({
					nodes: [
						manualTrigger,
						node('p1-uuid', 'P1'),
						node('p2-uuid', 'P2'),
						node('loop-uuid', 'Loop', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
						node('body-uuid', 'Body'),
					],
					connections: {
						'When clicking Execute': { main: [[main('P1'), main('P2')]] },
						P1: { main: [[main('Loop')]] },
						P2: { main: [[main('Loop')]] },
						Loop: { main: [[], [main('Body')]] },
						Body: { main: [[main('Loop')]] },
					},
				}),
			);

			const backEdges = graph.edges.filter((edge) => edge.isBackEdge);
			expect(backEdges).toEqual([
				{ from: 'body-uuid', to: 'loop-uuid', outputIndex: 0, inputIndex: 0, isBackEdge: true },
			]);
		});

		it('rejects a non-batch cycle nested inside a loop body', () => {
			// ┌───────┐    ┌────┐ o1    ┌─┐     ┌─┐
			// │trigger├───►│Loop├──────►│A├────►│B│
			// └───────┘    └─▲──┘       └▲┘     └┬┘
			//                │           └───────┤
			//                └───────────────────┘
			// B feeds both Loop and A, making A -> B -> A a cycle with no batch node
			expect(() =>
				converter.convert(
					workflow({
						nodes: [
							manualTrigger,
							node('loop-uuid', 'Loop', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
							node('a-uuid', 'A'),
							node('b-uuid', 'B'),
						],
						connections: {
							'When clicking Execute': { main: [[main('Loop')]] },
							Loop: { main: [[], [main('A')]] },
							A: { main: [[main('B')]] },
							B: { main: [[main('A'), main('Loop')]] },
						},
					}),
				),
			).toThrow(UnsupportedCycleError);
		});

		it('rejects an inner loop entered mid-body by the outer loop, regardless of edge order', () => {
			// ┌───────┐   ┌─────┐ o1      ┌─────┐ o1      ┌──┐
			// │trigger├──►│     ├────────►│     ├────────►│  │
			// └───────┘   │Outer│         │Inner│         │B1│
			//             │     │ o1      │     │◄────────┤  │
			//             │     ├────────────────────────►│  │
			//             └──▲──┘         └──┬──┘ o0      └──┘
			//                │               ▼
			//                │        ┌───────────┐
			//                └────────┤After Inner│
			//                         └───────────┘
			// Outer o1 fans out to both Inner and B1: two ways into the inner loop
			const nodes = [
				manualTrigger,
				node('outer-uuid', 'Outer', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
				node('inner-uuid', 'Inner', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
				node('b1-uuid', 'B1'),
				node('after-inner-uuid', 'After Inner'),
			];

			for (const outerLoopOutput of [
				[main('Inner'), main('B1')],
				[main('B1'), main('Inner')],
			]) {
				const connections = {
					'When clicking Execute': { main: [[main('Outer')]] },
					Outer: { main: [[], outerLoopOutput] },
					Inner: { main: [[main('After Inner')], [main('B1')]] },
					B1: { main: [[main('Inner')]] },
					'After Inner': { main: [[main('Outer')]] },
				};

				expect(() => converter.convert(workflow({ nodes, connections }))).toThrow(
					UnsupportedLoopEntryError,
				);
			}
		});

		it('rejects rootless nested loops as ambiguous, regardless of node order', () => {
			// ┌─────┐ o1    ┌─────┐ o0    ┌───────────┐
			// │     ├──────►│     ├──────►│After Inner│
			// │Outer│       │Inner│       └─────┬─────┘
			// │     │       │     │ o1    ┌────┐│
			// │     │       │     ├──────►│Body││
			// └──▲──┘       └──▲──┘       └──┬─┘│
			//    │             └─────────────┘  │
			//    └──────────────────────────────┘
			// no trigger anywhere: no way to tell which loop is the outer one
			expect(() =>
				converter.convert(
					workflow({
						nodes: [
							node('inner-uuid', 'Inner', {
								type: 'n8n-nodes-base.splitInBatches',
								typeVersion: 3,
							}),
							node('outer-uuid', 'Outer', {
								type: 'n8n-nodes-base.splitInBatches',
								typeVersion: 3,
							}),
							node('body-uuid', 'Body'),
							node('after-inner-uuid', 'After Inner'),
						],
						connections: {
							Outer: { main: [[], [main('Inner')]] },
							Inner: { main: [[main('After Inner')], [main('Body')]] },
							Body: { main: [[main('Inner')]] },
							'After Inner': { main: [[main('Outer')]] },
						},
					}),
				),
			).toThrow(UnsupportedLoopEntryError);
		});

		it('converts chained rootless loops, which have an unambiguous entry', () => {
			// ┌──┐ o1    ┌──┐        ┌──┐ o1    ┌──┐
			// │L1├──────►│B1│        │L2├──────►│B2│
			// └─▲┘       └┬─┘        └─▲┘       └┬─┘
			//   └─(back)──┘            └─(back)──┘
			// L1 -o0-> L2 chains the loops, no trigger anywhere
			const graph = converter.convert(
				workflow({
					nodes: [
						node('l2-uuid', 'L2', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
						node('l1-uuid', 'L1', { type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
						node('b1-uuid', 'B1'),
						node('b2-uuid', 'B2'),
					],
					connections: {
						L1: { main: [[main('L2')], [main('B1')]] },
						B1: { main: [[main('L1')]] },
						L2: { main: [[], [main('B2')]] },
						B2: { main: [[main('L2')]] },
					},
				}),
			);

			const backEdges = graph.edges.filter((edge) => edge.isBackEdge);
			expect(backEdges).toEqual([
				{ from: 'b1-uuid', to: 'l1-uuid', outputIndex: 0, inputIndex: 0, isBackEdge: true },
				{ from: 'b2-uuid', to: 'l2-uuid', outputIndex: 0, inputIndex: 0, isBackEdge: true },
			]);
		});

		it('rejects cycles that are not Split In Batches loops', () => {
			// ┌─┐     ┌─┐
			// │A├────►│B│
			// │ │◄────┤ │
			// └─┘     └─┘
			expect(() =>
				converter.convert(
					workflow({
						nodes: [node('a-uuid', 'A'), node('b-uuid', 'B')],
						connections: {
							A: { main: [[main('B')]] },
							B: { main: [[main('A')]] },
						},
					}),
				),
			).toThrow(UnsupportedCycleError);
		});
	});

	// Dashed arrows are attachments, labelled with their kind.
	describe('AI sub-nodes', () => {
		const at = (x: number, y: number): Pick<INode, 'position'> => ({ position: [x, y] });
		const agent = (id: string, name: string, x: number, y: number) =>
			node(id, name, { type: '@n8n/n8n-nodes-langchain.agent', typeVersion: 2, ...at(x, y) });
		const subNode = (id: string, name: string, type: string, x: number, y: number) =>
			node(id, name, { type, ...at(x, y) });
		const sub = (target: string, type: string, index = 0): IConnection => ({
			node: target,
			type: type as NodeConnectionType,
			index,
		});
		const attachedTo = (type: string, ...targets: string[]) => ({
			[type]: [targets.map((target) => sub(target, type))],
		});
		const attached = (id: string, name: string, type: string) => ({
			id,
			name,
			type: 'attached',
			config: { nodeType: type, typeVersion: 1, parameters: {}, continueOnFail: false },
		});

		const trigger = { ...manualTrigger, ...at(0, 0) };
		const MODEL = '@n8n/n8n-nodes-langchain.lmChatOpenAi';
		const MEMORY = '@n8n/n8n-nodes-langchain.memoryBufferWindow';
		const PARSER = '@n8n/n8n-nodes-langchain.outputParserStructured';
		const CALCULATOR = '@n8n/n8n-nodes-langchain.toolCalculator';
		const SEARCH = '@n8n/n8n-nodes-langchain.toolSerpApi';
		const AGENT_TOOL = '@n8n/n8n-nodes-langchain.agentTool';
		const APPROVAL = 'n8n-nodes-base.slackHitlTool';

		const agentNode = {
			id: 'agent-uuid',
			name: 'AI Agent',
			type: 'v1-node',
			config: {
				nodeType: '@n8n/n8n-nodes-langchain.agent',
				typeVersion: 2,
				parameters: {},
				continueOnFail: false,
			},
		};

		//                     ┌────────┐    ┌───────┐
		// trigger ───────────►│AI Agent├───►│Respond│
		//                     └▲─▲─▲─▲─┘    └───────┘
		//  Chat Model ┄┄┄┄┄┄┄┄┄┘ ┆ ┆ ┆ ai_languageModel
		//  Memory ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ┆ ┆ ai_memory
		//  Calculator ┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ┆ ai_tool
		//  Parser ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ai_outputParser
		const agentWorkflow = workflow({
			nodes: [
				trigger,
				agent('agent-uuid', 'AI Agent', 200, 0),
				node('respond-uuid', 'Respond', at(400, 0)),
				subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
				subNode('memory-uuid', 'Memory', MEMORY, 200, 200),
				subNode('calculator-uuid', 'Calculator', CALCULATOR, 300, 200),
				subNode('parser-uuid', 'Parser', PARSER, 400, 200),
			],
			connections: {
				[trigger.name]: { main: [[main('AI Agent')]] },
				'AI Agent': { main: [[main('Respond')]] },
				'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
				Memory: attachedTo('ai_memory', 'AI Agent'),
				Calculator: attachedTo('ai_tool', 'AI Agent'),
				Parser: attachedTo('ai_outputParser', 'AI Agent'),
			},
		});

		//                     ┌────────┐
		// trigger ───────────►│AI Agent│
		//                     └▲─▲─────┘
		//  Chat Model ┄┄┄┄┄┄┄┄┄┘ ┆ ai_languageModel
		//  Researcher ┄┄┄┄┄┄┄┄┄┄┄┘ ai_tool (a nested agent)
		//    ▲ ▲
		//    ┆ └┄┄ Chat Model    ai_languageModel (the same model)
		//    └┄┄┄┄ Search        ai_tool
		const nestedAgentWorkflow = workflow({
			nodes: [
				trigger,
				agent('agent-uuid', 'AI Agent', 200, 0),
				subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
				subNode('researcher-uuid', 'Researcher', AGENT_TOOL, 300, 200),
				subNode('search-uuid', 'Search', SEARCH, 300, 400),
			],
			connections: {
				[trigger.name]: { main: [[main('AI Agent')]] },
				'Chat Model': attachedTo('ai_languageModel', 'AI Agent', 'Researcher'),
				Researcher: attachedTo('ai_tool', 'AI Agent'),
				Search: attachedTo('ai_tool', 'Researcher'),
			},
		});

		//                     ┌────────┐    ┌───────┐
		// trigger ───────────►│AI Agent├───►│Respond│
		//                     └▲─▲─▲───┘    └───────┘
		//  Chat Model ┄┄┄┄┄┄┄┄┄┘ ┆ ┆ ai_languageModel
		//  Approval ┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ┆ ai_tool
		//    ▲ ai_tool             ┆
		//  Search                  ┆
		//  Calculator ┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ai_tool
		const approvalWorkflow = workflow({
			nodes: [
				trigger,
				agent('agent-uuid', 'AI Agent', 200, 0),
				node('respond-uuid', 'Respond', at(400, 0)),
				subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
				subNode('approval-uuid', 'Approval', APPROVAL, 200, 200),
				subNode('calculator-uuid', 'Calculator', CALCULATOR, 300, 200),
				subNode('search-uuid', 'Search', SEARCH, 200, 400),
			],
			connections: {
				[trigger.name]: { main: [[main('AI Agent')]] },
				'AI Agent': { main: [[main('Respond')]] },
				'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
				Search: attachedTo('ai_tool', 'Approval'),
				Approval: attachedTo('ai_tool', 'AI Agent'),
				Calculator: attachedTo('ai_tool', 'AI Agent'),
			},
		});

		//                     ┌────────┐
		// trigger ───────────►│AI Agent│
		//                     └▲─▲─▲───┘
		//  Chat Model ┄┄┄┄┄┄┄┄┄┘ ┆ ┆ ai_languageModel
		//  Calculator XX ┄┄┄┄┄┄┄┄┘ ┆ ai_tool
		//  Approval XX ┄┄┄┄┄┄┄┄┄┄┄┄┘ ai_tool
		//    ▲ ai_tool
		//  Search
		const disabledToolWorkflow = workflow({
			nodes: [
				trigger,
				agent('agent-uuid', 'AI Agent', 200, 0),
				subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
				{ ...subNode('calculator-uuid', 'Calculator', CALCULATOR, 200, 200), disabled: true },
				{ ...subNode('approval-uuid', 'Approval', APPROVAL, 300, 200), disabled: true },
				subNode('search-uuid', 'Search', SEARCH, 300, 400),
			],
			connections: {
				[trigger.name]: { main: [[main('AI Agent')]] },
				'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
				Calculator: attachedTo('ai_tool', 'AI Agent'),
				Approval: attachedTo('ai_tool', 'AI Agent'),
				Search: attachedTo('ai_tool', 'Approval'),
			},
		});

		it('attaches the model, memory, tool and output parser of an agent', () => {
			const graph = converter.convert(agentWorkflow);

			expect(graph.nodes).toEqual([
				expect.objectContaining({ id: 'trigger-uuid', type: 'trigger' }),
				{ ...agentNode, actionTargetKinds: ['ai_tool'] },
				expect.objectContaining({ id: 'respond-uuid', type: 'v1-node' }),
				attached('model-uuid', 'Chat Model', MODEL),
				attached('memory-uuid', 'Memory', MEMORY),
				attached('calculator-uuid', 'Calculator', CALCULATOR),
				attached('parser-uuid', 'Parser', PARSER),
			]);
			expect(graph.edges).toEqual([
				{ from: 'trigger-uuid', to: 'agent-uuid', outputIndex: 0, inputIndex: 0 },
				{ from: 'agent-uuid', to: 'respond-uuid', outputIndex: 0, inputIndex: 0 },
			]);
			expect(graph.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
				{ from: 'memory-uuid', to: 'agent-uuid', kind: 'ai_memory', inputIndex: 0 },
				{ from: 'calculator-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'parser-uuid', to: 'agent-uuid', kind: 'ai_outputParser', inputIndex: 0 },
			]);
		});

		it('attaches the sub-nodes of a nested agent to it, and a shared model to both agents', () => {
			const graph = converter.convert(nestedAgentWorkflow);

			expect(graph.nodes).toEqual([
				expect.objectContaining({ id: 'trigger-uuid', type: 'trigger' }),
				{ ...agentNode, actionTargetKinds: ['ai_tool'] },
				attached('model-uuid', 'Chat Model', MODEL),
				{
					...attached('researcher-uuid', 'Researcher', AGENT_TOOL),
					actionTargetKinds: ['ai_tool'],
				},
				attached('search-uuid', 'Search', SEARCH),
			]);
			expect(graph.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
				{ from: 'model-uuid', to: 'researcher-uuid', kind: 'ai_languageModel', inputIndex: 0 },
				{ from: 'researcher-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'search-uuid', to: 'researcher-uuid', kind: 'ai_tool', inputIndex: 0 },
			]);
		});

		it('attaches a tool to the approval node in front of it, in v1 connection order', () => {
			const graph = converter.convert(approvalWorkflow);

			expect(graph.nodes).toEqual([
				expect.objectContaining({ id: 'trigger-uuid', type: 'trigger' }),
				{ ...agentNode, actionTargetKinds: ['ai_tool'] },
				expect.objectContaining({ id: 'respond-uuid', type: 'v1-node' }),
				attached('model-uuid', 'Chat Model', MODEL),
				{ ...attached('approval-uuid', 'Approval', APPROVAL), actionTargetKinds: ['ai_tool'] },
				attached('calculator-uuid', 'Calculator', CALCULATOR),
				attached('search-uuid', 'Search', SEARCH),
			]);
			expect(graph.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
				{ from: 'search-uuid', to: 'approval-uuid', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'approval-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'calculator-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
			]);
		});

		it('drops a disabled tool, and the tools behind a disabled approval node', () => {
			const graph = converter.convert(disabledToolWorkflow);

			expect(graph.nodes).toEqual([
				expect.objectContaining({ id: 'trigger-uuid', type: 'trigger' }),
				agentNode,
				attached('model-uuid', 'Chat Model', MODEL),
			]);
			expect(graph.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
			]);
		});

		it('keeps the v1 connection index as the input index', () => {
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
						subNode('fallback-uuid', 'Fallback Model', MODEL, 200, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
						'Fallback Model': {
							ai_languageModel: [[sub('AI Agent', 'ai_languageModel', 1)]],
						},
					},
				}),
			);

			expect(graph.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
				{ from: 'fallback-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 1 },
			]);
			expect(graph.nodes.find(({ id }) => id === 'agent-uuid')).not.toHaveProperty(
				'actionTargetKinds',
			);

			// Only a tool is limited to one attachment for each pair of nodes.
			const oneModelTwice = converter.convert(
				workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						'Chat Model': {
							ai_languageModel: [
								[sub('AI Agent', 'ai_languageModel', 0), sub('AI Agent', 'ai_languageModel', 1)],
							],
						},
					},
				}),
			);

			expect(oneModelTwice.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 1 },
			]);
		});

		it('drops an attachment into a node that is not in the graph', () => {
			// the Calculator also serves an agent that the trigger does not reach
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						agent('other-uuid', 'Other Agent', 400, 0),
						subNode('calculator-uuid', 'Calculator', CALCULATOR, 300, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						Calculator: attachedTo('ai_tool', 'AI Agent', 'Other Agent'),
					},
				}),
			);

			expect(graph.nodes.map(({ id }) => id)).toEqual([
				'trigger-uuid',
				'agent-uuid',
				'calculator-uuid',
			]);
			expect(graph.attachments).toEqual([
				{ from: 'calculator-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
			]);
		});

		it('drops a sub-node connection out of a node that is not in the workflow', () => {
			// a stale connection keeps the name of a deleted node
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
						'Deleted Tool': attachedTo('ai_tool', 'AI Agent'),
					},
				}),
			);

			expect(graph.nodes.map(({ id }) => id)).toEqual(['trigger-uuid', 'agent-uuid', 'model-uuid']);
			expect(graph.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
			]);
		});

		it.each(['Other Agent', 'undefined'])(
			'drops the sub-nodes of an agent named "%s" that the trigger cannot reach',
			(name) => {
				const graph = converter.convert(
					workflow({
						nodes: [
							trigger,
							agent('agent-uuid', 'AI Agent', 200, 0),
							agent('other-uuid', name, 400, 0),
							subNode('search-uuid', 'Search', SEARCH, 400, 200),
						],
						connections: {
							[trigger.name]: { main: [[main('AI Agent')]] },
							Search: attachedTo('ai_tool', name),
						},
					}),
				);

				expect(graph.nodes.map(({ id }) => id)).toEqual(['trigger-uuid', 'agent-uuid']);
				expect(graph).not.toHaveProperty('attachments');
			},
		);

		it('skips an output slot of a sub-node that v1 stores as null', () => {
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('calculator-uuid', 'Calculator', CALCULATOR, 300, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						Calculator: { ai_tool: [null, [sub('AI Agent', 'ai_tool')]] },
					},
				}),
			);

			expect(graph.attachments).toEqual([
				{ from: 'calculator-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
			]);
		});

		it('keeps no sub-node of an agent that the trigger reaches only through input 1 of a disabled node', () => {
			// ┌───────┐ input 1 ┌──────────┐    ┌────────┐
			// │trigger├────────►│Merge (XX)├───►│AI Agent│
			// └───────┘         └──────────┘    └▲───────┘
			//  Chat Model ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ai_languageModel
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						node('merge-uuid', 'Merge', {
							type: 'n8n-nodes-base.merge',
							typeVersion: 3,
							disabled: true,
							...at(100, 0),
						}),
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('Merge', 1)]] },
						Merge: { main: [[main('AI Agent')]] },
						'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
					},
				}),
			);

			expect(graph.nodes).toEqual([
				expect.objectContaining({ id: 'trigger-uuid', type: 'trigger' }),
				agentNode,
			]);
			expect(graph.edges).toEqual([]);
			expect(graph).not.toHaveProperty('attachments');
			expect(() => validateExecutableGraph(graph)).not.toThrow();
		});

		it('keeps no sub-node of an agent behind a node that the trigger does not reach after the splice', () => {
			// ┌───────┐ input 1 ┌──────────┐    ┌───────┐    ┌────────┐
			// │trigger├────────►│Merge (XX)├───►│Prepare├───►│AI Agent│
			// └───────┘         └──────────┘    └───────┘    └▲───────┘
			//  Chat Model ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ai_languageModel
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						node('merge-uuid', 'Merge', {
							type: 'n8n-nodes-base.merge',
							typeVersion: 3,
							disabled: true,
							...at(100, 0),
						}),
						node('prepare-uuid', 'Prepare', at(150, 0)),
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('Merge', 1)]] },
						Merge: { main: [[main('Prepare')]] },
						Prepare: { main: [[main('AI Agent')]] },
						'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
					},
				}),
			);

			expect(graph.nodes.map(({ id }) => id)).toEqual([
				'trigger-uuid',
				'prepare-uuid',
				'agent-uuid',
			]);
			expect(graph.edges).toEqual([
				{ from: 'prepare-uuid', to: 'agent-uuid', outputIndex: 0, inputIndex: 0 },
			]);
			expect(graph).not.toHaveProperty('attachments');
		});

		it('attaches the sub-nodes of an agent that the trigger reaches through several nodes', () => {
			// ┌───────┐    ┌─────────┐    ┌───────┐    ┌────────┐
			// │trigger├───►│Edit (XX)├───►│Prepare├───►│AI Agent│
			// └───────┘    └─────────┘    └───────┘    └▲───────┘
			//  Chat Model ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘ ai_languageModel
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						node('edit-uuid', 'Edit', { disabled: true, ...at(50, 0) }),
						node('prepare-uuid', 'Prepare', at(100, 0)),
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('Edit')]] },
						Edit: { main: [[main('Prepare')]] },
						Prepare: { main: [[main('AI Agent')]] },
						'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
					},
				}),
			);

			expect(graph.nodes.map(({ id }) => id)).toEqual([
				'trigger-uuid',
				'prepare-uuid',
				'agent-uuid',
				'model-uuid',
			]);
			expect(graph.attachments).toEqual([
				{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
			]);
		});

		it('attaches a sub-node of the trigger itself', () => {
			// ┌────────────┐    ┌────────┐
			// │Chat Trigger├───►│AI Agent│
			// └▲───────────┘    └────────┘
			//  Memory ┄┄┄┄ ai_memory
			const graph = converter.convert(
				workflow({
					nodes: [
						{
							...trigger,
							name: 'Chat Trigger',
							type: '@n8n/n8n-nodes-langchain.chatTrigger',
						},
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('memory-uuid', 'Memory', MEMORY, 0, 200),
					],
					connections: {
						'Chat Trigger': { main: [[main('AI Agent')]] },
						Memory: attachedTo('ai_memory', 'Chat Trigger'),
					},
				}),
			);

			expect(graph.nodes.map(({ id }) => id)).toEqual([
				'trigger-uuid',
				'agent-uuid',
				'memory-uuid',
			]);
			expect(graph.attachments).toEqual([
				{ from: 'memory-uuid', to: 'trigger-uuid', kind: 'ai_memory', inputIndex: 0 },
			]);
		});

		it('collects each sub-node of a cycle of sub-nodes once, and leaves the rejection to the engine', () => {
			//                     ┌────────┐
			// trigger ───────────►│AI Agent│
			//                     └▲───────┘
			//  Researcher ┄┄┄┄┄┄┄┄┄┘ ai_tool
			//    ▲ ┆
			//    ┆ └┄┄► Helper   ai_tool
			//    └┄┄┄┄┄ Helper   ai_tool
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('researcher-uuid', 'Researcher', AGENT_TOOL, 200, 200),
						subNode('helper-uuid', 'Helper', AGENT_TOOL, 200, 400),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						Researcher: attachedTo('ai_tool', 'AI Agent', 'Helper'),
						Helper: attachedTo('ai_tool', 'Researcher'),
					},
				}),
			);

			expect(graph.nodes.map(({ id }) => id)).toEqual([
				'trigger-uuid',
				'agent-uuid',
				'researcher-uuid',
				'helper-uuid',
			]);
			expect(graph.attachments).toEqual([
				{ from: 'researcher-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'researcher-uuid', to: 'helper-uuid', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'helper-uuid', to: 'researcher-uuid', kind: 'ai_tool', inputIndex: 0 },
			]);
			expect(() => validateExecutableGraph(graph)).toThrow('form a cycle of attachments');
		});

		it('keeps no sub-node of a disabled agent in the main flow', () => {
			const graph = converter.convert(
				workflow({
					nodes: [
						trigger,
						{ ...agent('agent-uuid', 'AI Agent', 200, 0), disabled: true },
						node('respond-uuid', 'Respond', at(400, 0)),
						subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						'AI Agent': { main: [[main('Respond')]] },
						'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
					},
				}),
			);

			expect(graph.nodes.map(({ id }) => id)).toEqual(['trigger-uuid', 'respond-uuid']);
			expect(graph).not.toHaveProperty('attachments');
		});

		it('leaves the attachments out of a graph without sub-nodes', () => {
			const graph = converter.convert(
				workflow({
					nodes: [manualTrigger, node('a-uuid', 'A')],
					connections: { [manualTrigger.name]: { main: [[main('A')]] } },
				}),
			);

			expect(graph).not.toHaveProperty('attachments');
			for (const graphNode of graph.nodes) {
				expect(graphNode).not.toHaveProperty('actionTargetKinds');
			}
		});

		describe('node settings of a sub-node', () => {
			const withTool = (extra: Partial<INode>) =>
				workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						{ ...subNode('calculator-uuid', 'Calculator', CALCULATOR, 300, 200), ...extra },
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						Calculator: attachedTo('ai_tool', 'AI Agent'),
					},
				});
			const calculator = (graph: ReturnType<typeof converter.convert>) =>
				graph.nodes.find(({ id }) => id === 'calculator-uuid');

			it.each<{ setting: string; extra: Partial<INode> }>([
				{ setting: 'Retry On Fail', extra: { retryOnFail: true } },
				{ setting: 'Always Output Data', extra: { alwaysOutputData: true } },
				{ setting: 'Execute Once', extra: { executeOnce: true } },
			])('rejects a sub-node with $setting on', ({ setting, extra }) => {
				expect(() => converter.convert(withTool(extra))).toThrow(UnsupportedWorkflowError);
				expect(() => converter.convert(withTool(extra))).toThrow(
					`Node "Calculator" uses ${setting}`,
				);
			});

			it.each<{ onError: INode['onError']; continueOnFail: boolean }>([
				{ onError: 'continueRegularOutput', continueOnFail: true },
				{ onError: 'continueErrorOutput', continueOnFail: false },
				{ onError: 'stopWorkflow', continueOnFail: false },
			])(
				'maps onError=$onError to continueOnFail $continueOnFail',
				({ onError, continueOnFail }) => {
					const graph = converter.convert(withTool({ onError }));

					expect(calculator(graph)?.config).toMatchObject({ continueOnFail });
				},
			);

			it('keeps the credential references of a sub-node in its config', () => {
				const credentials = { openAiApi: { id: 'cred-1', name: 'OpenAI account' } };
				const graph = converter.convert(withTool({ credentials }));

				expect(calculator(graph)?.config).toMatchObject({ credentials });
			});

			it('writes the idempotent flag on a sub-node that the caller reports as idempotent', () => {
				const graph = converter.convert(withTool({}), undefined, {
					isIdempotent: ({ name }) => name === 'Calculator',
				});

				expect(calculator(graph)).toMatchObject({ type: 'attached', idempotent: true });
				expect(graph.nodes.find(({ id }) => id === 'agent-uuid')).not.toHaveProperty('idempotent');
			});
		});

		describe('rejections', () => {
			it('rejects a node that is a sub-node and also in the main flow', () => {
				// ┌───────┐    ┌────────┐
				// │trigger├───►│AI Agent│
				// └───┬───┘    └───▲────┘
				//     │    ┌────┐  ┆ ai_tool
				//     └───►│Tool├┄┄┘
				//          └────┘
				const dualRole = workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('tool-uuid', 'Tool', CALCULATOR, 200, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent'), main('Tool')]] },
						Tool: attachedTo('ai_tool', 'AI Agent'),
					},
				});

				expect(() => converter.convert(dualRole)).toThrow(UnsupportedWorkflowError);
				expect(() => converter.convert(dualRole)).toThrow(
					'Node "Tool" is in the main flow and has a "ai_tool" connection. A node in the main flow cannot also be a sub-node.',
				);

				// Checked as a main-flow node, which refuses an error output that a sub-node may keep.
				const withErrorOutput = workflow({
					...dualRole,
					nodes: dualRole.nodes.map((n) =>
						n.name === 'Tool' ? { ...n, onError: 'continueErrorOutput' as const } : n,
					),
				});
				expect(() => converter.convert(withErrorOutput)).toThrow(
					'Node "Tool" uses onError=continueErrorOutput, which is not supported yet.',
				);
			});

			it('rejects the Call n8n Workflow tool, also behind an approval node or in the main flow', () => {
				const toolWorkflow = (connections: IConnections) =>
					workflow({
						nodes: [
							trigger,
							agent('agent-uuid', 'AI Agent', 200, 0),
							subNode('approval-uuid', 'Approval', APPROVAL, 200, 200),
							subNode(
								'call-uuid',
								'Call Workflow',
								'@n8n/n8n-nodes-langchain.toolWorkflow',
								200,
								400,
							),
						],
						connections: { [trigger.name]: { main: [[main('AI Agent')]] }, ...connections },
					});

				for (const wf of [
					toolWorkflow({ 'Call Workflow': attachedTo('ai_tool', 'AI Agent') }),
					toolWorkflow({
						'Call Workflow': attachedTo('ai_tool', 'Approval'),
						Approval: attachedTo('ai_tool', 'AI Agent'),
					}),
					toolWorkflow({ [trigger.name]: { main: [[main('AI Agent'), main('Call Workflow')]] } }),
				]) {
					expect(() => converter.convert(wf)).toThrow(UnsupportedWorkflowError);
					expect(() => converter.convert(wf)).toThrow(
						'Node "Call Workflow" is a "Call n8n Workflow" tool',
					);
				}
			});

			it('rejects a tool that attaches to the same node more than once', () => {
				const twice = workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('calculator-uuid', 'Calculator', CALCULATOR, 200, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						Calculator: {
							ai_tool: [[sub('AI Agent', 'ai_tool', 0), sub('AI Agent', 'ai_tool', 1)]],
						},
					},
				});

				expect(() => converter.convert(twice)).toThrow(UnsupportedWorkflowError);
				expect(() => converter.convert(twice)).toThrow(
					'Node "Calculator" attaches to "AI Agent" as a tool more than once. A tool can attach to a node only once.',
				);
			});

			it('accepts a tool connection that v1 stores twice, and attaches it once', () => {
				const storedTwice = workflow({
					nodes: [
						trigger,
						agent('agent-uuid', 'AI Agent', 200, 0),
						subNode('calculator-uuid', 'Calculator', CALCULATOR, 200, 200),
					],
					connections: {
						[trigger.name]: { main: [[main('AI Agent')]] },
						Calculator: {
							ai_tool: [[sub('AI Agent', 'ai_tool', 0), sub('AI Agent', 'ai_tool', 0)]],
						},
					},
				});

				expect(converter.convert(storedTwice).attachments).toEqual([
					{ from: 'calculator-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
				]);
			});

			describe('a sub-node connection whose key and type disagree', () => {
				// Stored v1 connections can carry a type that differs from their key.
				// v1 reads a sub-node connection by its type but runs a main connection
				// by its key, so neither choice is faithful.
				const mismatched = (connections: IConnections, extraNodes: INode[] = []) =>
					workflow({
						nodes: [
							trigger,
							agent('agent-uuid', 'AI Agent', 200, 0),
							subNode('model-uuid', 'Chat Model', MODEL, 100, 200),
							subNode('calculator-uuid', 'Calculator', CALCULATOR, 300, 200),
							...extraNodes,
						],
						connections: {
							[trigger.name]: { main: [[main('AI Agent')]] },
							'Chat Model': attachedTo('ai_languageModel', 'AI Agent'),
							...connections,
						},
					});

				it.each([
					[
						'a sub-node type under the main key',
						{ Calculator: { main: [[sub('AI Agent', 'ai_tool')]] } },
						'Node "Calculator" has a connection of type "ai_tool" stored under "main".',
					],
					[
						'the main type under a sub-node key',
						{ Calculator: { ai_tool: [[main('AI Agent')]] } },
						'Node "Calculator" has a connection of type "main" stored under "ai_tool".',
					],
					[
						'a sub-node type under the main key, next to a valid attachment',
						{
							Calculator: {
								ai_tool: [[sub('AI Agent', 'ai_tool')]],
								main: [[sub('AI Agent', 'ai_tool', 1)]],
							},
						},
						'Node "Calculator" has a connection of type "ai_tool" stored under "main".',
					],
					[
						'a sub-node type under the main key, into a sub-node',
						{ Calculator: { main: [[sub('Chat Model', 'ai_tool')]] } },
						'Node "Calculator" has a connection of type "ai_tool" stored under "main".',
					],
					[
						'a sub-node type under the main key, after a stale one into the same node',
						{
							'Deleted Tool': { main: [[sub('AI Agent', 'ai_tool')]] },
							Calculator: { main: [[sub('AI Agent', 'ai_tool')]] },
						},
						'Node "Calculator" has a connection of type "ai_tool" stored under "main".',
					],
					[
						'a sub-node type under the main key, before a stale one into the same node',
						{
							Calculator: { main: [[sub('AI Agent', 'ai_tool')]] },
							'Deleted Tool': { main: [[sub('AI Agent', 'ai_tool')]] },
						},
						'Node "Calculator" has a connection of type "ai_tool" stored under "main".',
					],
				])('rejects %s, and names the node', (_name, connections, message) => {
					const wf = mismatched(connections);

					expect(() => converter.convert(wf)).toThrow(UnsupportedWorkflowError);
					expect(() => converter.convert(wf)).toThrow(message);
				});

				it('accepts it out of a disabled node, which it drops', () => {
					const graph = converter.convert(
						mismatched({ Search: { main: [[sub('AI Agent', 'ai_tool')]] } }, [
							{ ...subNode('search-uuid', 'Search', SEARCH, 300, 400), disabled: true },
						]),
					);

					expect(graph.nodes.map(({ id }) => id)).toEqual([
						'trigger-uuid',
						'agent-uuid',
						'model-uuid',
					]);
					expect(graph.attachments).toEqual([
						{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
					]);
				});

				it('accepts it out of a node that is not in the workflow', () => {
					// a stale connection keeps the name of a deleted node
					const graph = converter.convert(
						mismatched({ 'Deleted Tool': { main: [[sub('AI Agent', 'ai_tool')]] } }),
					);

					expect(graph.attachments).toEqual([
						{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
					]);
				});

				it.each([
					[
						'a sub-node type under the main key',
						{
							ai_tool: [[sub('AI Agent', 'ai_tool')]],
							main: [[sub('Stranded', 'ai_tool')]],
						},
					],
					[
						'the main type under a sub-node key',
						{ ai_tool: [[sub('AI Agent', 'ai_tool'), main('Stranded')]] },
					],
				])(
					'accepts %s into a node that the trigger does not reach after the splice, and attaches nothing to it',
					(_name, calculatorConnections) => {
						// ┌───────┐ input 1 ┌──────────┐    ┌────────┐
						// │trigger├────────►│Merge (XX)├───►│Stranded│
						// └───┬───┘         └──────────┘    └───▲────┘
						//     │    ┌────────┐                   ┆ key and type disagree
						//     └───►│AI Agent│◄┄┄┄┄┄ Calculator ┄┘
						//          └────────┘ ai_tool
						const graph = converter.convert(
							mismatched(
								{
									[trigger.name]: { main: [[main('Merge', 1), main('AI Agent')]] },
									Merge: { main: [[main('Stranded')]] },
									Calculator: calculatorConnections,
								},
								[
									node('merge-uuid', 'Merge', {
										type: 'n8n-nodes-base.merge',
										typeVersion: 3,
										disabled: true,
										...at(100, 0),
									}),
									agent('stranded-uuid', 'Stranded', 400, 0),
								],
							),
						);

						expect(graph.nodes.map(({ id }) => id)).toContain('stranded-uuid');
						expect(graph.attachments).toEqual([
							{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
							{ from: 'calculator-uuid', to: 'agent-uuid', kind: 'ai_tool', inputIndex: 0 },
						]);
					},
				);

				it('accepts it into a node that the graph does not keep', () => {
					const graph = converter.convert(
						mismatched({ Calculator: { main: [[sub('Other Agent', 'ai_tool')]] } }, [
							agent('other-uuid', 'Other Agent', 400, 0),
						]),
					);

					expect(graph.nodes.map(({ id }) => id)).toEqual([
						'trigger-uuid',
						'agent-uuid',
						'model-uuid',
					]);
					expect(graph.attachments).toEqual([
						{ from: 'model-uuid', to: 'agent-uuid', kind: 'ai_languageModel', inputIndex: 0 },
					]);
				});
			});

			it('accepts a disabled Call n8n Workflow tool, which it drops', () => {
				const graph = converter.convert(
					workflow({
						nodes: [
							trigger,
							agent('agent-uuid', 'AI Agent', 200, 0),
							{
								...subNode(
									'call-uuid',
									'Call Workflow',
									'@n8n/n8n-nodes-langchain.toolWorkflow',
									200,
									200,
								),
								disabled: true,
							},
						],
						connections: {
							[trigger.name]: { main: [[main('AI Agent')]] },
							'Call Workflow': attachedTo('ai_tool', 'AI Agent'),
						},
					}),
				);

				expect(graph.nodes.map(({ id }) => id)).toEqual(['trigger-uuid', 'agent-uuid']);
			});
		});

		// The engine validates the graph before it runs it, so every graph the
		// converter makes from these workflows must pass.
		it.each([
			['an agent with model, memory, tool and output parser', agentWorkflow],
			['a nested agent', nestedAgentWorkflow],
			['a tool behind an approval node', approvalWorkflow],
			['a disabled tool', disabledToolWorkflow],
		])('makes a graph that the engine accepts from %s', (_name, wf) => {
			expect(() => validateExecutableGraph(converter.convert(wf))).not.toThrow();
		});
	});
});
