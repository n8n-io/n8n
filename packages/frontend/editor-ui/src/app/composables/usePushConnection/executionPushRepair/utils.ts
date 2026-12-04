import type { PushMessage } from '@n8n/api-types';
import { getParentNodes, NodeConnectionTypes, type ITaskData } from 'n8n-workflow';
import type { RunInFlight } from '@/app/composables/useExecutingNode';
import type {
	ExecutionPushRepairInput,
	ExecutionPushRepairPlan,
	RunningParentOptions,
	SequenceMark,
} from './types';

// A live waiting run has not finished: it resumes later under the same run.
function isSettled(task: ITaskData): boolean {
	return task.executionStatus === 'success' || task.executionStatus === 'error';
}

// A fetched run parked in a Wait node also counts, so a lost waiting message
// stops the spinner. A step that waits for a sub-workflow still runs.
function isFetchedSettled(task: ITaskData): boolean {
	return (
		isSettled(task) ||
		(task.executionStatus === 'waiting' && task.metadata?.subExecution === undefined)
	);
}

function isSameRun(a: RunInFlight, b: RunInFlight): boolean {
	return a.nodeName === b.nodeName && a.executionIndex === b.executionIndex;
}

/**
 * Decides which spinners the fetched execution proves finished.
 *
 * The REST `executionIndex` comes from another counter than the push one, so
 * it matches runs by node name and counts only. A node stops only when the
 * server has no running entry for it and has at least as many settled runs as
 * the editor knows (settled plus in flight). This keeps a loop iteration that
 * still runs.
 */
export function planExecutionPushRepair(input: ExecutionPushRepairInput): ExecutionPushRepairPlan {
	const plan: ExecutionPushRepairPlan = { runsToStop: [], tasksToWrite: [] };
	const rememberedRunsInFlight = input.rememberedRuns.filter((run) =>
		input.runsInFlight.some((current) => isSameRun(run, current)),
	);
	const nodeNames = new Set(rememberedRunsInFlight.map((run) => run.nodeName));

	for (const nodeName of nodeNames) {
		const fetchedTasks = input.fetchedRunData[nodeName] ?? [];
		if (fetchedTasks.some((task) => task.executionStatus === 'running')) continue;

		const liveTasks = input.liveRunData[nodeName] ?? [];
		const fetchedSettled = fetchedTasks.filter(isFetchedSettled).length;
		const liveSettled = liveTasks.filter(isSettled).length;
		const inFlight = input.runsInFlight.filter((run) => run.nodeName === nodeName).length;
		if (fetchedSettled < liveSettled + inFlight) continue;

		const runsToStop = rememberedRunsInFlight.filter((run) => run.nodeName === nodeName);
		plan.runsToStop.push(...runsToStop);

		// With one run on each side, the fetched run is this run. It gets the push
		// index and start time, so a late live message replaces it. A late waiting
		// message is appended, not replaced, so a waiting run is not written.
		if (liveTasks.length > 0 || fetchedTasks.length !== 1 || runsToStop.length !== 1) continue;
		if (fetchedTasks[0].executionStatus === 'waiting') continue;
		const startedRun = input.startedRuns[nodeName]?.find(
			(run) => run.executionIndex === runsToStop[0].executionIndex,
		);
		if (!startedRun) continue;
		plan.tasksToWrite.push({
			nodeName,
			task: {
				...fetchedTasks[0],
				executionIndex: startedRun.executionIndex,
				startTime: startedRun.startTime,
			},
		});
	}

	return plan;
}

/** The execution that a push message belongs to, when it is an execution message. */
export function getPushExecutionId(event: PushMessage): string | undefined {
	switch (event.type) {
		case 'executionStarted':
		case 'executionWaiting':
		case 'executionFinished':
		case 'executionRecovered':
		case 'agentNodeProgress':
		case 'nodeExecuteBefore':
		case 'nodeExecuteAfter':
		case 'nodeExecuteAfterData':
			return event.data.executionId;
		default:
			return undefined;
	}
}

/** True when the next number of the same run skips at least one number. */
export function isSequenceGap(last: SequenceMark | undefined, next: SequenceMark): boolean {
	return last?.executionId === next.executionId && next.sequenceNumber > last.sequenceNumber + 1;
}

// A child can start only after its parent finished, unless the two form a loop.
export function startsUnderRunningParent({
	connectionsByDestination,
	nodeName,
	isNodeExecuting,
}: RunningParentOptions): boolean {
	return getParentNodes(connectionsByDestination, nodeName, NodeConnectionTypes.Main, 1).some(
		(parent) =>
			isNodeExecuting(parent) &&
			!getParentNodes(connectionsByDestination, parent, NodeConnectionTypes.Main).includes(
				nodeName,
			),
	);
}
