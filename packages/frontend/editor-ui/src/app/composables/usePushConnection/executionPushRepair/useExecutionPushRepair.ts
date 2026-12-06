import type { PushMessage } from '@n8n/api-types';
import { isTerminalExecutionStatus } from 'n8n-workflow';
import {
	createExecutionDataId,
	hasExecutionDataStore,
	useExecutionDataStore,
} from '@/app/stores/executionData.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { isEngineV2ExecutionId } from '@/features/execution/executions/executions.utils';
import type {
	ApplyRepairPlanOptions,
	ExecutionPushRepairOptions,
	ExecutionPushRepairTrigger,
	SequenceMark,
	WorkflowExecutionState,
} from './types';
import { useExecutionPushSilenceTimer } from './useExecutionPushSilenceTimer';
import {
	getPushExecutionId,
	isSequenceGap,
	planExecutionPushRepair,
	startsUnderRunningParent,
} from './utils';

/**
 * Repairs the canvas when an execution push message is lost. The server sends
 * each message once, so the editor fetches the tracked run and settles it, or
 * stops the spinners that the answer proves finished. Only an engine v2 run
 * gets the spinner repair and the gap, child and silence checks.
 */
export function useExecutionPushRepair({
	workflowDocumentStore,
	settle,
}: ExecutionPushRepairOptions) {
	let repairInFlight = false;
	let pendingTrigger: ExecutionPushRepairTrigger | undefined;
	let lastSequence: SequenceMark | undefined;
	let sawPushDuringFetch = false;

	const silenceTimer = useExecutionPushSilenceTimer({
		getExecutionId: getActiveV2ExecutionId,
		// While a node runs, silence is normal, so the editor fetches at the longest
		// delay only. It still fetches, because a lost waiting message of a Wait node
		// is followed by no other message until the node resumes.
		onSilence: () => {
			const isNodeRunning = getExecutionState().executingNode.getRunsInFlight().length > 0;
			if (isNodeRunning && !silenceTimer.isAtLongestDelay()) {
				silenceTimer.waitLongest();
				return;
			}
			void repair('silence');
		},
	});

	// Read per call: the user can open another workflow.
	function getExecutionState(): WorkflowExecutionState {
		return useWorkflowExecutionStateStore(workflowDocumentStore.value.documentId);
	}

	function getActiveV2ExecutionId(): string | undefined {
		const executionId = getExecutionState().activeExecutionId;
		return executionId && isEngineV2ExecutionId(executionId) ? executionId : undefined;
	}

	function applyRepairPlan({
		executionId,
		executionState,
		rememberedRuns,
		execution,
	}: ApplyRepairPlanOptions): boolean {
		const executionDataStore = useExecutionDataStore(createExecutionDataId(executionId));
		const startedData = executionDataStore.executionStartedData;
		const plan = planExecutionPushRepair({
			rememberedRuns,
			runsInFlight: executionState.executingNode.getRunsInFlight(),
			liveRunData: executionDataStore.execution?.data?.resultData.runData ?? {},
			fetchedRunData: execution.data?.resultData.runData ?? {},
			startedRuns: startedData?.[0] === executionId ? startedData[1] : {},
		});

		for (const { nodeName, task } of plan.tasksToWrite) {
			executionDataStore.updateNodeExecutionStatus({
				executionId,
				nodeName,
				data: task,
				itemCountByConnectionType: {},
			});
		}
		// As in the `nodeExecuteAfter` handler, without its side effects (form popup, tracking).
		for (const run of plan.runsToStop) {
			executionState.executingNode.removeExecutingNode(run.nodeName, run.executionIndex);
			executionState.clearAgentNodeProgress(run.nodeName);
		}
		return plan.tasksToWrite.length > 0 || plan.runsToStop.length > 0;
	}

	// The answer is old when the user left the workflow or another run started.
	function isStale(documentId: WorkflowDocumentStore['documentId'], executionId: string): boolean {
		return (
			workflowDocumentStore.value.documentId !== documentId ||
			useWorkflowExecutionStateStore(documentId).activeExecutionId !== executionId
		);
	}

	async function fetchAndApply(): Promise<void> {
		const documentId = workflowDocumentStore.value.documentId;
		const executionState = useWorkflowExecutionStateStore(documentId);
		// A queued repair can run after a v1 run took over.
		const executionId = getActiveV2ExecutionId();
		if (executionId === undefined) return;
		const rememberedRuns = executionState.executingNode.getRunsInFlight();

		let execution: IExecutionResponse | undefined;
		sawPushDuringFetch = false;
		try {
			execution = await useWorkflowsStore().getExecution(executionId);
		} catch {
			// Try again later. The run-end refetch also fills the canvas.
			if (!isStale(documentId, executionId) && !sawPushDuringFetch) silenceTimer.backOff();
			return;
		}

		if (isStale(documentId, executionId)) return;

		if (!execution || isTerminalExecutionStatus(execution.status)) {
			settle(executionState, execution);
			return;
		}

		if (!hasExecutionDataStore(createExecutionDataId(executionId))) return;
		const changed = applyRepairPlan({ executionId, executionState, rememberedRuns, execution });

		// A run parked in a Wait node sends no messages for a long time. Do not poll it.
		// Keep polling while a spinner stays, as for a step that waits for a sub-workflow:
		// the status stays `waiting` until that step settles.
		const hasRunsInFlight = executionState.executingNode.getRunsInFlight().length > 0;
		if (execution.status === 'waiting' && !hasRunsInFlight) return;
		// Each read carries all run data. Back off when nothing changed. While a node
		// runs, the timer still fetches once a minute to catch a lost final message.
		if (changed) silenceTimer.arm();
		// A message during the fetch already armed the shortest wait. Keep it.
		else if (!sawPushDuringFetch) silenceTimer.backOff();
	}

	/** Fetches the tracked run and repairs the canvas. Runs one request at a time. */
	async function repair(trigger: ExecutionPushRepairTrigger): Promise<void> {
		if (repairInFlight) {
			pendingTrigger = trigger;
			return;
		}

		repairInFlight = true;
		try {
			await fetchAndApply();
		} finally {
			repairInFlight = false;
		}

		const nextTrigger = pendingTrigger;
		pendingTrigger = undefined;
		if (nextTrigger) await repair(nextTrigger);
	}

	/** Checks each push message for a sign of a lost message. Call it before the handler. */
	function onPushMessage(event: PushMessage) {
		const executionId = getActiveV2ExecutionId();
		if (executionId === undefined || getPushExecutionId(event) !== executionId) return;

		if (event.type === 'executionFinished') {
			silenceTimer.clear();
			return;
		}

		silenceTimer.arm();
		sawPushDuringFetch = true;

		if (event.type !== 'nodeExecuteBefore' && event.type !== 'nodeExecuteAfter') return;
		const sequence: SequenceMark = { executionId, sequenceNumber: event.data.sequenceNumber };
		const isGap = isSequenceGap(lastSequence, sequence);
		lastSequence = sequence;

		if (isGap) {
			void repair('sequence_gap');
		} else if (
			event.type === 'nodeExecuteBefore' &&
			startsUnderRunningParent({
				connectionsByDestination: workflowDocumentStore.value.connectionsByDestinationNode,
				nodeName: event.data.nodeName,
				isNodeExecuting: getExecutionState().executingNode.isNodeExecuting,
			})
		) {
			void repair('child_started');
		}
	}

	return { repair, onPushMessage, start: silenceTimer.start, stop: silenceTimer.stop };
}
