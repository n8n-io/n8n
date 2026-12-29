import type { ExecutionProgressResponse, PushMessage } from '@n8n/api-types';
import { getParentNodes, NodeConnectionTypes, type IRunData, type ITaskData } from 'n8n-workflow';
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

// A step that waits for a sub-workflow still runs. Only a Wait node parks.
function isParked(task: ITaskData): boolean {
	return task.executionStatus === 'waiting' && task.metadata?.subExecution === undefined;
}

// Any run of the node that still runs keeps its spinner, also in a loop where
// earlier iterations finished.
function isStillRunning(task: ITaskData): boolean {
	return (
		task.executionStatus === 'running' ||
		(task.executionStatus === 'waiting' && task.metadata?.subExecution !== undefined)
	);
}

// A fetched parked run counts only when the live data does not hold it yet, so
// a lost waiting message stops the spinner. An answer read before a resume does
// not stop the spinner of the resumed run.
function countFetchedSettled(fetchedTasks: ITaskData[], liveTasks: ITaskData[]): number {
	const newParked = fetchedTasks.filter(isParked).length - liveTasks.filter(isParked).length;
	return fetchedTasks.filter(isSettled).length + Math.max(0, newParked);
}

// The last fetched run is the stopped run when it is the only new run, or when
// it settles the live waiting run of a resumed Wait node. A loop padding entry
// has no status, so it is never the stopped run.
function isLastFetchedTheStoppedRun(
	fetchedTasks: ITaskData[],
	liveTasks: ITaskData[],
	stoppedRun: RunInFlight,
): boolean {
	const lastFetched = fetchedTasks.at(-1);
	if (lastFetched === undefined) return false;
	if (fetchedTasks.length === liveTasks.length + 1) {
		return isSettled(lastFetched) || isParked(lastFetched);
	}
	const lastLive = liveTasks.at(-1);
	return (
		fetchedTasks.length === liveTasks.length &&
		lastLive?.executionStatus === 'waiting' &&
		lastLive.executionIndex === stoppedRun.executionIndex &&
		isSettled(lastFetched)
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
		if (fetchedTasks.some(isStillRunning)) continue;

		const liveTasks = input.liveRunData[nodeName] ?? [];
		const fetchedSettled = countFetchedSettled(fetchedTasks, liveTasks);
		const liveSettled = liveTasks.filter(isSettled).length;
		const inFlight = input.runsInFlight.filter((run) => run.nodeName === nodeName).length;
		if (fetchedSettled < liveSettled + inFlight) continue;

		const runsToStop = rememberedRunsInFlight.filter((run) => run.nodeName === nodeName);
		plan.runsToStop.push(...runsToStop);

		// The fetched run gets the push index and start time, so a late live
		// message replaces it. Without a write, the canvas keeps the last live run.
		const lastFetched = fetchedTasks.at(-1);
		if (
			runsToStop.length !== 1 ||
			lastFetched === undefined ||
			!isLastFetchedTheStoppedRun(fetchedTasks, liveTasks, runsToStop[0])
		) {
			continue;
		}
		// The server lists runs by iteration and the editor by arrival, so the last
		// fetched run is the stopped run only when no later run of the node started.
		const startedRun = input.startedRuns[nodeName]?.at(-1);
		if (!startedRun || startedRun.executionIndex !== runsToStop[0].executionIndex) continue;
		plan.tasksToWrite.push({
			nodeName,
			task: {
				...lastFetched,
				executionIndex: startedRun.executionIndex,
				startTime: startedRun.startTime,
			},
		});
	}

	return plan;
}

/**
 * Keys the runs of the progress read by node name, as the canvas does. A run of
 * a node that the workflow no longer has is left out.
 */
export function toRunDataByNodeName(
	runsByNodeId: ExecutionProgressResponse['runsByNodeId'],
	getNodeName: (nodeId: string) => string | undefined,
): IRunData {
	const runData = new Map<string, ITaskData[]>();
	for (const [nodeId, runs] of Object.entries(runsByNodeId)) {
		const nodeName = getNodeName(nodeId);
		if (nodeName !== undefined) runData.set(nodeName, runs);
	}
	return Object.fromEntries(runData);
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
