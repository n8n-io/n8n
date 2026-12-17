import { createTestingPinia } from '@pinia/testing';
import type { INodeExecutionData, IRunData, ISourceData, ITaskData } from 'n8n-workflow';
import { setActivePinia } from 'pinia';

import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import { resolveParameter } from '@/app/composables/useWorkflowHelpers';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';

vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	const { useWorkflowsStore } = await import('@/app/stores/workflows.store');
	return {
		useWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
		useRouteWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
	};
});

const task = (
	items: INodeExecutionData[],
	source: ISourceData[],
	extra: Partial<ITaskData> = {},
): ITaskData => ({
	startTime: 0,
	executionTime: 0,
	executionIndex: 0,
	source,
	data: { main: [items] },
	...extra,
});
const to = (target: string, index = 0) => ({ node: target, type: 'main' as const, index });

/**
 * Resolves `fields` the way the NDV preview does, end to end through the data
 * proxy. The document store holds `documentWorkflow` and the execution holds
 * `runWorkflow`, so a test can change the editor state after the run.
 */
async function preview(
	documentWorkflow: ReturnType<typeof createTestWorkflow>,
	runWorkflow: ReturnType<typeof createTestWorkflow>,
	runData: IRunData,
	fields: Record<string, string>,
	contextNodeName: string,
	inputNodeName: string | undefined,
) {
	setActivePinia(createTestingPinia({ stubActions: false }));
	const documentId = createWorkflowDocumentId(documentWorkflow.id);
	useWorkflowDocumentStore(documentId).hydrate(documentWorkflow);
	useWorkflowExecutionStateStore(documentId).setWorkflowExecutionData({
		id: 'exec-1',
		workflowData: runWorkflow,
		mode: 'manual',
		status: 'success',
		finished: true,
		startedAt: new Date(),
		data: { resultData: { runData } },
	} as unknown as IExecutionResponse);
	return await resolveParameter(fields, documentId, {
		contextNodeName,
		inputNodeName,
		inputRunIndex: inputNodeName === undefined ? undefined : 0,
		inputBranchIndex: inputNodeName === undefined ? undefined : 0,
	});
}

