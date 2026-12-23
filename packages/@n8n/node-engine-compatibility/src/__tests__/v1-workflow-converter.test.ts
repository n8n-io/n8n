import { validateExecutableGraph } from '@n8n/engine';
import type { WorkflowGraph } from '@n8n/engine';
import type {
	IConnection,
	IConnections,
	INode,
	INodeConnections,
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
import type { SubNode, V1NodeStepConfig } from '../types';
import { V1WorkflowConverter } from '../v1-workflow-converter';
import type { ConvertOptions } from '../v1-workflow-converter';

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
				// The engine goes on past the failure of the node's only run.
				retryPolicy: { retryOn: 'any-error', stopAfter: { attempts: 1 }, onExhausted: 'continue' },
			});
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

			it('puts a retry policy for every error on the graph node, with the v1 defaults', () => {
				expect(convert({ retryOnFail: true })?.retryPolicy).toEqual({
					retryOn: 'any-error',
					stopAfter: { attempts: 3 },
					initialDelayMs: 1000,
				});
			});

			it('clamps the tries to 2..5 and the wait to 0..5000 ms, as v1 does', () => {
				expect(
					convert({ retryOnFail: true, maxTries: 1, waitBetweenTries: -1 })?.retryPolicy,
				).toMatchObject({ stopAfter: { attempts: 2 }, initialDelayMs: 0 });
				expect(
					convert({ retryOnFail: true, maxTries: 10, waitBetweenTries: 9000 })?.retryPolicy,
				).toMatchObject({ stopAfter: { attempts: 5 }, initialDelayMs: 5000 });
			});

			it('rounds a fractional number of tries up, as v1 runs it', () => {
				expect(convert({ retryOnFail: true, maxTries: 2.5 })?.retryPolicy).toMatchObject({
					stopAfter: { attempts: 3 },
				});
			});

			it.each([
				['continueOnFail', { continueOnFail: true }],
				['On Error "Continue"', { onError: 'continueRegularOutput' as const }],
			])('goes on past the failure of the last try with %s', (_, settings) => {
				expect(convert({ retryOnFail: true, ...settings })?.retryPolicy).toEqual({
					retryOn: 'any-error',
					stopAfter: { attempts: 3 },
					initialDelayMs: 1000,
					onExhausted: 'continue',
				});
			});

			it('puts no retry policy on a node that does not retry', () => {
				expect(convert({ retryOnFail: false, maxTries: 4 })).not.toHaveProperty('retryPolicy');
			});
		});

		it.each([
			['continueOnFail', { continueOnFail: true }],
			['On Error "Continue"', { onError: 'continueRegularOutput' as const }],
		])('goes on past the failure of a node with %s', (_, settings) => {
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
							parameters: {},
							...settings,
						},
					],
					connections: { 'When clicking Execute': { main: [[main('Edit Fields')]] } },
				}),
			);

			expect(graph.nodes.find((node) => node.id === 'set-uuid')?.retryPolicy).toEqual({
				retryOn: 'any-error',
				stopAfter: { attempts: 1 },
				onExhausted: 'continue',
			});
		});

		it('gives a node that stops on failure no retry policy', () => {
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
							parameters: {},
						},
					],
					connections: { 'When clicking Execute': { main: [[main('Edit Fields')]] } },
				}),
			);

			expect(graph.nodes.find((node) => node.id === 'set-uuid')).not.toHaveProperty('retryPolicy');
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

		it('keeps Execute Once in the config only when it is on', () => {
			const convert = (executeOnce?: boolean) =>
				converter
					.convert(
						workflow({
							nodes: [manualTrigger, node('noop-uuid', 'No Operation', { executeOnce })],
							connections: { 'When clicking Execute': { main: [[main('No Operation')]] } },
						}),
					)
					.nodes.find((n) => n.id === 'noop-uuid')?.config;

			expect(convert(true)).toMatchObject({ executeOnce: true });
			expect(convert(false)).not.toHaveProperty('executeOnce');
			expect(convert(undefined)).not.toHaveProperty('executeOnce');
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

		it('rejects a Split In Batches node with Execute Once on, which the engine runs itself', () => {
			const loop = node('loop-uuid', 'Loop', {
				type: 'n8n-nodes-base.splitInBatches',
				typeVersion: 3,
				executeOnce: true,
			});
			expect(() =>
				converter.convert(
					workflow({
						nodes: [manualTrigger, loop],
						connections: { 'When clicking Execute': { main: [[main('Loop')]] } },
					}),
				),
			).toThrow('Split In Batches node with Execute Once');
		});

		it('rejects a Split In Batches node with Retry On Fail on, which the engine runs itself', () => {
			const loop = node('loop-uuid', 'Loop', {
				type: 'n8n-nodes-base.splitInBatches',
				typeVersion: 3,
				retryOnFail: true,
			});
			expect(() =>
				converter.convert(
					workflow({
						nodes: [manualTrigger, loop],
						connections: { 'When clicking Execute': { main: [[main('Loop')]] } },
					}),
				),
			).toThrow('Split In Batches node with Retry On Fail');
		});

		it('accepts a node with the execution settings explicitly off', () => {
			expect(convertNoOp({ retryOnFail: false, executeOnce: false })).not.toThrow();
		});

		it('ignores the execution settings of the fired trigger', () => {
			expect(() =>
				converter.convert(
					workflow({
						nodes: [
							{ ...manualTrigger, retryOnFail: true, executeOnce: true },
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

	describe('AI sub-nodes', () => {
		const langchain = (type: string) => `@n8n/n8n-nodes-langchain.${type}`;

		const subNode = (
			name: string,
			type: string,
			x: number,
			y: number,
			extra: Partial<INode> = {},
		) =>
			node(`${name.toLowerCase().replaceAll(' ', '-')}-uuid`, name, {
				type,
				position: [x, y],
				...extra,
			});

		const to = (target: INode, type: NodeConnectionType, index = 0): IConnection => ({
			node: target.name,
			type,
			index,
		});
		const into = (target: INode, type: NodeConnectionType): INodeConnections => ({
			[type]: [[to(target, type)]],
		});

		const baseConfig = (source: INode): V1NodeStepConfig => ({
			nodeType: source.type,
			typeVersion: 1,
			parameters: {},
			continueOnFail: false,
		});

		const entry = (
			source: INode,
			connectionType: NodeConnectionType,
			{ connectionIndex = 0, subNodes }: { connectionIndex?: number; subNodes?: SubNode[] } = {},
		): SubNode => ({
			id: source.id,
			name: source.name,
			connectionType,
			connectionIndex,
			config: {
				...baseConfig(source),
				continueOnFail: false,
				...(subNodes && { subNodes }),
			},
		});

		const idsOf = (graph: WorkflowGraph) => graph.nodes.map(({ id }) => id);
		const configOf = (graph: WorkflowGraph, name: string) =>
			graph.nodes.find((graphNode) => graphNode.name === name)?.config;

		const change = (
			base: IWorkflowBase,
			nodes: Record<string, Partial<INode>>,
			connections: IConnections = {},
		) =>
			workflow({
				...base,
				nodes: base.nodes.map((n) => ({ ...n, ...nodes[n.name] })),
				connections: { ...base.connections, ...connections },
			});

		const agent = subNode('AI Agent', langchain('agent'), 200, 0);
		const respond = subNode('Respond', 'n8n-nodes-base.respondToWebhook', 400, 0);
		const chatModel = subNode('Chat Model', langchain('lmChatOpenAi'), 100, 200);
		const memory = subNode('Memory', langchain('memoryBufferWindow'), 200, 200);
		const calculator = subNode('Calculator', langchain('toolCalculator'), 300, 200);
		const parser = subNode('Output Parser', langchain('outputParserStructured'), 400, 200);

		const mainFlow = {
			[manualTrigger.name]: { main: [[main(agent.name)]] },
			[agent.name]: { main: [[main(respond.name)]] },
		};
		const mainEdges = [
			{ from: manualTrigger.id, to: agent.id, outputIndex: 0, inputIndex: 0 },
			{ from: agent.id, to: respond.id, outputIndex: 0, inputIndex: 0 },
		];

		//  ┌───────┐   ┌────────┐   ┌───────┐
		//  │trigger├──►│AI Agent├──►│Respond│
		//  └───────┘   └─▲─▲─▲─▲┘   └───────┘
		//   Chat Model ──┘ │ │ └── Output Parser
		//       Memory ────┘ └──── Calculator
		const agentWithAllKinds = workflow({
			nodes: [manualTrigger, agent, respond, chatModel, memory, calculator, parser],
			connections: {
				...mainFlow,
				[chatModel.name]: into(agent, 'ai_languageModel'),
				[memory.name]: into(agent, 'ai_memory'),
				[calculator.name]: into(agent, 'ai_tool'),
				[parser.name]: into(agent, 'ai_outputParser'),
			},
		});

		// AI Agent ◄─ai_tool── Research Agent ◄─┬─ai_languageModel── Research Model
		//                                       └─ai_tool─────────── Research Tool
		const researchAgent = subNode('Research Agent', langchain('agentTool'), 300, 200);
		const researchModel = subNode('Research Model', langchain('lmChatOpenAi'), 200, 400);
		const researchTool = subNode('Research Tool', langchain('toolWikipedia'), 400, 400);
		const nestedAgent = (researchAgentExtra: Partial<INode> = {}) =>
			workflow({
				nodes: [
					manualTrigger,
					agent,
					respond,
					chatModel,
					{ ...researchAgent, ...researchAgentExtra },
					researchModel,
					researchTool,
				],
				connections: {
					...mainFlow,
					[chatModel.name]: into(agent, 'ai_languageModel'),
					[researchAgent.name]: into(agent, 'ai_tool'),
					[researchModel.name]: into(researchAgent, 'ai_languageModel'),
					[researchTool.name]: into(researchAgent, 'ai_tool'),
				},
			});

		// The canvas order (Approval, Search Tool) differs from the connection order.
		const searchTool = subNode('Search Tool', langchain('toolSerpApi'), 300, 200);
		const approval = subNode('Approval', 'n8n-nodes-base.slackHitlTool', 150, 200);
		const gatedTool = subNode('Gated Tool', 'n8n-nodes-base.gmailTool', 150, 400);
		const toolBehindApproval = workflow({
			nodes: [manualTrigger, agent, respond, chatModel, searchTool, approval, gatedTool],
			connections: {
				...mainFlow,
				[chatModel.name]: into(agent, 'ai_languageModel'),
				[searchTool.name]: into(agent, 'ai_tool'),
				[approval.name]: into(agent, 'ai_tool'),
				[gatedTool.name]: into(approval, 'ai_tool'),
			},
		});

		const secondAgent = subNode('Second Agent', langchain('agent'), 400, 0);
		const sharedTool = workflow({
			nodes: [manualTrigger, agent, secondAgent, calculator],
			connections: {
				[manualTrigger.name]: { main: [[main(agent.name)]] },
				[agent.name]: { main: [[main(secondAgent.name)]] },
				[calculator.name]: { ai_tool: [[to(agent, 'ai_tool'), to(secondAgent, 'ai_tool')]] },
			},
		});

		// AI Agent ◄─ai_tool─┬─ Tool A ◄─ai_languageModel─┬─ Research Model
		//                    └─ Tool B ◄─ai_languageModel─┘
		const toolA = subNode('Tool A', langchain('agentTool'), 0, 200);
		const toolB = subNode('Tool B', langchain('agentTool'), 100, 200);
		const sharedModel = workflow({
			nodes: [manualTrigger, agent, toolA, toolB, researchModel],
			connections: {
				[manualTrigger.name]: { main: [[main(agent.name)]] },
				[toolA.name]: into(agent, 'ai_tool'),
				[toolB.name]: into(agent, 'ai_tool'),
				[researchModel.name]: {
					ai_languageModel: [[to(toolA, 'ai_languageModel'), to(toolB, 'ai_languageModel')]],
				},
			},
		});

		const disabledTool = workflow({
			nodes: [manualTrigger, agent, respond, chatModel, { ...calculator, disabled: true }],
			connections: {
				...mainFlow,
				[chatModel.name]: into(agent, 'ai_languageModel'),
				[calculator.name]: into(agent, 'ai_tool'),
			},
		});
		const disabledCases: Array<[string, IWorkflowBase]> = [
			['a disabled tool', disabledTool],
			['a disabled agent tool and the sub-nodes below it', nestedAgent({ disabled: true })],
			[
				'a disabled Call n8n Workflow tool',
				change(disabledTool, { [calculator.name]: { type: langchain('toolWorkflow') } }),
			],
		];

		const chatTrigger = subNode('Chat Trigger', langchain('chatTrigger'), 0, 0);
		const rootCases: Array<
			[string, IWorkflowBase, string, ConvertOptions, string[], WorkflowGraph['edges']]
		> = [
			[
				'the fired trigger',
				workflow({
					nodes: [chatTrigger, agent, memory, calculator],
					connections: {
						[chatTrigger.name]: { main: [[main(agent.name)]] },
						[memory.name]: into(chatTrigger, 'ai_memory'),
						[calculator.name]: into(chatTrigger, 'ai_tool'),
					},
				}),
				chatTrigger.name,
				{},
				[chatTrigger.id, agent.id],
				[{ from: chatTrigger.id, to: agent.id, outputIndex: 0, inputIndex: 0 }],
			],
			[
				'a non-trigger root',
				agentWithAllKinds,
				agent.name,
				{ allowNonTriggerRoot: true },
				[agent.id, respond.id],
				[mainEdges[1]],
			],
		];

		const withSettings = (target: INode, settings: Partial<INode>) =>
			change(agentWithAllKinds, { [target.name]: settings });
		const disabledAgent = withSettings(agent, { disabled: true });
		const errorSettings: Array<[string, Partial<INode>, boolean]> = [
			['onError stopWorkflow', { onError: 'stopWorkflow' }, false],
			['onError continueErrorOutput', { onError: 'continueErrorOutput' }, false],
			['onError continueRegularOutput', { onError: 'continueRegularOutput' }, true],
			['continueOnFail', { continueOnFail: true }, true],
			['no error setting', {}, false],
		];
		const hasErrorSetting = ([, settings]: (typeof errorSettings)[number]) =>
			Object.keys(settings).length > 0;
		const toolErrorSettings = errorSettings.filter((setting) => !hasErrorSetting(setting));
		const toolSettingError = (name: string) =>
			`Sub-node "${name}" has an explicit continueOnFail or onError setting, which is not supported.`;
		const settingsCases = [
			{ target: chatModel, places: 'tree entry', settings: errorSettings },
			{ target: calculator, places: 'tree entry and graph node', settings: toolErrorSettings },
		].flatMap(({ target, places, settings: targetSettings }) =>
			targetSettings.map(([label, settings, continueOnFail]) => ({
				target,
				places,
				label,
				settings,
				continueOnFail,
			})),
		);

		const modelConnectedTo = (...indexes: number[]) =>
			workflow({
				nodes: [manualTrigger, agent, chatModel],
				connections: {
					[manualTrigger.name]: { main: [[main(agent.name)]] },
					[chatModel.name]: {
						ai_languageModel: [indexes.map((index) => to(agent, 'ai_languageModel', index))],
					},
				},
			});

		const modelOnTwoIndexes = modelConnectedTo(0, 1);

		const withMissingSource = change(agentWithAllKinds, {}, { Ghost: into(agent, 'ai_tool') });

		it('keeps a spawnable tool as a graph node without edges and puts every sub-node in the agent tree', () => {
			const graph = converter.convert(agentWithAllKinds);

			expect(graph.nodes.map(({ id, type }) => [id, type])).toEqual([
				[manualTrigger.id, 'trigger'],
				[agent.id, 'v1-node'],
				[respond.id, 'v1-node'],
				[calculator.id, 'v1-node'],
			]);
			expect(graph.edges).toEqual(mainEdges);
			expect(configOf(graph, agent.name)).toHaveProperty('subNodes', [
				entry(chatModel, 'ai_languageModel'),
				entry(memory, 'ai_memory'),
				entry(calculator, 'ai_tool'),
				entry(parser, 'ai_outputParser'),
			]);
			expect(configOf(graph, respond.name)).not.toHaveProperty('subNodes');
		});

		it('puts the sub-tree of a nested agent tool in its tree entry and in its own graph node', () => {
			const graph = converter.convert(nestedAgent());

			const researchSubNodes = [
				entry(researchModel, 'ai_languageModel'),
				entry(researchTool, 'ai_tool'),
			];
			expect(idsOf(graph)).toEqual([
				manualTrigger.id,
				agent.id,
				respond.id,
				researchAgent.id,
				researchTool.id,
			]);
			expect(graph.edges).toEqual(mainEdges);
			expect(configOf(graph, agent.name)).toHaveProperty('subNodes', [
				entry(chatModel, 'ai_languageModel'),
				// TODO: in the future we might not want to expose the subtools of a nested agent. See CET-1424.
				entry(researchAgent, 'ai_tool', { subNodes: researchSubNodes }),
			]);
			expect(configOf(graph, researchAgent.name)).toHaveProperty('subNodes', researchSubNodes);
		});

		it('orders the tree by v1 connection order and nests a tool behind its approval node', () => {
			const graph = converter.convert(toolBehindApproval);

			expect(idsOf(graph)).toEqual([
				manualTrigger.id,
				agent.id,
				respond.id,
				approval.id,
				searchTool.id,
				gatedTool.id,
			]);
			expect(graph.edges).toEqual(mainEdges);
			expect(configOf(graph, agent.name)).toHaveProperty('subNodes', [
				entry(chatModel, 'ai_languageModel'),
				entry(searchTool, 'ai_tool'),
				entry(approval, 'ai_tool', { subNodes: [entry(gatedTool, 'ai_tool')] }),
			]);
		});

		it('keeps a tool that two agents share as one graph node in both trees', () => {
			const graph = converter.convert(sharedTool);

			expect(idsOf(graph)).toEqual([manualTrigger.id, agent.id, secondAgent.id, calculator.id]);
			expect(graph.edges).toEqual([
				{ from: manualTrigger.id, to: agent.id, outputIndex: 0, inputIndex: 0 },
				{ from: agent.id, to: secondAgent.id, outputIndex: 0, inputIndex: 0 },
			]);
			expect(configOf(graph, agent.name)).toHaveProperty('subNodes', [
				entry(calculator, 'ai_tool'),
			]);
			expect(configOf(graph, secondAgent.name)).toHaveProperty('subNodes', [
				entry(calculator, 'ai_tool'),
			]);
		});

		it('puts a chat model that two tools share in the sub-tree of each tool', () => {
			const graph = converter.convert(sharedModel);

			const modelTree = [entry(researchModel, 'ai_languageModel')];
			expect(idsOf(graph)).toEqual([manualTrigger.id, agent.id, toolA.id, toolB.id]);
			expect(graph.edges).toEqual([mainEdges[0]]);
			expect(configOf(graph, agent.name)).toHaveProperty('subNodes', [
				entry(toolA, 'ai_tool', { subNodes: modelTree }),
				entry(toolB, 'ai_tool', { subNodes: modelTree }),
			]);
			expect(configOf(graph, toolA.name)).toHaveProperty('subNodes', modelTree);
			expect(configOf(graph, toolB.name)).toHaveProperty('subNodes', modelTree);
		});

		it.each(disabledCases)('drops %s', (_title, disabledWorkflow) => {
			const graph = converter.convert(disabledWorkflow);

			expect(idsOf(graph)).toEqual([manualTrigger.id, agent.id, respond.id]);
			expect(graph.edges).toEqual(mainEdges);
			expect(configOf(graph, agent.name)).toHaveProperty('subNodes', [
				entry(chatModel, 'ai_languageModel'),
			]);
		});

		it('drops the tools of a disabled agent in the main flow', () => {
			const graph = converter.convert(disabledAgent);

			expect(idsOf(graph)).toEqual([manualTrigger.id, respond.id]);
			expect(graph.edges).toEqual([{ ...mainEdges[0], to: respond.id }]);
		});

		it.each(rootCases)(
			'drops the sub-nodes of %s',
			(_title, input, rootName, options, expectedIds, expectedEdges) => {
				const graph = converter.convert(input, rootName, options);

				expect(idsOf(graph)).toEqual(expectedIds);
				expect(graph.edges).toEqual(expectedEdges);
				for (const graphNode of graph.nodes)
					expect(graphNode.config).not.toHaveProperty('subNodes');
			},
		);

		it('skips a sub-node connection from a node that does not exist', () => {
			expect(converter.convert(withMissingSource)).toEqual(converter.convert(agentWithAllKinds));
		});

		it('marks the root and its spawnable sub-node idempotent when the caller says so', () => {
			const graph = converter.convert(agentWithAllKinds, manualTrigger.name, {
				isIdempotent: ({ name }) => name === agent.name || name === calculator.name,
			});

			expect(graph.nodes.filter((n) => n.idempotent === true).map(({ id }) => id)).toEqual([
				agent.id,
				calculator.id,
			]);
			expect(graph.edges).toEqual(mainEdges);
			expect(configOf(graph, agent.name)).toHaveProperty('subNodes.length', 4);
		});

		describe('execution settings', () => {
			it.each(
				[chatModel, calculator].flatMap((target) => [
					{ target, setting: 'retryOnFail', label: 'Retry On Fail' },
					{ target, setting: 'executeOnce', label: 'Execute Once' },
				]),
			)('refuses sub-node "$target.name" that uses $setting', ({ target, setting, label }) => {
				const convert = () => converter.convert(withSettings(target, { [setting]: true }));

				expect(convert).toThrow(UnsupportedWorkflowError);
				expect(convert).toThrow(`Node "${target.name}" uses ${label}, which is not supported yet.`);
			});

			it('refuses the chat model of a nested agent that uses Retry On Fail', () => {
				const convert = () =>
					converter.convert(change(nestedAgent(), { [researchModel.name]: { retryOnFail: true } }));

				expect(convert).toThrow(UnsupportedWorkflowError);
				expect(convert).toThrow(
					'Node "Research Model" uses Retry On Fail, which is not supported yet.',
				);
			});

			it.each(settingsCases)(
				'sets continueOnFail $continueOnFail for sub-node "$target.name" with $label in its $places',
				({ target, settings, continueOnFail }) => {
					const graph = converter.convert(withSettings(target, settings));

					const expected = {
						...baseConfig(target),
						continueOnFail,
					};
					const tree = (configOf(graph, agent.name) as V1NodeStepConfig).subNodes;
					expect(tree?.find(({ name }) => name === target.name)?.config).toStrictEqual(expected);
					if (target === calculator) expect(configOf(graph, target.name)).toStrictEqual(expected);
				},
			);

			it.each(errorSettings.filter(hasErrorSetting))(
				'refuses a tool with %s',
				(_label, settings) => {
					const convert = () => converter.convert(withSettings(calculator, settings));

					expect(convert).toThrow(UnsupportedWorkflowError);
					expect(convert).toThrow(toolSettingError(calculator.name));
				},
			);

			it('refuses the tool of a nested agent that has an error setting', () => {
				const convert = () =>
					converter.convert(
						change(nestedAgent(), { [researchTool.name]: { continueOnFail: true } }),
					);

				expect(convert).toThrow(toolSettingError(researchTool.name));
			});

			it('sets continueOnFail for a main-flow node with onError continueRegularOutput', () => {
				const graph = converter.convert(
					withSettings(respond, { onError: 'continueRegularOutput' }),
				);

				expect(configOf(graph, respond.name)).toStrictEqual({
					...baseConfig(respond),
					continueOnFail: true,
				});
			});
		});

		it.each([
			['one entry for a duplicate connection', modelConnectedTo(0, 0), [0]],
			['one entry for each input index a sub-node connects to', modelOnTwoIndexes, [0, 1]],
		])('gives %s', (_title, input, expectedIndexes) => {
			const graph = converter.convert(input);

			expect(configOf(graph, agent.name)).toHaveProperty(
				'subNodes',
				expectedIndexes.map((connectionIndex) =>
					entry(chatModel, 'ai_languageModel', { connectionIndex }),
				),
			);
		});

		describe('rejections', () => {
			const calculatorInMainFlow = {
				[manualTrigger.name]: { main: [[main(agent.name), main(calculator.name)]] },
			};
			const calculatorAs = (extra: Partial<INode>) =>
				change(agentWithAllKinds, { [calculator.name]: extra });
			const connectionError = 'has a "ai_tool" connection, which is not supported';

			it.each([
				{
					title: 'a node in the main flow that is also a sub-node of the agent',
					input: change(agentWithAllKinds, {}, calculatorInMainFlow),
					error: UnsupportedConnectionTypeError,
					message: `Node "${calculator.name}" ${connectionError}. A node reached over a "main" connection cannot also be a sub-node.`,
				},
				{
					title: 'a node in the main flow that is also a sub-node and uses Retry On Fail',
					input: change(
						agentWithAllKinds,
						{ [calculator.name]: { retryOnFail: true } },
						calculatorInMainFlow,
					),
					error: UnsupportedConnectionTypeError,
					message: `Node "${calculator.name}" ${connectionError}`,
				},
				{
					title: 'a sub-node that is a trigger',
					input: calculatorAs({ type: 'n8n-nodes-base.scheduleTrigger' }),
					error: UnsupportedWorkflowError,
					message: `Node "${calculator.name}" is a trigger`,
				},
				{
					title: 'a Call n8n Workflow tool',
					input: calculatorAs({ type: langchain('toolWorkflow') }),
					error: UnsupportedWorkflowError,
					message: `Node "${calculator.name}" is a Call n8n Workflow tool`,
				},
				{
					title: 'a Split In Batches node used as a sub-node',
					input: calculatorAs({ type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 }),
					error: UnsupportedWorkflowError,
					message: `Node "${calculator.name}" is a Split In Batches node, so it cannot be a sub-node of "${agent.name}".`,
				},
				{
					title: 'a cycle of sub-node connections',
					input: change(
						nestedAgent(),
						{},
						{
							[researchAgent.name]: {
								ai_tool: [[to(agent, 'ai_tool'), to(researchTool, 'ai_tool')]],
							},
						},
					),
					error: UnsupportedWorkflowError,
					message: `The sub-nodes "${researchAgent.name}", "${researchTool.name}" connect to each other in a cycle`,
				},
				{
					title: 'a sub-node connected to itself',
					input: change(
						nestedAgent(),
						{},
						{
							[researchTool.name]: {
								ai_tool: [[to(researchAgent, 'ai_tool'), to(researchTool, 'ai_tool')]],
							},
						},
					),
					error: UnsupportedWorkflowError,
					message: `The sub-nodes "${researchTool.name}" connect to each other in a cycle`,
				},
				{
					title: 'a sub-node connection whose type differs from its key',
					input: change(
						agentWithAllKinds,
						{},
						{
							[chatModel.name]: { ai_tool: [[to(agent, 'ai_languageModel')]] },
						},
					),
					error: UnsupportedWorkflowError,
					message: `Node "${chatModel.name}" has a "ai_languageModel" connection stored as "ai_tool"`,
				},
			])('rejects $title', ({ input, error, message }) => {
				const convert = () => converter.convert(input, manualTrigger.name);

				expect(convert).toThrow(UnsupportedWorkflowError);
				expect(convert).toThrow(error);
				expect(convert).toThrow(message);
			});
		});

		it.each<[string, IWorkflowBase, string?, ConvertOptions?]>([
			['an agent with every kind of sub-node', agentWithAllKinds],
			['a nested agent', nestedAgent()],
			['a tool behind an approval node', toolBehindApproval],
			['a tool that two agents share', sharedTool],
			['two tools that share a chat model', sharedModel],
			['a sub-node connection from a node that does not exist', withMissingSource],
			['a sub-node on two input indexes', modelOnTwoIndexes],
			['a sub-node on one input index twice and on a second one', modelConnectedTo(0, 0, 1)],
			['a disabled agent in the main flow', disabledAgent],
			...disabledCases,
			...rootCases.map(
				([title, input, rootName, options]): [string, IWorkflowBase, string, ConvertOptions] => [
					`the sub-nodes of ${title}`,
					input,
					rootName,
					options,
				],
			),
			...settingsCases.map(({ target, label, settings }): [string, IWorkflowBase] => [
				`"${target.name}" with ${label}`,
				withSettings(target, settings),
			]),
		])('converts %s into a graph the engine accepts', (_title, input, rootName, options) => {
			expect(() =>
				validateExecutableGraph(converter.convert(input, rootName, options)),
			).not.toThrow();
		});
	});
});
