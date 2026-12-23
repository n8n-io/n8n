import type {
	StepDetail,
	StepJournalEntryDetail,
	StepProgressDetail,
	StepStatus,
	WorkflowGraph,
} from '@n8n/engine';
import type { ExecutionStatus } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { toV1RunExecutionData, toV1RunsByNodeId } from '../v1-execution-read';

// Trigger ──► Set ──► Tail
const graph: WorkflowGraph = {
	nodes: [
		{ id: 't', name: 'Trigger', type: 'trigger' },
		{ id: 's', name: 'Set', type: 'v1-node' },
		{ id: 'x', name: 'Tail', type: 'v1-node' },
	],
	edges: [
		{ from: 't', to: 's', outputIndex: 0, inputIndex: 0 },
		{ from: 's', to: 'x', outputIndex: 0, inputIndex: 0 },
	],
};

const step = (overrides: Partial<StepDetail> = {}): StepDetail => ({
	id: 'step-1',
	nodeId: 't',
	iteration: 0,
	status: 'completed',
	awaitsActions: false,
	outputs: [[{ json: { hello: 'world' } }]],
	outputSources: null,
	error: null,
	createdAt: '2026-08-25T10:00:00.000Z',
	updatedAt: '2026-08-25T10:00:00.250Z',
	...overrides,
});

