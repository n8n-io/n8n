import { shallowRef, type ShallowRef } from 'vue';
import type { MockInstance } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { PushMessage } from '@n8n/api-types';
import type { ExecutionStatus, IConnections, IRunData, ITaskData } from 'n8n-workflow';
import { createTestWorkflowExecutionResponse } from '@/__tests__/mocks';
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
	let workflowDocumentStore: ShallowRef<WorkflowDocumentStore>;
	let repair: ReturnType<typeof useExecutionPushRepair>;

	const executionState = () => useWorkflowExecutionStateStore(DOCUMENT_ID);

	function serverExecution(status: ExecutionStatus, runData: IRunData = {}): IExecutionResponse {
		return createTestWorkflowExecutionResponse({
			id: V2_ID,
			status,
			finished: false,
			data: { resultData: { runData } } as never,
		});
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

	function holdServerAnswer() {
		let answer: (execution: IExecutionResponse | undefined) => void = () => {};
		getExecution.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		return async (execution: IExecutionResponse | undefined) => {
			answer(execution);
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
		expect(getExecution).not.toHaveBeenCalled();

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Slow', 4));
		await vi.advanceTimersByTimeAsync(0);
		expect(getExecution).toHaveBeenCalledTimes(1);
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
		expect(getExecution).toHaveBeenCalledTimes(1);

		const loop: IConnections = {
			Loop: { main: [[{ node: 'Body', type: 'main', index: 0 }]] },
			Body: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
		};
		workflowDocumentStore.value.setConnections(loop);
		startNode('Loop', 2);

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Body', 1));
		await vi.advanceTimersByTimeAsync(0);
		expect(getExecution).toHaveBeenCalledTimes(1);
	});

	it('ends a silent run that the server reports as finished, resets on each message, and does not poll a waiting run', async () => {
		trackRun();
		repair.start();

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY - 1);
		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY - 1);
		expect(getExecution).not.toHaveBeenCalled();

		getExecution.mockResolvedValue(serverExecution('waiting'));
		await vi.advanceTimersByTimeAsync(1);
		expect(getExecution).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(3 * EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecution).toHaveBeenCalledTimes(1);

		getExecution.mockResolvedValue(serverExecution('success'));
		repair.onPushMessage(nodeMessage('nodeExecuteAfter', 'Fast', 1));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecution).toHaveBeenCalledTimes(2);
		expect(executionState().activeExecutionId).toBeUndefined();
	});

	it('fetches a silent run only at the longest wait while a node runs, and at the shortest wait when no node runs', async () => {
		trackRun();
		repair.start();
		startNode('Slow', 1);

		const fetchesAfter = async (ms: number) => {
			await vi.advanceTimersByTimeAsync(ms);
			return getExecution.mock.calls.length;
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
		getExecution.mockResolvedValue(serverExecution('waiting', { Wait: [task('waiting', 5)] }));

		await vi.advanceTimersByTimeAsync(
			EXECUTION_PUSH_SILENCE_REPAIR_DELAY + EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY,
		);

		expect(getExecution).toHaveBeenCalledTimes(1);
		expect(executionState().executingNode.getRunsInFlight()).toEqual([]);
	});

	it('keeps polling a waiting run while a node waits for a sub-workflow, and ends it when the server finishes it', async () => {
		trackRun();
		repair.start();
		startNode('Execute Workflow', 1);
		getExecution.mockResolvedValue(
			serverExecution('waiting', {
				'Execute Workflow': [
					{
						...task('waiting', 5),
						metadata: { subExecution: { executionId: 'sub-1', workflowId: 'wf-sub' } },
					},
				],
			}),
		);

		await vi.advanceTimersByTimeAsync(
			EXECUTION_PUSH_SILENCE_REPAIR_DELAY + EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY,
		);
		expect(getExecution).toHaveBeenCalledTimes(1);
		expect(executionState().executingNode.getRunsInFlight()).toEqual([
			{ nodeName: 'Execute Workflow', executionIndex: 1 },
		]);

		// The sub-workflow ends, and its push messages are lost.
		getExecution.mockResolvedValue(serverExecution('success'));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY);

		expect(getExecution).toHaveBeenCalledTimes(2);
		expect(executionState().activeExecutionId).toBeUndefined();
	});

	it('doubles the wait after a failed fetch, unless a message arrived during the fetch', async () => {
		trackRun();
		repair.start();
		getExecution.mockRejectedValue(new Error('network'));

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecution).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(2 * EXECUTION_PUSH_SILENCE_REPAIR_DELAY - 1);
		expect(getExecution).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(getExecution).toHaveBeenCalledTimes(2);

		let fail: (error: Error) => void = () => {};
		getExecution.mockReturnValue(
			new Promise((_, reject) => {
				fail = reject;
			}),
		);
		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecution).toHaveBeenCalledTimes(3);
		repair.onPushMessage(nodeMessage('nodeExecuteAfter', 'Fast', 1));
		fail(new Error('network'));
		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecution).toHaveBeenCalledTimes(4);
	});

	it('doubles the wait after each fetch that changes nothing, up to a minute, and resets it on a message', async () => {
		trackRun();
		repair.start();

		const fetchesAfter = async (ms: number) => {
			await vi.advanceTimersByTimeAsync(ms);
			return getExecution.mock.calls.length;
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
		expect(getExecution).toHaveBeenCalledTimes(1);

		repair.onPushMessage(nodeMessage('nodeExecuteBefore', 'Fast', 0));
		await answer(serverExecution('running'));

		await vi.advanceTimersByTimeAsync(EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
		expect(getExecution).toHaveBeenCalledTimes(2);
	});

	it('does not fetch a silent run while the tab is hidden, and fetches it when the tab is visible again', async () => {
		trackRun();
		repair.start();
		const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

		await vi.advanceTimersByTimeAsync(5 * EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY);
		expect(getExecution).not.toHaveBeenCalled();

		hidden.mockReturnValue(false);
		document.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(0);
		expect(getExecution).toHaveBeenCalledTimes(1);
		hidden.mockRestore();
	});

	it('ends a run whose finished message was lost', async () => {
		trackRun();
		getExecution.mockResolvedValue(serverExecution('success'));

		await repair.repair('silence');

		expect(executionState().activeExecutionId).toBeUndefined();
	});

	it('keeps the spinner when the fetched run changes nothing', async () => {
		trackRun();
		startNode('Slow', 1);
		getExecution.mockResolvedValue(serverExecution('running', { Slow: [task('running', 3)] }));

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
		await answer(serverExecution('running', { Fast: [task('success', 9)] }));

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
			await answer(serverExecution('success'));

			expect(executionState().activeExecutionId).toBe(expectedActiveId);
		},
	);

	it('does not fetch for a queued repair when a v1 run took over', async () => {
		trackRun();
		const answer = holdServerAnswer();

		void repair.repair('reconnect');
		void repair.repair('silence');
		executionState().setActiveExecutionId('42');
		await answer(serverExecution('running'));

		expect(getExecution).toHaveBeenCalledTimes(1);
	});
});
