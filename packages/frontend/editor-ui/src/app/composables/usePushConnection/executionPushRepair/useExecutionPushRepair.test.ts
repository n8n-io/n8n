import { shallowRef, type ShallowRef } from 'vue';
import type { MockInstance } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ExecutionProgressResponse, PushMessage } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import type { ExecutionStatus, IConnections, IRunData, ITaskData } from 'n8n-workflow';
import { createTestNode, createTestWorkflowExecutionResponse } from '@/__tests__/mocks';
import {
	EXECUTION_PUSH_SILENCE_REPAIR_DELAY,
	EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY,
} from '@/app/constants';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
	type WorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import type { ExecutionPushRepairOptions } from './types';
import { useExecutionPushRepair } from './useExecutionPushRepair';

const V2_ID = '019a3b2c-4d5e-7f60-8a1b-2c3d4e5f6a7b';
const NEXT_V2_ID = '019a3b2c-4d5e-7f60-8a1b-2c3d4e5f6a7c';
const DOCUMENT_ID = createWorkflowDocumentId('wf-repair');
const OTHER_DOCUMENT_ID = createWorkflowDocumentId('wf-other');

function task(executionStatus: ExecutionStatus | undefined, executionIndex = 0): ITaskData {
	return {
		executionIndex,
		startTime: 1000,
		executionTime: 5,
		source: [],
		executionStatus,
		data: { main: [[{ json: { value: 1 } }]] },
	};
}

