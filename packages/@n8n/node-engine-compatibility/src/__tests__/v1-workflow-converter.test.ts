import type { IConnection, INode, IWorkflowBase } from 'n8n-workflow';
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
				retry: [{ match: { kind: 'everything' }, afterLastAttempt: 'continue' }],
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

		describe('Retry On Fail', () => {
			const convert = (extra: Partial<INode>) =>
				converter
					.convert(
						workflow({
							nodes: [manualTrigger, node('noop-uuid', 'No Operation', extra)],
							connections: { 'When clicking Execute': { main: [[main('No Operation')]] } },
						}),
					)
					.nodes.find((n) => n.id === 'noop-uuid');

			const everything = { kind: 'everything' };

			it('puts one retry rule for every error on the graph node, with the v1 defaults', () => {
				expect(convert({ retryOnFail: true })?.retry).toEqual([
					{ match: everything, maxAttempts: 3, initialDelayMs: 1000 },
				]);
			});

			it('clamps the tries to 2..5 and the wait to 0..5000 ms, as v1 does', () => {
				expect(convert({ retryOnFail: true, maxTries: 1, waitBetweenTries: -1 })?.retry).toEqual([
					{ match: everything, maxAttempts: 2, initialDelayMs: 0 },
				]);
				expect(convert({ retryOnFail: true, maxTries: 10, waitBetweenTries: 9000 })?.retry).toEqual(
					[{ match: everything, maxAttempts: 5, initialDelayMs: 5000 }],
				);
			});

			it('lets the rule go on past the last failure when the node continues on failure', () => {
				expect(convert({ retryOnFail: true, continueOnFail: true })?.retry).toEqual([
					{ match: everything, maxAttempts: 3, initialDelayMs: 1000, afterLastAttempt: 'continue' },
				]);
				expect(convert({ onError: 'continueRegularOutput' })?.retry).toEqual([
					{ match: everything, afterLastAttempt: 'continue' },
				]);
			});

			it('puts no retry rules on a node that does not retry', () => {
				expect(convert({ retryOnFail: false, maxTries: 4 })).not.toHaveProperty('retry');
				expect(convert({})).not.toHaveProperty('retry');
			});
		});

		it('keeps Always Output Data in the config only when it is on', () => {
			const convert = (alwaysOutputData?: boolean) =>
				converter
					.convert(
						workflow({
							nodes: [manualTrigger, node('noop-uuid', 'No Operation', { alwaysOutputData })],
							connections: { 'When clicking Execute': { main: [[main('No Operation')]] } },
						}),
					)
					.nodes.find((n) => n.id === 'noop-uuid')?.config;

			expect(convert(true)).toMatchObject({ alwaysOutputData: true });
			expect(convert(false)).not.toHaveProperty('alwaysOutputData');
			expect(convert(undefined)).not.toHaveProperty('alwaysOutputData');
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

		it('rejects a node with Execute Once on', () => {
			expect(convertNoOp({ executeOnce: true })).toThrow(UnsupportedWorkflowError);
			expect(convertNoOp({ executeOnce: true })).toThrow('Execute Once');
		});

		it('rejects a Split In Batches node with Always Output Data on, which the engine runs itself', () => {
			const loop = node('loop-uuid', 'Loop', {
				type: 'n8n-nodes-base.splitInBatches',
				typeVersion: 3,
				alwaysOutputData: true,
			});
			expect(() =>
				converter.convert(
					workflow({
						nodes: [manualTrigger, loop],
						connections: { 'When clicking Execute': { main: [[main('Loop')]] } },
					}),
				),
			).toThrow('Split In Batches node with Always Output Data');
		});

		it('accepts a node with Execute Once explicitly off', () => {
			expect(convertNoOp({ executeOnce: false })).not.toThrow();
		});

		it('ignores the execution settings of the fired trigger', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [{ ...manualTrigger, executeOnce: true }, node('noop-uuid', 'No Operation')],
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
});
