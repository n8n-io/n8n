import type { ExecutionStore, StepStore, WorkflowGraph } from '@n8n/engine';
import { describe, expect, it, vi } from 'vitest';

import { createEngineStepDataLoader } from '../engine-step-data-loader';

const graph: WorkflowGraph = {
	nodes: [
		{ id: 't', name: 'Trigger', type: 'trigger' },
		{ id: 'a', name: 'A', type: 'v1-node' },
		{ id: 'b', name: 'B', type: 'v1-node' },
	],
	edges: [
		{ from: 't', to: 'a', outputIndex: 0, inputIndex: 0 },
		{ from: 'a', to: 'b', outputIndex: 0, inputIndex: 0 },
	],
};

const context = {
	executionId: 'exec-1',
	stepId: 'step-b',
	workflowId: 'wf-1',
	mode: 'production',
	iteration: 0,
	callerContext: { hostMode: 'trigger' },
	responseExpectation: { kind: 'none' },
} as const;

describe('createEngineStepDataLoader', () => {
	it('loads the graph and the outputs of every completed step', async () => {
		const executionStore = {
			loadExecution: vi.fn().mockResolvedValue({ id: 'exec-1', graph }),
		} as unknown as ExecutionStore;
		const stepStore = {
			// the trigger's completed step carries its payload as output slot 0, and
			// `a` ran twice, once per pass of a loop
			loadAllGraphSteps: vi.fn().mockResolvedValue([
				{
					nodeId: 't',
					iteration: 0,
					status: 'completed',
					outputs: [{ body: { hello: 'world' } }],
				},
				{ nodeId: 'a', iteration: 0, status: 'completed', outputs: [[{ json: { from: 'a' } }]] },
				{ nodeId: 'a', iteration: 1, status: 'completed', outputs: [[{ json: { from: 'a2' } }]] },
				{ nodeId: 'b', iteration: 0, status: 'running', outputs: null },
			]),
		} as unknown as StepStore;

		const loadStepData = createEngineStepDataLoader(executionStore, stepStore);
		const stepData = await loadStepData(context);

		expect(executionStore.loadExecution).toHaveBeenCalledWith('exec-1');
		expect(stepStore.loadAllGraphSteps).toHaveBeenCalledWith('exec-1');
		expect(stepData.graph).toBe(graph);
		// keyed by iteration, so a loop member's passes stay apart. Incomplete steps
		// are omitted, not mapped to null, so expressions referencing them fail as
		// "hasn't been executed"
		expect(stepData.outputsByNode).toEqual({
			t: { 0: [{ body: { hello: 'world' } }] },
			a: { 0: [[{ json: { from: 'a' } }]], 1: [[{ json: { from: 'a2' } }]] },
		});
	});

	it('keeps the output sources of a node whose id is `__proto__` under its own key', async () => {
		const sources = [
			[{ nodeId: 't', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 }],
			null,
		];
		const executionStore = {
			loadExecution: vi.fn().mockResolvedValue({ id: 'exec-1', graph }),
		} as unknown as ExecutionStore;
		const stepStore = {
			loadAllGraphSteps: vi.fn().mockResolvedValue([
				{
					nodeId: '__proto__',
					iteration: 0,
					status: 'completed',
					outputs: [[{ json: {} }], null],
					outputSources: sources,
				},
			]),
		} as unknown as StepStore;

		const stepData = await createEngineStepDataLoader(executionStore, stepStore)(context);

		expect(Object.keys(stepData.outputSourcesByNode ?? {})).toEqual(['__proto__']);
		expect(
			Object.getOwnPropertyDescriptor(stepData.outputSourcesByNode, '__proto__')?.value,
		).toEqual({ 0: sources });
		expect(Object.prototype).not.toHaveProperty('0');
	});
});