describe('useExecutionPushRepair', () => {
	let getExecution: MockInstance<ReturnType<typeof useWorkflowsStore>['getExecution']>;
	let getExecutionProgress: MockInstance<
		ReturnType<typeof useWorkflowsStore>['getExecutionProgress']
	>;
	let workflowDocumentStore: ShallowRef<WorkflowDocumentStore>;
	let repair: ReturnType<typeof useExecutionPushRepair>;

	const executionState = () => useWorkflowExecutionStateStore(DOCUMENT_ID);
	const nodeId = (nodeName: string) => `id-${nodeName}`;
	/** Both reads together: how often the repair asked the server. */
	const fetchCount = () => getExecutionProgress.mock.calls.length + getExecution.mock.calls.length;

	function serverExecution(status: ExecutionStatus, runData: IRunData = {}): IExecutionResponse {
		return createTestWorkflowExecutionResponse({
			id: V2_ID,
			status,
			finished: false,
			data: { resultData: { runData } } as never,
		});
	}

	/** The progress read of a run, as the server keys it: by node id, without output. */
	function serverProgress(status: ExecutionStatus, runData: IRunData = {}) {
		const runsByNodeId: ExecutionProgressResponse['runsByNodeId'] = {};
		for (const [nodeName, tasks] of Object.entries(runData)) {
			runsByNodeId[nodeId(nodeName)] = tasks.map(({ data: _data, ...run }) => run);
		}
		return { id: V2_ID, workflowId: 'wf-repair', status, runsByNodeId };
	}

	/** The server answers both reads with this state of the run. */
	function serverHas(status: ExecutionStatus, runData: IRunData = {}) {
		getExecutionProgress.mockResolvedValue(serverProgress(status, runData));
		getExecution.mockResolvedValue(serverExecution(status, runData));
	}

	function trackRun(executionId = V2_ID) {
		useExecutionDataStore(createExecutionDataId(executionId)).setExecution(
			createTestWorkflowExecutionResponse({
				id: executionId,
				status: 'running',
				finished: false,
				data: { resultData: { runData: {} } } as never,
			}),
		);
		executionState().setActiveExecutionId(executionId);
	}

	function startNode(nodeName: string, executionIndex: number) {
		if (!workflowDocumentStore.value.getNodeById(nodeId(nodeName))) {
			workflowDocumentStore.value.addNode(createTestNode({ id: nodeId(nodeName), name: nodeName }));
		}
		executionState().executingNode.addExecutingNode(nodeName, V2_ID, 0, executionIndex);
		useExecutionDataStore(createExecutionDataId(V2_ID)).addNodeExecutionStartedData({
			executionId: V2_ID,
			nodeName,
			sequenceNumber: 0,
			data: { executionIndex, startTime: 500, source: [] },
		});
	}

	function nodeMessage(
		type: 'nodeExecuteBefore' | 'nodeExecuteAfter',
		nodeName: string,
		sequenceNumber: number,
	) {
		return {
			type,
			data: { executionId: V2_ID, nodeName, sequenceNumber },
		} as PushMessage;
	}

	/** Holds the progress read until the test answers it. */
	function holdServerAnswer() {
		let answer: (progress: ExecutionProgressResponse) => void = () => {};
		getExecutionProgress.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		return async (status: ExecutionStatus, runData: IRunData = {}) => {
			getExecution.mockResolvedValue(serverExecution(status, runData));
			answer(serverProgress(status, runData));
			await vi.advanceTimersByTimeAsync(0);
		};
	}

	// A fake that ends the run, as `settleTrackedExecution` does.
	function settle(state: ReturnType<typeof useWorkflowExecutionStateStore>) {
		state.setActiveExecutionId(undefined);
	}

	beforeEach(() => {
		vi.useFakeTimers();
		setActivePinia(createPinia());
		getExecution = vi
			.spyOn(useWorkflowsStore(), 'getExecution')
			.mockResolvedValue(serverExecution('running'));
		getExecutionProgress = vi
			.spyOn(useWorkflowsStore(), 'getExecutionProgress')
			.mockResolvedValue(serverProgress('running'));
		workflowDocumentStore = shallowRef(useWorkflowDocumentStore(DOCUMENT_ID));
		repair = useExecutionPushRepair({ workflowDocumentStore, settle });
	});

	afterEach(() => {
		repair.stop();
		vi.useRealTimers();
	});

	it('fetches the run once when the sequence numbers skip one, and never for consecutive numbers', async () => {
		trackRun();

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		repair.onPushMessage(nodeMessage('nodeExecuteAfter', 'Fast', 1));
		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'After Fast', 2));
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchCount()).toBe(0);

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Slow', 4));
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchCount()).toBe(1);
	});

	it('fetches the run when a child starts under a spinning parent, but not inside a loop', async () => {
		trackRun();
		const chain: IConnections = {
			Fast: { main: [[{ node: 'After Fast', type: 'main', index: 0 }]] },
		};
		workflowDocumentStore.value.setConnections(chain);
		startNode('Fast', 1);

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'After Fast', 0));
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchCount()).toBe(1);

		const loop: IConnections = {
			Loop: { main: [[{ node: 'Body', type: 'main', index: 0 }]] },
			Body: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
		};
		workflowDocumentStore.value.setConnections(loop);
		startNode('Loop', 2);

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Body', 1));
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchCount()).toBe(1);
	});

	it('ends a silent run that the server reports as finished, resets on each message, and does not poll a waiting run', async () => {
		trackRun();
		repair.start();

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY - 1);
		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY - 1);
		expect(getExecutionProgress).not.toHaveBeenCalled();

		serverHas('waiting');
		await vi.advanceTimersByTimeAsync(1);
		expect(getExecutionProgress).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(3 * EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecutionProgress).toHaveBeenCalledTimes(1);

		serverHas('success');
		repair.onPushMessage(nodeMessage('nodeExecuteAfter', 'Fast', 1));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecutionProgress).toHaveBeenCalledTimes(2);
		expect(executionState().activeExecutionId).toBeUndefined();
	});

	it('fetches a silent run only at the longest wait while a node runs, and at the shortest wait when no node runs', async () => {
		trackRun();
		repair.start();
		startNode('Slow', 1);

		const fetchesAfter = async (ms: number) => {
			await vi.advanceTimersByTimeAsync(ms);
			return fetchCount();
		};

		expect(
			await fetchesAfter(
				EXECUTION_PUSH_SILENCE_REPAIR_DELAY + EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY - 1,
			),
		).toBe(0);
		expect(await fetchesAfter(1)).toBe(1);
		expect(await fetchesAfter(EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY)).toBe(2);

		// The handler of this message stops the spinner after the repair saw it.
		repair.onPushMessage(nodeMessage('nodeExecuteAfter', 'Slow', 1));
		executionState().executingNode.removeExecutingNode('Slow', 1);
		expect(await fetchesAfter(EXECUTION_PUSH_SILENCE_REPAIR_DELAY)).toBe(3);
	});

	it('stops the spinner of a parked Wait node whose waiting message was lost', async () => {
		trackRun();
		repair.start();
		startNode('Wait', 1);
		serverHas('waiting', { Wait: [task('waiting', 5)] });

		await vi.advanceTimersByTimeAsync(
			EXECUTION_PUSH_SILENCE_REPAIR_DELAY + EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY,
		);

		expect(fetchCount()).toBe(1);
		expect(executionState().executingNode.getRunsInFlight()).toEqual([]);
	});

	it('keeps polling a waiting run while a node waits for a sub-workflow, and ends it when the server finishes it', async () => {
		trackRun();
		repair.start();
		startNode('Execute Workflow', 1);
		serverHas('waiting', {
			'Execute Workflow': [
				{
					...task('waiting', 5),
					metadata: { subExecution: { executionId: 'sub-1', workflowId: 'wf-sub' } },
				},
			],
		});

		await vi.advanceTimersByTimeAsync(
			EXECUTION_PUSH_SILENCE_REPAIR_DELAY + EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY,
		);
		expect(getExecutionProgress).toHaveBeenCalledTimes(1);
		expect(executionState().executingNode.getRunsInFlight()).toEqual([
			{ nodeName: 'Execute Workflow', executionIndex: 1 },
		]);

		// The sub-workflow ends, and its push messages are lost.
		serverHas('success');
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY);

		expect(getExecutionProgress).toHaveBeenCalledTimes(2);
		expect(executionState().activeExecutionId).toBeUndefined();
	});

	it('doubles the wait after a failed fetch, unless a message arrived during the fetch', async () => {
		trackRun();
		repair.start();
		getExecutionProgress.mockRejectedValue(new Error('network'));

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(fetchCount()).toBe(1);
		await vi.advanceTimersByTimeAsync(2 * EXECUTION_PUSH_SILENCE_REPAIR_DELAY - 1);
		expect(fetchCount()).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetchCount()).toBe(2);

		let fail: (error: Error) => void = () => {};
		getExecutionProgress.mockReturnValue(
			new Promise((_, reject) => {
				fail = reject;
			}),
		);
		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(fetchCount()).toBe(3);
		repair.onPushMessage(nodeMessage('nodeExecuteAfter', 'Fast', 1));
		fail(new Error('network'));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(fetchCount()).toBe(4);
	});

	it('doubles the wait after each fetch that changes nothing, up to a minute, and resets it on a message', async () => {
		trackRun();
		repair.start();

		const fetchesAfter = async (ms: number) => {
			await vi.advanceTimersByTimeAsync(ms);
			return fetchCount();
		};

		expect(await fetchesAfter(EXECUTION_PUSH_SILENCE_REPAIR_DELAY)).toBe(1);
		expect(await fetchesAfter(2 * EXECUTION_PUSH_SILENCE_REPAIR_DELAY - 1)).toBe(1);
		expect(await fetchesAfter(1)).toBe(2);
		expect(await fetchesAfter(4 * EXECUTION_PUSH_SILENCE_REPAIR_DELAY)).toBe(3);
		expect(await fetchesAfter(EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY)).toBe(4);
		expect(await fetchesAfter(EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY)).toBe(5);

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		expect(await fetchesAfter(EXECUTION_PUSH_SILENCE_REPAIR_DELAY)).toBe(6);
	});

	it('keeps the shortest wait when a message arrives during a fetch that changes nothing', async () => {
		trackRun();
		repair.start();
		const answer = holdServerAnswer();

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(fetchCount()).toBe(1);

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		await answer('running');

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(fetchCount()).toBe(2);
	});

	it('waits the shortest delay again after a fetch that changed the canvas', async () => {
		trackRun();
		repair.start();
		startNode('Fast', 1);

		// While a node runs, the silent fetch waits the longest delay, and a fetch
		// that changes nothing keeps it there.
		await vi.advanceTimersByTimeAsync(
			EXECUTION_PUSH_SILENCE_REPAIR_DELAY + EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY,
		);
		expect(fetchCount()).toBe(1);

		serverHas('running', { Fast: [task('success', 7)] });
		await repair.repair('sequence_gap');
		expect(executionState().executingNode.isNodeExecuting('Fast')).toBe(false);

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(fetchCount()).toBe(3);
	});

	it('runs a repair that was asked for during a fetch, once the fetch ends', async () => {
		trackRun();
		startNode('Fast', 1);
		const answer = holdServerAnswer();

		void repair.repair('reconnect');
		void repair.repair('sequence_gap');
		expect(fetchCount()).toBe(1);

		serverHas('running', { Fast: [task('success', 7)] });
		await answer('running');

		expect(fetchCount()).toBe(2);
		expect(executionState().executingNode.isNodeExecuting('Fast')).toBe(false);
	});

	it('does not fetch a silent run while the tab is hidden, and fetches it when the tab is visible again', async () => {
		trackRun();
		repair.start();
		const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

		await vi.advanceTimersByTimeAsync(5 * EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY);
		expect(fetchCount()).toBe(0);

		hidden.mockReturnValue(false);
		document.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchCount()).toBe(1);
		hidden.mockRestore();
	});

	it('ends a run whose finished message was lost, with the data of the full read', async () => {
		trackRun();
		const settleSpy = vi.fn<ExecutionPushRepairOptions['settle']>(settle);
		repair = useExecutionPushRepair({ workflowDocumentStore, settle: settleSpy });
		serverHas('success', { Fast: [task('success', 1)] });

		await repair.repair('silence');

		expect(executionState().activeExecutionId).toBeUndefined();
		expect(getExecution).toHaveBeenCalledTimes(1);
		expect(settleSpy.mock.calls[0][1]?.data?.resultData.runData).toEqual({
			Fast: [task('success', 1)],
		});
	});

	it('ends a run that the server does not know', async () => {
		trackRun();
		getExecutionProgress.mockRejectedValue(
			new ResponseError('Execution not found', { httpStatusCode: 404 }),
		);
		getExecution.mockResolvedValue(undefined);

		await repair.repair('silence');

		expect(executionState().activeExecutionId).toBeUndefined();
	});

	it('repairs a running run from the progress read only, by the node id of each run', async () => {
		trackRun();
		startNode('Fast', 1);
		serverHas('running', { Fast: [task('success', 7)] });

		await repair.repair('sequence_gap');

		expect(getExecution).not.toHaveBeenCalled();
		expect(executionState().executingNode.isNodeExecuting('Fast')).toBe(false);
		expect(
			useExecutionDataStore(createExecutionDataId(V2_ID)).execution?.data?.resultData.runData,
		).toEqual({
			Fast: [
				{
					executionIndex: 1,
					startTime: 500,
					executionTime: 5,
					source: [],
					executionStatus: 'success',
				},
			],
		});
	});

	it('keeps the spinner when the fetched run changes nothing', async () => {
		trackRun();
		startNode('Slow', 1);
		serverHas('running', { Slow: [task('running', 3)] });

		await repair.repair('silence');

		expect(executionState().executingNode.isNodeExecuting('Slow')).toBe(true);
	});

	it.each([
		{
			case: 'the user opened another workflow',
			change: () => {
				workflowDocumentStore.value = useWorkflowDocumentStore(OTHER_DOCUMENT_ID);
			},
		},
		{
			case: 'a new run started',
			change: () => executionState().setActiveExecutionId(NEXT_V2_ID),
		},
	])('changes nothing when the answer arrives after $case', async ({ change }) => {
		trackRun();
		startNode('Fast', 1);
		const answer = holdServerAnswer();

		void repair.repair('reconnect');
		change();
		await answer('running', { Fast: [task('success', 9)] });

		expect(executionState().executingNode.isNodeExecuting('Fast')).toBe(true);
		expect(
			useExecutionDataStore(createExecutionDataId(V2_ID)).execution?.data?.resultData.runData,
		).toEqual({});
	});

	it.each([
		{
			case: 'the user opened another workflow',
			change: () => {
				workflowDocumentStore.value = useWorkflowDocumentStore(OTHER_DOCUMENT_ID);
			},
			expectedActiveId: V2_ID,
		},
		{
			case: 'a new run started',
			change: () => executionState().setActiveExecutionId(NEXT_V2_ID),
			expectedActiveId: NEXT_V2_ID,
		},
	])(
		'does not end the run when a finished answer arrives after $case',
		async ({ change, expectedActiveId }) => {
			trackRun();
			const answer = holdServerAnswer();

			void repair.repair('silence');
			change();
			await answer('success');

			expect(executionState().activeExecutionId).toBe(expectedActiveId);
		},
	);

	it('does not fetch for a queued repair when a v1 run took over', async () => {
		trackRun();
		const answer = holdServerAnswer();

		void repair.repair('reconnect');
		void repair.repair('silence');
		executionState().setActiveExecutionId('42');
		await answer('running');

		expect(fetchCount()).toBe(1);
	});
});