describe('toV1RunExecutionData', () => {
	it('keys run data by node name, with the step outputs under `main`', () => {
		const data = toV1RunExecutionData(graph, [
			step(),
			step({ id: 'step-2', nodeId: 's', outputs: [[{ json: { n: 1 } }, { json: { n: 2 } }]] }),
		]);

		expect(Object.keys(data.resultData.runData)).toEqual(['Trigger', 'Set']);
		expect(data.resultData.runData.Trigger[0].data).toEqual({
			main: [[{ json: { hello: 'world' } }]],
		});
		expect(data.resultData.runData.Set[0].data).toEqual({
			main: [[{ json: { n: 1 } }, { json: { n: 2 } }]],
		});
	});

	it('reads a step that a data plane older than `outputSources` sent without it', () => {
		const { outputSources: _, ...older } = step();

		const data = toV1RunExecutionData(graph, [older as StepDetail]);

		expect(data.resultData.runData.Trigger[0].data).toEqual({
			main: [[{ json: { hello: 'world' } }]],
		});
	});

	it('reports the run of a node whatever its name is', () => {
		const data = toV1RunExecutionData(
			{ nodes: [{ id: 't', name: '__proto__', type: 'trigger' }], edges: [] },
			[step()],
		);

		const { runData } = data.resultData;
		expect(Object.keys(runData)).toEqual(['__proto__']);
		expect(Object.hasOwn(runData, '__proto__')).toBe(true);
		expect(runData['__proto__']).toHaveLength(1);
		expect(Object.keys(Object.prototype)).toEqual([]);
		// Readers of run data, such as the expression proxy, call its object methods.
		expect(Object.getPrototypeOf(runData)).toBe(Object.prototype);
	});

	it('reports no run data for an execution with no steps', () => {
		const data = toV1RunExecutionData(graph, []);

		expect(data.resultData.runData).toEqual({});
		expect(data.resultData.error).toBeUndefined();
		expect(data.resultData.lastNodeExecuted).toBeUndefined();
	});

	it.each<[StepStatus, ExecutionStatus]>([
		['completed', 'success'],
		['failed', 'error'],
		['running', 'running'],
		['waiting', 'waiting'],
	])('maps step status %j to %j', (status, expected) => {
		const data = toV1RunExecutionData(graph, [step({ status })]);

		expect(data.resultData.runData.Trigger[0].executionStatus).toBe(expected);
	});

	it.each<StepStatus>(['queued', 'skipped', 'cancelled'])(
		'reports no run for a %j step, the way v1 reports a node that did not run',
		(status) => {
			const data = toV1RunExecutionData(graph, [step({ status })]);

			expect(data.resultData.runData).toEqual({});
		},
	);

	it('reports a suspended step, and names it as the last node executed', async () => {
		const data = toV1RunExecutionData(graph, [
			step(),
			step({
				id: 'step-2',
				nodeId: 's',
				status: 'waiting',
				outputs: null,
				updatedAt: '2026-08-25T10:00:01.000Z',
			}),
		]);

		expect(data.resultData.runData.Set[0].executionStatus).toBe('waiting');
		// v1 carries the node's pass-through data here. The step has none until it
		// resumes, and the read path is not given the declaration that holds it.
		expect(data.resultData.runData.Set[0].data).toBeUndefined();
		expect(data.resultData.lastNodeExecuted).toBe('Set');
	});

	it('takes timing from the row timestamps', () => {
		const data = toV1RunExecutionData(graph, [step()]);

		expect(data.resultData.runData.Trigger[0]).toMatchObject({
			startTime: Date.parse('2026-08-25T10:00:00.000Z'),
			executionTime: 250,
		});
	});

	it('clamps a negative duration to zero', () => {
		const data = toV1RunExecutionData(graph, [
			step({ createdAt: '2026-08-25T10:00:01.000Z', updatedAt: '2026-08-25T10:00:00.000Z' }),
		]);

		expect(data.resultData.runData.Trigger[0].executionTime).toBe(0);
	});

	it('numbers `executionIndex` by data plane order, not by iteration', () => {
		const data = toV1RunExecutionData(graph, [
			step(),
			step({ id: 'step-2', nodeId: 's' }),
			step({ id: 'step-3', nodeId: 'x' }),
		]);

		expect(data.resultData.runData.Trigger[0].executionIndex).toBe(0);
		expect(data.resultData.runData.Set[0].executionIndex).toBe(1);
		expect(data.resultData.runData.Tail[0].executionIndex).toBe(2);
	});

	it('rebuilds `source` from the graph edges, and leaves it empty for a trigger', () => {
		const data = toV1RunExecutionData(graph, [step(), step({ id: 'step-2', nodeId: 's' })]);

		expect(data.resultData.runData.Trigger[0].source).toEqual([]);
		expect(data.resultData.runData.Set[0].source).toEqual([
			{ previousNode: 'Trigger', previousNodeOutput: 0 },
		]);
	});

	it('pads an unfilled input slot with null', () => {
		const merge: WorkflowGraph = {
			nodes: [
				{ id: 't', name: 'Trigger', type: 'trigger' },
				{ id: 'm', name: 'Merge', type: 'v1-node' },
			],
			// Only the second input is connected.
			edges: [{ from: 't', to: 'm', outputIndex: 0, inputIndex: 1 }],
		};

		const data = toV1RunExecutionData(merge, [step({ nodeId: 'm' })]);

		expect(data.resultData.runData.Merge[0].source).toEqual([
			null,
			{ previousNode: 'Trigger', previousNodeOutput: 0 },
		]);
	});

	it('drops a step whose node is no longer in the graph', () => {
		const data = toV1RunExecutionData(graph, [step({ nodeId: 'gone' })]);

		expect(data.resultData.runData).toEqual({});
	});

	it('reports a failed step as the execution error and the last node executed', () => {
		const data = toV1RunExecutionData(graph, [
			step(),
			step({
				id: 'step-2',
				nodeId: 's',
				status: 'failed',
				outputs: null,
				error: { name: 'NodeOperationError', message: 'Boom', stack: 'at somewhere' },
			}),
		]);

		const task = data.resultData.runData.Set[0];
		expect(task.data).toBeUndefined();
		expect(task.error).toMatchObject({ name: 'NodeOperationError', message: 'Boom' });
		expect(data.resultData.error).toBe(task.error);
		expect(data.resultData.lastNodeExecuted).toBe('Set');
	});

	it('rebuilds the structured error the editor renders from the step details', () => {
		const data = toV1RunExecutionData(graph, [
			step({
				id: 'step-2',
				nodeId: 's',
				status: 'failed',
				outputs: null,
				error: {
					name: 'NodeApiError',
					message: 'Too many requests',
					details: {
						description: 'Wait and try again',
						httpCode: '429',
						context: { itemIndex: 3 },
					},
				},
			}),
		]);

		expect(data.resultData.runData.Set[0].error).toMatchObject({
			name: 'NodeApiError',
			message: 'Too many requests',
			description: 'Wait and try again',
			context: { itemIndex: 3 },
		});
	});

	it('reports the last step as the last node executed when nothing failed', () => {
		const data = toV1RunExecutionData(graph, [step(), step({ id: 'step-2', nodeId: 's' })]);

		expect(data.resultData.error).toBeUndefined();
		expect(data.resultData.lastNodeExecuted).toBe('Set');
	});

	it('fills a gap in the iteration sequence rather than leaving a hole', () => {
		const data = toV1RunExecutionData(graph, [
			step({ nodeId: 's', iteration: 0 }),
			step({ id: 'step-3', nodeId: 's', iteration: 2 }),
		]);

		const runs = data.resultData.runData.Set;
		expect(runs).toHaveLength(3);
		expect(runs[1]).toEqual({
			startTime: 0,
			executionTime: 0,
			executionIndex: 1,
			source: [],
			data: { main: [[]] },
		});
		expect(runs[2].data).toEqual({ main: [[{ json: { hello: 'world' } }]] });
	});

	it('carries no resume token, since a v2 execution has none', () => {
		expect(toV1RunExecutionData(graph, [step()]).resumeToken).toBe('');
	});

	it('carries no execution data, since a read reports no runtime state', () => {
		expect(toV1RunExecutionData(graph, [step()]).executionData).toBeUndefined();
	});

	it('carries the pin data the run used, so the canvas marks those nodes as pinned', () => {
		const pinData = { Set: [{ json: { pinned: true } }] };

		const data = toV1RunExecutionData(graph, [step()], { pinData });

		expect(data.resultData.pinData).toEqual(pinData);
	});

	it('carries no pin data when the run used none', () => {
		expect(toV1RunExecutionData(graph, [step()]).resultData.pinData).toBeUndefined();
	});

	describe('execution links', () => {
		it('notes the parent execution on the trigger task, as v1 does for a sub-workflow', () => {
			const data = toV1RunExecutionData(graph, [step()], {
				links: { parent: { executionId: 'exec-parent', workflowId: 'wf-parent' } },
			});

			expect(data.resultData.runData.Trigger[0].metadata).toEqual({
				parentExecution: { executionId: 'exec-parent', workflowId: 'wf-parent' },
			});
		});

		it('notes the sub-execution on the step that started it', () => {
			const data = toV1RunExecutionData(graph, [step(), step({ id: 'step-2', nodeId: 's' })], {
				links: {
					subExecutions: [{ stepId: 'step-2', executionId: 'exec-sub', workflowId: 'wf-sub' }],
				},
			});

			expect(data.resultData.runData.Trigger[0].metadata).toBeUndefined();
			expect(data.resultData.runData.Set[0].metadata).toEqual({
				subExecution: { executionId: 'exec-sub', workflowId: 'wf-sub' },
				subExecutionsCount: 1,
			});
		});

		it('ignores a sub-execution whose step is not reported', () => {
			const data = toV1RunExecutionData(graph, [step()], {
				links: {
					subExecutions: [{ stepId: 'step-9', executionId: 'exec-sub', workflowId: 'wf-sub' }],
				},
			});

			expect(data.resultData.runData.Trigger[0].metadata).toBeUndefined();
		});
	});

	describe('a slot that several edges feed', () => {
		// Trigger ──► If ─true──► A ─┐
		//               └false──► B ─┴──► C
		const converging: WorkflowGraph = {
			nodes: [
				{ id: 't', name: 'Trigger', type: 'trigger' },
				{ id: 'i', name: 'If', type: 'v1-node' },
				{ id: 'a', name: 'A', type: 'v1-node' },
				{ id: 'b', name: 'B', type: 'v1-node' },
				{ id: 'c', name: 'C', type: 'v1-node' },
			],
			edges: [
				{ from: 't', to: 'i', outputIndex: 0, inputIndex: 0 },
				{ from: 'i', to: 'a', outputIndex: 0, inputIndex: 0 },
				{ from: 'i', to: 'b', outputIndex: 1, inputIndex: 0 },
				{ from: 'a', to: 'c', outputIndex: 0, inputIndex: 0 },
				{ from: 'b', to: 'c', outputIndex: 0, inputIndex: 0 },
			],
		};
		const at = (id: string, nodeId: string, overrides: Partial<StepDetail> = {}) =>
			step({ id, nodeId, ...overrides });

		it('names the first live edge as the source when the first edge is dead', () => {
			const data = toV1RunExecutionData(converging, [
				at('s-t', 't'),
				at('s-i', 'i', { outputs: [null, [{ json: { n: 2 } }]] }),
				at('s-a', 'a', { status: 'skipped', outputs: null }),
				at('s-b', 'b'),
				at('s-c', 'c'),
			]);

			expect(data.resultData.runData.C[0].source).toEqual([
				{ previousNode: 'B', previousNodeOutput: 0 },
			]);
		});

		it('counts an edge dead when its source completed but left that output empty', () => {
			// Trigger ──► If ─o0──► A ──► C
			//               └─o1─────────► C
			const ifToC: WorkflowGraph = {
				nodes: converging.nodes.filter((node) => node.id !== 'b'),
				edges: [
					{ from: 't', to: 'i', outputIndex: 0, inputIndex: 0 },
					{ from: 'i', to: 'a', outputIndex: 0, inputIndex: 0 },
					{ from: 'i', to: 'c', outputIndex: 1, inputIndex: 0 },
					{ from: 'a', to: 'c', outputIndex: 0, inputIndex: 0 },
				],
			};

			const data = toV1RunExecutionData(ifToC, [
				at('s-t', 't'),
				at('s-i', 'i', { outputs: [[{ json: { n: 1 } }], null] }),
				at('s-a', 'a'),
				at('s-c', 'c'),
			]);

			expect(data.resultData.runData.C[0].source).toEqual([
				{ previousNode: 'A', previousNodeOutput: 0 },
			]);
		});

		it('names the first edge in concatenation order when every edge is live', () => {
			const data = toV1RunExecutionData(converging, [
				at('s-t', 't'),
				at('s-i', 'i', { outputs: [[{ json: { n: 1 } }], [{ json: { n: 2 } }]] }),
				at('s-a', 'a'),
				at('s-b', 'b'),
				at('s-c', 'c'),
			]);

			expect(data.resultData.runData.C[0].source).toEqual([
				{ previousNode: 'A', previousNodeOutput: 0 },
			]);
		});
	});

	describe('a slot that several edges feed, around a loop', () => {
		const pass = (
			id: string,
			nodeId: string,
			iteration: number,
			overrides: Partial<StepDetail> = {},
		) => step({ id, nodeId, iteration, ...overrides });

		it("reads the loop's done edge at the loop's last pass", () => {
			// Trigger ──► Loop ─o1─► Body ─(back)─► Loop
			//    │          └─o0──────────────────────► Done
			//    └──► Side ────────────────────────────► Done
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

			const data = toV1RunExecutionData(afterLoop, [
				pass('s-t', 't', 0),
				pass('s-l0', 'loop', 0, { outputs: [null, [{ json: {} }]] }),
				pass('s-b0', 'body', 0),
				pass('s-l1', 'loop', 1, { outputs: [[{ json: {} }], null] }),
				pass('s-side', 'side', 0),
				pass('s-done', 'done', 0),
			]);

			expect(data.resultData.runData.Done[0].source).toEqual([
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
			const toB = [null, [{ json: {} }]];
			const toA = [[{ json: {} }], null];
			const skipped = { status: 'skipped' as const, outputs: null };

			// B fires on passes 0 and 1, A on pass 2.
			const data = toV1RunExecutionData(bodyJoin, [
				pass('s-t', 't', 0),
				...[0, 1, 2].flatMap((p) => [
					pass(`s-l${p}`, 'loop', p, { outputs: [null, [{ json: {} }]] }),
					pass(`s-i${p}`, 'i', p, { outputs: p === 2 ? toA : toB }),
					pass(`s-a${p}`, 'a', p, p === 2 ? {} : skipped),
					pass(`s-b${p}`, 'b', p, p === 2 ? skipped : {}),
					pass(`s-j${p}`, 'j', p),
				]),
			]);

			expect(data.resultData.runData.Join.map((run) => run.source)).toEqual([
				[{ previousNode: 'B', previousNodeOutput: 0 }],
				[{ previousNode: 'B', previousNodeOutput: 0, previousNodeRun: 1 }],
				[{ previousNode: 'A', previousNodeOutput: 0, previousNodeRun: 2 }],
			]);
		});
	});

	describe('parallel branches', () => {
		// Two branches off the trigger. Row creation order says nothing about
		// which branch settled first.
		const forked: WorkflowGraph = {
			nodes: [
				{ id: 't', name: 'Trigger', type: 'trigger' },
				{ id: 'a', name: 'Slow', type: 'v1-node' },
				{ id: 'b', name: 'Fast', type: 'v1-node' },
			],
			edges: [
				{ from: 't', to: 'a', outputIndex: 0, inputIndex: 0 },
				{ from: 't', to: 'b', outputIndex: 1, inputIndex: 0 },
			],
		};

		it('reports the step that settled last as the last node executed', () => {
			const data = toV1RunExecutionData(forked, [
				// Created first, settled last.
				step({ nodeId: 'a', updatedAt: '2026-08-25T10:00:09.000Z' }),
				step({ id: 'step-2', nodeId: 'b', updatedAt: '2026-08-25T10:00:01.000Z' }),
			]);

			expect(data.resultData.lastNodeExecuted).toBe('Slow');
		});

		it('reports the failure that settled first as the execution error', () => {
			const data = toV1RunExecutionData(forked, [
				step({
					nodeId: 'a',
					status: 'failed',
					outputs: null,
					error: { name: 'NodeOperationError', message: 'Second' },
					updatedAt: '2026-08-25T10:00:09.000Z',
				}),
				step({
					id: 'step-2',
					nodeId: 'b',
					status: 'failed',
					outputs: null,
					error: { name: 'NodeOperationError', message: 'First' },
					updatedAt: '2026-08-25T10:00:01.000Z',
				}),
			]);

			// The first failure is the one that stopped the run.
			expect(data.resultData.error).toMatchObject({ message: 'First' });
			expect(data.resultData.lastNodeExecuted).toBe('Fast');
		});
	});

	describe('loop lineage', () => {
		// Trigger ──► Loop ──o1──► Body ──(back)──► Loop
		//                     └──o0──► Done
		const looped: WorkflowGraph = {
			nodes: [
				{ id: 't', name: 'Trigger', type: 'trigger' },
				{ id: 'loop', name: 'Loop', type: 'batch', config: { batchSize: 1 } },
				{ id: 'body', name: 'Body', type: 'v1-node' },
				{ id: 'done', name: 'Done', type: 'v1-node' },
			],
			edges: [
				{ from: 't', to: 'loop', outputIndex: 0, inputIndex: 0 },
				{ from: 'loop', to: 'body', outputIndex: 1, inputIndex: 0 },
				{ from: 'body', to: 'loop', outputIndex: 0, inputIndex: 0, isBackEdge: true },
				{ from: 'loop', to: 'done', outputIndex: 0, inputIndex: 0 },
			],
		};

		const twoPasses = [
			step({ nodeId: 'loop', iteration: 0, outputs: [null, [{ json: { hello: 'world' } }]] }),
			step({ id: 's2', nodeId: 'body', iteration: 0 }),
			step({
				id: 's3',
				nodeId: 'loop',
				iteration: 1,
				outputs: [null, [{ json: { hello: 'world' } }]],
			}),
			step({ id: 's4', nodeId: 'body', iteration: 1 }),
			step({ id: 's5', nodeId: 'done', iteration: 0 }),
		];

		it('points a loop member at the same pass of its predecessor', () => {
			const data = toV1RunExecutionData(looped, twoPasses);

			expect(data.resultData.runData.Body[0].source).toEqual([
				{ previousNode: 'Loop', previousNodeOutput: 1 },
			]);
			expect(data.resultData.runData.Body[1].source).toEqual([
				{ previousNode: 'Loop', previousNodeOutput: 1, previousNodeRun: 1 },
			]);
		});

		it("points the node after a loop at the loop's last pass", () => {
			const data = toV1RunExecutionData(looped, twoPasses);

			expect(data.resultData.runData.Done[0].source).toEqual([
				{ previousNode: 'Loop', previousNodeOutput: 0, previousNodeRun: 1 },
			]);
		});

		// Trigger ──► Loop ──o1──► Body ──(back)──► Loop
		//     │                       └───o1──► Aside
		//     └────────────────────────────────► Aside
		//
		// `Aside` still runs on a pass where `Body` is skipped, because its other
		// input is live.
		const skippedLastPass: WorkflowGraph = {
			nodes: [
				...looped.nodes.filter((node) => node.id !== 'done'),
				{ id: 'aside', name: 'Aside', type: 'v1-node' },
			],
			edges: [
				...looped.edges.filter((edge) => edge.to !== 'done'),
				{ from: 'body', to: 'aside', outputIndex: 1, inputIndex: 0 },
				{ from: 't', to: 'aside', outputIndex: 0, inputIndex: 1 },
			],
		};

		it('points a node after a loop at the last pass that was reported', () => {
			const data = toV1RunExecutionData(skippedLastPass, [
				step({ nodeId: 'loop', iteration: 0, outputs: [null, [{ json: { hello: 'world' } }]] }),
				step({ id: 's2', nodeId: 'body', iteration: 0 }),
				step({
					id: 's3',
					nodeId: 'loop',
					iteration: 1,
					outputs: [null, [{ json: { hello: 'world' } }]],
				}),
				step({ id: 's4', nodeId: 'body', iteration: 1 }),
				// The last pass of the loop sends what the body returned out of done.
				step({
					id: 's5',
					nodeId: 'loop',
					iteration: 2,
					outputs: [[{ json: { hello: 'world' } }, { json: { hello: 'world' } }], null],
				}),
				// The last pass of the body ran nothing, so it gets no run data.
				step({ id: 's6', nodeId: 'body', iteration: 2, status: 'skipped', outputs: null }),
				step({ id: 's7', nodeId: 'aside', iteration: 0 }),
			]);

			// Pass 2 has no run, so naming it would name a run v1 cannot read.
			expect(data.resultData.runData.Body).toHaveLength(2);
			expect(data.resultData.runData.Aside[0].source[0]).toEqual({
				previousNode: 'Body',
				previousNodeOutput: 1,
				previousNodeRun: 1,
			});
		});

		it('points the loop entry at run 0, since the predecessor ran once', () => {
			const data = toV1RunExecutionData(looped, twoPasses);

			// Both passes read the entry edge: a back edge names a source v1 cannot
			// express, so it is skipped.
			for (const run of data.resultData.runData.Loop) {
				expect(run.source).toEqual([{ previousNode: 'Trigger', previousNodeOutput: 0 }]);
			}
		});
	});

	it('shows no data for a failed step that holds the outputs to continue with', () => {
		const data = toV1RunExecutionData(graph, [
			step(),
			step({
				id: 'step-2',
				nodeId: 's',
				status: 'failed',
				outputs: [[{ json: { passed: 'through' } }]],
				error: { name: 'NodeApiError', message: 'Boom' },
			}),
		]);

		expect(data.resultData.runData.Set[0].data).toBeUndefined();
	});

	it('reports a step the execution went on past as an error, with the data it passed through', () => {
		const data = toV1RunExecutionData(graph, [
			step(),
			step({
				id: 'step-2',
				nodeId: 's',
				status: 'completed',
				outputs: [[{ json: { passed: 'through' } }]],
				error: { name: 'NodeApiError', message: 'Boom' },
			}),
		]);

		const task = data.resultData.runData.Set[0];
		expect(task.executionStatus).toBe('error');
		expect(task.error).toMatchObject({ name: 'NodeApiError', message: 'Boom' });
		expect(task.data).toEqual({ main: [[{ json: { passed: 'through' } }]] });
		// The execution went on, so the step's error is not the execution's.
		expect(data.resultData.error).toBeUndefined();
	});
});

describe('toV1RunsByNodeId', () => {
	const stepProgress = (overrides: Partial<StepProgressDetail> = {}): StepProgressDetail => ({
		id: 'step-1',
		nodeId: 't',
		iteration: 0,
		status: 'completed',
		awaitsActions: false,
		createdAt: '2026-08-25T10:00:00.000Z',
		updatedAt: '2026-08-25T10:00:00.250Z',
		...overrides,
	});

	it('reports a step the execution went on past as an error, as the full read does', () => {
		const runData = toV1RunsByNodeId({
			steps: [stepProgress({ hasError: true })],
			subExecutions: [],
		});

		expect(runData.t[0].executionStatus).toBe('error');
	});

	it('keys the runs by node id, with status and timing and no data', () => {
		const runData = toV1RunsByNodeId({
			steps: [
				stepProgress(),
				stepProgress({ id: 'step-2', nodeId: 's', status: 'running' }),
				stepProgress({ id: 'step-3', nodeId: 'w', status: 'waiting' }),
				stepProgress({ id: 'step-4', nodeId: 'f', status: 'failed' }),
			],
			subExecutions: [],
		});

		expect(runData).toEqual({
			t: [
				{
					startTime: 1787652000000,
					executionTime: 250,
					executionIndex: 0,
					source: [],
					executionStatus: 'success',
				},
			],
			s: [
				{
					startTime: 1787652000000,
					executionTime: 250,
					executionIndex: 1,
					source: [],
					executionStatus: 'running',
				},
			],
			w: [
				{
					startTime: 1787652000000,
					executionTime: 250,
					executionIndex: 2,
					source: [],
					executionStatus: 'waiting',
				},
			],
			f: [
				{
					startTime: 1787652000000,
					executionTime: 250,
					executionIndex: 3,
					source: [],
					executionStatus: 'error',
				},
			],
		});
	});

	it('reports a step that waits for the actions of its round as running, as the full read does', () => {
		const steps = [
			stepProgress(),
			stepProgress({ id: 'step-2', nodeId: 's', status: 'waiting', awaitsActions: true }),
			stepProgress({ id: 'step-3', nodeId: 'x', status: 'waiting', awaitsActions: false }),
		];

		const byNodeId = toV1RunsByNodeId({ steps, subExecutions: [] });
		const byName = toV1RunExecutionData(
			graph,
			steps.map((s) => step(s)),
		).resultData.runData;

		expect(byNodeId.s[0].executionStatus).toBe('running');
		expect(byNodeId.x[0].executionStatus).toBe('waiting');
		expect(Object.values(byName).map((runs) => runs[0].executionStatus)).toEqual([
			'success',
			'running',
			'waiting',
		]);
	});

	it.each<StepStatus>(['queued', 'cancelled', 'skipped'])(
		'reports no run for a %s step, as the full read does',
		(status) => {
			const steps = [stepProgress(), stepProgress({ id: 'step-2', nodeId: 's', status })];

			expect(Object.keys(toV1RunsByNodeId({ steps, subExecutions: [] }))).toEqual(['t']);
			expect(
				Object.keys(
					toV1RunExecutionData(
						graph,
						steps.map((s) => step(s)),
					).resultData.runData,
				),
			).toEqual(['Trigger']);
		},
	);

	it('puts each pass at its iteration and fills a gap, as the full read does', () => {
		const steps = [
			stepProgress(),
			stepProgress({ id: 'step-2', nodeId: 's', iteration: 2 }),
			stepProgress({ id: 'step-3', nodeId: 's', iteration: 0, status: 'failed' }),
		];

		const byNodeId = toV1RunsByNodeId({ steps, subExecutions: [] });
		const byName = toV1RunExecutionData(
			graph,
			steps.map((s) => step({ ...s, outputs: null })),
		).resultData.runData;

		expect(byNodeId.s.map((task) => task.executionStatus)).toEqual(['error', undefined, 'success']);
		expect(byName.Set.map((task) => task.executionStatus)).toEqual(['error', undefined, 'success']);
		expect(byNodeId.s.map((task) => task.executionIndex)).toEqual([2, 1, 1]);
		expect(byName.Set.map((task) => task.executionIndex)).toEqual([2, 1, 1]);
	});

	it('fills the passes before the first reported pass of a node with empty runs', () => {
		const runData = toV1RunsByNodeId({
			steps: [stepProgress({ nodeId: 's', iteration: 1 })],
			subExecutions: [],
		});

		expect(runData.s).toEqual([
			expect.objectContaining({ executionIndex: 0, source: [] }),
			expect.objectContaining({ executionStatus: 'success' }),
		]);
		expect(runData.s[0].executionStatus).toBeUndefined();
	});

	it('reports the run of a node whatever its id is', () => {
		const runData = toV1RunsByNodeId({
			steps: [stepProgress({ nodeId: '__proto__' })],
			subExecutions: [],
		});

		expect(Object.keys(runData)).toEqual(['__proto__']);
		expect(Object.hasOwn(runData, '__proto__')).toBe(true);
		expect(runData['__proto__']).toHaveLength(1);
		expect(Object.keys(Object.prototype)).toEqual([]);
		expect(Object.getPrototypeOf(runData)).toBe(Object.prototype);
	});

	it('notes a sub-execution on the step that started it', () => {
		const runData = toV1RunsByNodeId({
			steps: [stepProgress(), stepProgress({ id: 'step-2', nodeId: 's', status: 'waiting' })],
			subExecutions: [{ executionId: 'sub-1', workflowId: 'wf-sub', stepId: 'step-2' }],
		});

		expect(runData.t[0]).not.toHaveProperty('metadata');
		expect(runData.s[0].metadata).toEqual({
			subExecution: { executionId: 'sub-1', workflowId: 'wf-sub' },
			subExecutionsCount: 1,
		});
	});
});

describe('toV1RunExecutionData with an agent step', () => {
	// Trigger ──► AI Agent, with the tool "Calculator" and the chat model "Model" as sub-nodes.
	const agentGraph: WorkflowGraph = {
		nodes: [
			{ id: 't', name: 'Trigger', type: 'trigger' },
			{ id: 'a', name: 'AI Agent', type: 'v1-node' },
		],
		edges: [{ from: 't', to: 'a', outputIndex: 0, inputIndex: 0 }],
	};

	const at = (ms: number) => new Date(Date.parse('2026-08-25T10:00:00.000Z') + ms).toISOString();

	const trigger = step({ id: 'trigger', createdAt: at(0), updatedAt: at(10) });
	const agent = (overrides: Partial<StepDetail> = {}) =>
		step({
			id: 'agent',
			nodeId: 'a',
			kind: 'graph',
			outputs: [[{ json: { output: 'The answer is 5' } }]],
			createdAt: at(20),
			updatedAt: at(900),
			...overrides,
		});

	const toolCall = (callId: string, input: Record<string, number>) => ({
		actionType: 'ExecutionNodeAction',
		id: callId,
		nodeName: 'Calculator',
		type: 'ai_tool',
		input,
		metadata: { itemIndex: 0 },
	});

	const tool = (
		id: string,
		round: number,
		position: number,
		startMs: number,
		overrides: Partial<StepDetail> = {},
	) =>
		step({
			id,
			nodeId: 'calc',
			kind: 'spawned',
			declaringStepId: 'agent',
			round,
			position,
			actionContext: toolCall(`call-${id}`, { a: position, b: round }),
			outputs: [[{ json: { response: String(position + round) } }]],
			createdAt: at(startMs),
			updatedAt: at(startMs + 50),
			...overrides,
		});

	const modelCall = (
		id: string,
		round: number,
		startMs: number,
		overrides: Record<string, unknown> = {},
		attempt = 1,
	): StepJournalEntryDetail => ({
		id,
		stepId: 'agent',
		attempt,
		round,
		payload: {
			type: 'sub-node-run',
			node: 'Model',
			parentNode: 'AI Agent',
			connectionType: 'ai_languageModel',
			startTime: Date.parse(at(startMs)),
			executionTime: 40,
			status: 'success',
			output: [[{ json: { tokenUsage: { totalTokens: 10 } } }]],
			...overrides,
		},
		createdAt: at(startMs + 40),
	});

	// Round 0: the model asks for two parallel tool calls. Round 1: one more call.
	// Round 2: the model gives the answer.
	const twoRoundSteps = [
		trigger,
		agent(),
		tool('tool-0-0', 0, 0, 100),
		tool('tool-0-1', 0, 1, 100),
		tool('tool-1-0', 1, 0, 300),
	];
	const twoRoundJournal = [
		modelCall('j1', 0, 30),
		modelCall('j2', 1, 200),
		modelCall('j3', 2, 400),
	];

	it('reports each tool call as a run of the tool, under the agent run, with the tool arguments as input', () => {
		const { runData } = toV1RunExecutionData(agentGraph, twoRoundSteps, {
			journal: twoRoundJournal,
		}).resultData;

		expect(runData.Calculator).toHaveLength(3);
		expect(runData.Calculator[0]).toMatchObject({
			executionStatus: 'success',
			source: [{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 }],
			inputOverride: { ai_tool: [[{ json: { a: 0, b: 0 } }]] },
			data: { ai_tool: [[{ json: { response: '0' } }]] },
			startTime: Date.parse(at(100)),
			executionTime: 50,
		});
		expect(runData.Calculator.map((run) => run.inputOverride?.ai_tool?.[0]?.[0]?.json)).toEqual([
			{ a: 0, b: 0 },
			{ a: 1, b: 0 },
			{ a: 0, b: 1 },
		]);
	});

	it('reports each chat model call of the journal as a run of the model, with its token usage', () => {
		const { runData } = toV1RunExecutionData(agentGraph, twoRoundSteps, {
			journal: twoRoundJournal,
		}).resultData;

		expect(runData.Model).toHaveLength(3);
		expect(runData.Model[0]).toEqual({
			executionStatus: 'success',
			executionIndex: expect.any(Number),
			source: [{ previousNode: 'AI Agent', previousNodeRun: 0 }],
			data: { ai_languageModel: [[{ json: { tokenUsage: { totalTokens: 10 } } }]] },
			startTime: Date.parse(at(30)),
			executionTime: 40,
		});
	});

	it('orders the sub-node runs by start time after the graph runs, and keeps one run for the agent', () => {
		const { runData, lastNodeExecuted } = toV1RunExecutionData(agentGraph, twoRoundSteps, {
			journal: twoRoundJournal,
		}).resultData;

		expect(runData['AI Agent']).toHaveLength(1);
		const order = Object.entries(runData)
			.flatMap(([name, tasks]) => tasks.map((task) => [task.executionIndex, name] as const))
			.sort(([a], [b]) => a - b)
			.map(([, name]) => name);
		expect(order).toEqual([
			'Trigger',
			'AI Agent',
			'Model',
			'Calculator',
			'Calculator',
			'Model',
			'Calculator',
			'Model',
		]);
		expect(lastNodeExecuted).toBe('AI Agent');
	});

	it('reports only the chat model calls of the latest attempt of a retried round', () => {
		const failedCall = modelCall(
			'j0',
			0,
			25,
			{
				status: 'error',
				output: undefined,
				error: { name: 'NodeApiError', message: 'Rate limit', details: null },
			},
			1,
		);

		const { runData, error } = toV1RunExecutionData(agentGraph, twoRoundSteps, {
			journal: [failedCall, ...twoRoundJournal.map((entry) => ({ ...entry, attempt: 2 }))],
		}).resultData;

		expect(runData.Model.map((run) => run.startTime)).toEqual(
			[30, 200, 400].map((ms) => Date.parse(at(ms))),
		);
		expect(runData.Model.every((run) => run.executionStatus === 'success')).toBe(true);
		expect(error).toBeUndefined();
	});

	it('keeps the chat model calls of earlier rounds when a later round is retried', () => {
		const [round0, round1, round2] = twoRoundJournal;
		const failedRound1 = modelCall('j2-failed', 1, 150, {
			status: 'error',
			output: undefined,
			error: { name: 'NodeApiError', message: 'Rate limit', details: null },
		});

		const { runData } = toV1RunExecutionData(agentGraph, twoRoundSteps, {
			journal: [round0, failedRound1, { ...round1, attempt: 2 }, { ...round2, attempt: 2 }],
		}).resultData;

		expect(runData.Model.map((run) => run.startTime)).toEqual(
			[30, 200, 400].map((ms) => Date.parse(at(ms))),
		);
	});

	it('reports a tool behind an approval node under the last run of the approval node, as engine v1 does', () => {
		const approval = tool('approval', 0, 0, 100, {
			actionContext: { ...toolCall('call-approval', {}), nodeName: 'Approval' },
		});
		const gated = tool('gated', 1, 0, 300, {
			actionContext: {
				...toolCall('call-gated', { a: 1, b: 2 }),
				metadata: { itemIndex: 0, parentNodeName: 'Approval' },
			},
		});

		const { runData } = toV1RunExecutionData(agentGraph, [
			trigger,
			agent(),
			approval,
			gated,
		]).resultData;

		expect(runData.Approval[0].source).toEqual([
			{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 },
		]);
		expect(runData.Calculator[0].source).toEqual([
			{ previousNode: 'Approval', previousNodeOutput: 0, previousNodeRun: 0 },
		]);
	});

	it('reports the tool calls and model calls of an agent that runs as a tool under its run', () => {
		const research = (id: string, startMs: number) =>
			tool(id, 0, 0, startMs, {
				actionContext: { ...toolCall(`call-${id}`, {}), nodeName: 'Research Agent' },
				updatedAt: at(startMs + 80),
			});
		const wiki = (id: string, declaringStepId: string, startMs: number) =>
			tool(id, 0, 0, startMs, {
				declaringStepId,
				actionContext: { ...toolCall(`call-${id}`, {}), nodeName: 'Wiki' },
			});
		const researchModelCall = (id: string, stepId: string, startMs: number) => ({
			...modelCall(id, 0, startMs, { node: 'Research Model', parentNode: 'Research Agent' }),
			stepId,
		});

		const { runData } = toV1RunExecutionData(
			agentGraph,
			[
				trigger,
				agent(),
				research('research-1', 100),
				research('research-2', 200),
				wiki('wiki-1', 'research-1', 120),
				wiki('wiki-2', 'research-2', 220),
			],
			{
				journal: [
					researchModelCall('j1', 'research-1', 110),
					researchModelCall('j2', 'research-2', 210),
				],
			},
		).resultData;

		expect(runData['Research Agent'].map((run) => run.source)).toEqual([
			[{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 }],
			[{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 }],
		]);
		expect(runData.Wiki.map((run) => run.source)).toEqual([
			[{ previousNode: 'Research Agent', previousNodeOutput: 0, previousNodeRun: 0 }],
			[{ previousNode: 'Research Agent', previousNodeOutput: 0, previousNodeRun: 1 }],
		]);
		expect(runData['Research Model'].map((run) => run.source)).toEqual([
			[{ previousNode: 'Research Agent', previousNodeRun: 0 }],
			[{ previousNode: 'Research Agent', previousNodeRun: 1 }],
		]);
	});

	it('does not report the calls of an agent that runs as a tool when its tool step is not reported', () => {
		const research = tool('research', 0, 0, 100, {
			status: 'queued',
			outputs: null,
			actionContext: { ...toolCall('call-research', {}), nodeName: 'Research Agent' },
		});
		const wiki = tool('wiki', 0, 0, 120, {
			declaringStepId: 'research',
			actionContext: { ...toolCall('call-wiki', {}), nodeName: 'Wiki' },
		});

		const { runData } = toV1RunExecutionData(agentGraph, [
			trigger,
			agent(),
			research,
			wiki,
		]).resultData;

		expect(runData.Wiki).toBeUndefined();
	});

	it('reports the agent run at its loop pass as the source of the calls it made in that pass', () => {
		const { runData } = toV1RunExecutionData(
			agentGraph,
			[trigger, agent({ iteration: 1 }), tool('tool-0-0', 0, 0, 100)],
			{ journal: [modelCall('j1', 0, 30)] },
		).resultData;

		expect(runData.Calculator[0].source).toEqual([
			{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 1 },
		]);
		expect(runData.Model[0].source).toEqual([{ previousNode: 'AI Agent', previousNodeRun: 1 }]);
	});

	it('names the agent as the node that ended the execution when it failed with the error of a failed tool', () => {
		const toolError = { name: 'NodeOperationError', message: 'Division by zero', details: null };

		const { runData, error, lastNodeExecuted } = toV1RunExecutionData(agentGraph, [
			trigger,
			agent({ status: 'failed', outputs: null, error: toolError, updatedAt: at(500) }),
			tool('tool-0-0', 0, 0, 100, { status: 'failed', outputs: null, error: toolError }),
		]).resultData;

		expect(runData.Calculator[0].executionStatus).toBe('error');
		expect(lastNodeExecuted).toBe('AI Agent');
		expect(error).toMatchObject({ message: 'Division by zero' });
	});

	it('keeps the agent as the last node when a tool failed and the agent went on with the error as the tool result', () => {
		const toolError = { name: 'NodeOperationError', message: 'Division by zero', details: null };

		const { runData, error, lastNodeExecuted } = toV1RunExecutionData(agentGraph, [
			trigger,
			agent(),
			tool('tool-0-0', 0, 0, 100, { status: 'failed', outputs: null, error: toolError }),
		]).resultData;

		expect(runData.Calculator[0].executionStatus).toBe('error');
		expect(error).toBeUndefined();
		expect(lastNodeExecuted).toBe('AI Agent');
	});

	it('names the agent as the node that ended the execution when it went on after a tool failed and then failed for another reason', () => {
		const toolError = { name: 'NodeOperationError', message: 'Division by zero', details: null };
		const modelError = { name: 'NodeApiError', message: 'Rate limit', details: null };

		const { runData, error, lastNodeExecuted } = toV1RunExecutionData(agentGraph, [
			trigger,
			agent({ status: 'failed', outputs: null, error: modelError, updatedAt: at(500) }),
			tool('tool-0-0', 0, 0, 100, { status: 'failed', outputs: null, error: toolError }),
		]).resultData;

		expect(runData.Calculator[0].executionStatus).toBe('error');
		expect(lastNodeExecuted).toBe('AI Agent');
		expect(error).toMatchObject({ message: 'Rate limit' });
	});

	it('does not report a tool call or a model call whose agent step is not reported', () => {
		const { runData } = toV1RunExecutionData(
			agentGraph,
			[trigger, agent({ status: 'queued' }), tool('tool-0-0', 0, 0, 100)],
			{ journal: [modelCall('j1', 0, 30)] },
		).resultData;

		expect(Object.keys(runData)).toEqual(['Trigger']);
	});

	it('does not report a tool step that is still queued', () => {
		const { runData } = toV1RunExecutionData(agentGraph, [
			trigger,
			agent({ status: 'waiting' }),
			tool('tool-0-0', 0, 0, 100, { status: 'queued', outputs: null }),
		]).resultData;

		expect(runData.Calculator).toBeUndefined();
	});

	it('notes a sub-execution of a tool on the run of the tool', () => {
		const { runData } = toV1RunExecutionData(
			agentGraph,
			[trigger, agent(), tool('tool-0-0', 0, 0, 100)],
			{
				links: {
					subExecutions: [{ stepId: 'tool-0-0', executionId: 'sub-1', workflowId: 'wf-sub' }],
				},
			},
		).resultData;

		expect(runData.Calculator[0].metadata).toEqual({
			subExecution: { executionId: 'sub-1', workflowId: 'wf-sub' },
			subExecutionsCount: 1,
		});
	});

	it('ignores a journal entry that is not a sub-node run', () => {
		const { runData } = toV1RunExecutionData(agentGraph, [trigger, agent()], {
			journal: [
				{
					id: 'j1',
					stepId: 'agent',
					attempt: 1,
					round: 0,
					payload: { type: 'other' },
					createdAt: at(30),
				},
			],
		}).resultData;

		expect(Object.keys(runData)).toEqual(['Trigger', 'AI Agent']);
	});
});