describe('resolveParameter preview of a node that ran', () => {
	describe('engine v1: selections that are not the recorded source keep their meaning', () => {
		// X -> P -> C. C ran. The input pane selects the grandparent X.
		const wf = createTestWorkflow({
			id: 'v1a',
			nodes: [
				createTestNode({ name: 'X', position: [0, 300] }),
				createTestNode({ name: 'P', position: [220, 300] }),
				createTestNode({ name: 'C', position: [440, 300] }),
			],
			connections: { X: { main: [[to('P')]] }, P: { main: [[to('C')]] } },
		});
		const ancestorRunData: IRunData = {
			X: [task([{ json: { via: 'X' } }], [])],
			P: [
				task(
					[{ json: { via: 'P' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'X', previousNodeOutput: 0 }],
				),
			],
			C: [
				task(
					[{ json: { via: 'P' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'P', previousNodeOutput: 0 }],
				),
			],
		};

		it('shows the selected ancestor', async () => {
			expect(
				await preview(wf, wf, ancestorRunData, { json: '={{ $json.via }}' }, 'C', 'X'),
			).toEqual({ json: 'X' });
		});

		it('shows the direct parent when it is selected', async () => {
			expect(
				await preview(wf, wf, ancestorRunData, { json: '={{ $json.via }}' }, 'C', 'P'),
			).toEqual({ json: 'P' });
		});

		// A -> M input 0, B -> M input 1. M ran once.
		const merge = createTestWorkflow({
			id: 'v1b',
			nodes: [
				createTestNode({ name: 'A', position: [0, 200] }),
				createTestNode({ name: 'B', position: [0, 400] }),
				createTestNode({ name: 'M', position: [220, 300] }),
			],
			connections: { A: { main: [[to('M', 0)]] }, B: { main: [[to('M', 1)]] } },
		});
		const mergeRunData: IRunData = {
			A: [task([{ json: { via: 'A' } }], [])],
			B: [task([{ json: { via: 'B' } }], [])],
			M: [
				task(
					[{ json: { via: 'merged' } }],
					[
						{ previousNode: 'A', previousNodeOutput: 0 },
						{ previousNode: 'B', previousNodeOutput: 0 },
					],
				),
			],
		};

		it('shows the parent of input 1 of a two-input node when it is selected', async () => {
			expect(
				await preview(merge, merge, mergeRunData, { json: '={{ $json.via }}' }, 'M', 'B'),
			).toEqual({ json: 'B' });
		});

		it('shows the parent of input 0 of a two-input node when it is selected', async () => {
			expect(
				await preview(merge, merge, mergeRunData, { json: '={{ $json.via }}' }, 'M', 'A'),
			).toEqual({ json: 'A' });
		});
	});

	describe('engine v1: a node that ran once for each parent (CET-1509, example 1)', () => {
		// If -> A | B -> C. C ran twice: run 0 from A, run 1 from B.
		const wf = createTestWorkflow({
			id: 'v1c',
			nodes: [
				createTestNode({ name: 'Split Out', position: [440, 300] }),
				createTestNode({ name: 'If', position: [660, 300] }),
				createTestNode({ name: 'A', position: [880, 200] }),
				createTestNode({ name: 'B', position: [880, 400] }),
				createTestNode({ name: 'C', position: [1100, 300] }),
			],
			connections: {
				'Split Out': { main: [[to('If')]] },
				If: { main: [[to('A')], [to('B')]] },
				A: { main: [[to('C')]] },
				B: { main: [[to('C')]] },
			},
		});
		const runData: IRunData = {
			'Split Out': [task([{ json: { numbers: 1 } }, { json: { numbers: 2 } }], [])],
			If: [
				{
					startTime: 0,
					executionTime: 0,
					executionIndex: 0,
					source: [{ previousNode: 'Split Out', previousNodeOutput: 0 }],
					data: {
						main: [
							[{ json: { numbers: 1 }, pairedItem: { item: 0 } }],
							[{ json: { numbers: 2 }, pairedItem: { item: 1 } }],
						],
					},
				},
			],
			A: [
				task(
					[{ json: { via: 'A' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'If', previousNodeOutput: 0 }],
				),
			],
			B: [
				task(
					[{ json: { via: 'B' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'If', previousNodeOutput: 1 }],
				),
			],
			C: [
				task(
					[{ json: { via: 'A' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'A', previousNodeOutput: 0 }],
				),
				task(
					[{ json: { via: 'B' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'B', previousNodeOutput: 0 }],
				),
			],
		};
		const fields = {
			via: '={{ $json.via }}',
			origin: "={{ $('Split Out').item.json.numbers }}",
			prevNode: '={{ $prevNode.name }}',
		};

		it('follows the run that read A when A is selected', async () => {
			expect(await preview(wf, wf, runData, fields, 'C', 'A')).toEqual({
				via: 'A',
				origin: 1,
				prevNode: 'A',
			});
		});

		it('follows the run that read B when B is selected', async () => {
			expect(await preview(wf, wf, runData, fields, 'C', 'B')).toEqual({
				via: 'B',
				origin: 2,
				prevNode: 'B',
			});
		});

		it('follows the last run when nothing is selected', async () => {
			expect(await preview(wf, wf, runData, fields, 'C', undefined)).toEqual({
				via: 'B',
				origin: 2,
				prevNode: 'B',
			});
		});
	});

	// The converged slot of engine v2 needs the reported sources of cet-1280-spike-a
	// (9e6821a0b00), which this branch does not have. worker-5 observed these values
	// on that branch on 2026-11-26 (If -> A | B -> C, both live, C ran once).
	describe('engine v2: a converged slot (CET-1280, needs cet-1280-spike-a)', () => {
		it.todo(
			'previews B through B when B is selected: via B, origin 2, $itemIndex 1, $input.first() A, 2 items',
		);
		it.todo(
			'previews A through A when A or nothing is selected: via A, origin 1, $itemIndex 0, 2 items',
		);
		it.todo('keeps the run order when B moved above A after the run');
	});
});
