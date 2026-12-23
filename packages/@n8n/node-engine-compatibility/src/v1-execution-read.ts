/**
 * Turns an engine v2 execution back into the v1 `IRunExecutionData` the editor
 * renders. Read path only. `toV1RunData` in `./v1-adapters` serves one step's
 * expression context and trims loops to the active pass; this reports every
 * iteration.
 */

import type {
	StepDetail,
	StepError,
	StepJournalEntryDetail,
	StepSlots,
	StepProgressDetail,
	StepStatus,
	WorkflowGraph,
} from '@n8n/engine';
import type {
	INodeExecutionData,
	ExecutionError,
	ExecutionStatus,
	IPinData,
	IRunData,
	ISourceData,
	ITaskData,
	ITaskMetadata,
} from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';

import { MAIN_CONNECTION_TYPE } from './constants';
import { fromStepInputs } from './io';
import { addSubNodeRuns, isSpawnedStepDetail, toSubNodeRuns } from './v1-agent-runs';
import { fromV1ErrorDetails } from './v1-error-details';
import {
	emptyRun,
	linkOutputSources,
	toSourceLineage,
	toSourcesAt,
	type SourceLineage,
} from './v1-run-data';

/**
 * Only a step that ran gets an entry. v1 reports a node that did not run by
 * having no `runData` for it, and an entry would make the canvas claim it ran.
 * `queued` never started and `skipped` was decided against.
 *
 * A `waiting` step gets an entry, because it did run: it started, and then it
 * suspended. Engine v1 does the same. The run data of a waiting v1 execution
 * holds a task for the paused node, with the status `waiting`.
 *
 * That entry carries no outputs. The step produces none until it resumes.
 * Engine v1 puts the node's pass-through data there instead. This read cannot:
 * those slots live in the step's wait declaration, which `StepDetail` does not
 * report.
 *
 * TODO(CAT-2928): a `cancelled` step gets no entry. That is correct for a step
 * that never started, but `cancelPendingSteps` also cancels the waiting steps
 * when an execution ends, and those steps did run. The canvas hides them.
 */
const TASK_STATUS_V1 = new Map<StepStatus, ExecutionStatus>([
	['completed', 'success'],
	['failed', 'error'],
	['running', 'running'],
	['waiting', 'waiting'],
]);

/**
 * The v1 status of the task of a step. A step that waits only for the actions
 * of its round, such as an agent while its tools run, still runs. As `waiting`,
 * the editor takes it for a parked Wait node and stops its spinner.
 *
 * A step that completed with an error is one the engine went on past. v1 marks
 * such a node `error`, and keeps the data that it passed through.
 */
function toTaskStatus(
	step: Pick<StepProgressDetail, 'status' | 'awaitsActions'>,
	hasError = false,
): ExecutionStatus | undefined {
	if (step.status === 'waiting' && step.awaitsActions) return 'running';
	if (step.status === 'completed' && hasError) return 'error';
	return TASK_STATUS_V1.get(step.status);
}

interface StepRun {
	step: StepDetail;
	nodeName: string;
	taskData: ITaskData;
}

/** An execution this one is linked to, as v1 names it on a task. */
export interface LinkedExecution {
	executionId: string;
	workflowId: string;
}

/**
 * The executions this one is linked to. v1 notes the parent on the task of the
 * sub-execution's trigger, and each sub-execution on the task of the step that started it,
 * which is where the editor offers the links.
 */
export interface ExecutionLinks {
	parent?: LinkedExecution;
	subExecutions?: Array<LinkedExecution & { stepId: string }>;
}

/** What a full read adds to the steps, when the caller has it. */
export interface V1RunExecutionDataOptions {
	/** The pin data the run used. The canvas marks those nodes as pinned, not as executed. */
	pinData?: IPinData;
	links?: ExecutionLinks;
	/** The journal entries of the steps, in the order of the writes. */
	journal?: StepJournalEntryDetail[];
}

/** @param steps Graph steps and spawned steps, oldest first. */
export function toV1RunExecutionData(
	graph: WorkflowGraph,
	steps: StepDetail[],
	{ pinData, links = {}, journal = [] }: V1RunExecutionDataOptions = {},
) {
	const graphSteps = steps.filter((step) => !isSpawnedStepDetail(step));
	const runs = toStepRuns(graph, graphSteps);
	const runsByStepId = new Map(runs.map((run) => [run.step.id, run]));
	const subNodeRuns = toSubNodeRuns(
		steps,
		journal,
		toTaskStatus,
		(step) => runsByStepId.get(step.id)?.nodeName,
	);
	noteLinks(graph, [...runs, ...toolRuns(subNodeRuns)], links);

	// By settle time, not by creation order: parallel branches settle
	// independently, so the row created last is not the step that ran last.
	// Tool steps are not in this list: a failed tool step does not end the
	// execution. The agent gets the error as the tool result, and the execution
	// fails only when the agent step fails.
	const bySettleTime = [...runs].sort((a, b) => settledAt(a) - settledAt(b));
	// The failure that ended the execution is the first one to settle.
	const failed = bySettleTime.find((run) => run.step.status === 'failed');

	return createRunExecutionData({
		resultData: {
			runData: addSubNodeRuns(
				toRunData(runs, (run) => run.nodeName),
				subNodeRuns,
				runs.length,
			),
			pinData,
			error: failed?.taskData.error,
			lastNodeExecuted: (failed ?? bySettleTime.at(-1))?.nodeName,
		},
		// A read reports what ran. The factory otherwise fills in the runtime
		// structures a run needs, such as the node execution stack.
		executionData: null,
		// A v2 execution has no resume token. The factory otherwise mints one.
		resumeToken: '',
	});
}

/** What `toV1RunsByNodeId` reads of the progress of an execution. */
export interface ExecutionProgressRead {
	/** Every step of the execution, oldest first. */
	steps: StepProgressDetail[];
	subExecutions: Array<LinkedExecution & { stepId: string }>;
}

/**
 * The runs of an execution, keyed by node id instead of node name, from the
 * progress of its steps. Read path only.
 *
 * It reports the same runs, in the same order, as `toV1RunExecutionData`, so a
 * reader can compare the two. A run has no data, no error and no input
 * lineage: `source` is empty. So it needs no graph and no workflow.
 */
export function toV1RunsByNodeId({ steps, subExecutions }: ExecutionProgressRead): IRunData {
	const runs: Array<{ step: StepProgressDetail; taskData: ITaskData }> = [];
	for (const step of steps) {
		const executionStatus = toTaskStatus(step, step.hasError === true);
		if (executionStatus === undefined) continue;

		runs.push({
			step,
			taskData: {
				...toTaskTiming(step),
				executionIndex: runs.length,
				source: [],
				executionStatus,
			},
		});
	}
	noteSubExecutions(runs, subExecutions);

	return toRunData(runs, (run) => run.step.nodeId);
}

/** The tool runs, as step runs, so that a sub-execution of a tool goes onto the tool's task. */
function toolRuns(runs: ReturnType<typeof toSubNodeRuns>): StepRun[] {
	return runs.flatMap((run) =>
		run.toolStep ? [{ step: run.toolStep, nodeName: run.nodeName, taskData: run.taskData }] : [],
	);
}

/** Writes each link onto the task v1 keeps it on. A link to a step that is not reported is dropped. */
function noteLinks(
	graph: WorkflowGraph,
	runs: StepRun[],
	{ parent, subExecutions = [] }: ExecutionLinks,
) {
	const note = (run: StepRun, metadata: ITaskMetadata) => {
		run.taskData.metadata = { ...run.taskData.metadata, ...metadata };
	};

	if (parent) {
		const triggerIds = new Set(graph.nodes.filter((n) => n.type === 'trigger').map((n) => n.id));
		const triggerRun = runs.find((run) => triggerIds.has(run.step.nodeId));
		if (triggerRun) note(triggerRun, { parentExecution: parent });
	}

	noteSubExecutions(runs, subExecutions);
}

/** Writes each sub-execution onto the task of the step that started it. */
function noteSubExecutions(
	runs: Array<Pick<StepRun, 'taskData'> & { step: { id: string } }>,
	subExecutions: NonNullable<ExecutionLinks['subExecutions']>,
) {
	for (const { stepId, ...subExecution } of subExecutions) {
		const run = runs.find(({ step }) => step.id === stepId);
		if (!run) continue;
		run.taskData.metadata = {
			...run.taskData.metadata,
			subExecution,
			subExecutionsCount: (run.taskData.metadata?.subExecutionsCount ?? 0) + 1,
		};
	}
}

/** When the step reached its current status. `createdAt` is when it was planned. */
function settledAt(run: StepRun): number {
	return Date.parse(run.step.updatedAt);
}

/** @param steps Oldest first, as the data plane orders them. Position is the run order. */
function toStepRuns(graph: WorkflowGraph, steps: StepDetail[]): StepRun[] {
	const lineage = toLineage(graph, steps);

	const runs: StepRun[] = [];
	for (const step of steps) {
		const executionStatus = toTaskStatus(step, step.error !== null);
		if (executionStatus === undefined) continue;

		const nodeName = lineage.namesById.get(step.nodeId);
		// v1 keys run data by node name only.
		if (nodeName === undefined) continue;

		runs.push({
			step,
			nodeName,
			taskData: toTaskData(
				step,
				executionStatus,
				runs.length,
				toSourcesAt(lineage, step.nodeId, step.iteration),
				lineage.namesById,
			),
		});
	}

	return runs;
}

function toLineage(graph: WorkflowGraph, steps: StepDetail[]): SourceLineage {
	const lastIterationByNodeId = new Map<string, number>();
	for (const step of steps) {
		// Only a reported pass counts. A pass v1 never hears about, such as a body
		// step skipped on the last pass, would name a run that has no `runData`.
		if (!TASK_STATUS_V1.has(step.status)) continue;
		const seen = lastIterationByNodeId.get(step.nodeId);
		if (seen === undefined || step.iteration > seen) {
			lastIterationByNodeId.set(step.nodeId, step.iteration);
		}
	}

	const completedOutputs = new Map<string, Map<number, StepSlots>>();
	for (const step of steps) {
		if (step.status !== 'completed' || step.outputs === null) continue;
		const byIteration = completedOutputs.get(step.nodeId) ?? new Map<number, StepSlots>();
		byIteration.set(step.iteration, step.outputs);
		completedOutputs.set(step.nodeId, byIteration);
	}

	return toSourceLineage(graph, lastIterationByNodeId, (nodeId, iteration) =>
		completedOutputs.get(nodeId)?.get(iteration),
	);
}

function toTaskData(
	step: StepDetail,
	executionStatus: ExecutionStatus,
	executionIndex: number,
	source: Array<ISourceData | null>,
	namesById: Map<string, string>,
): ITaskData {
	return {
		...toTaskTiming(step),
		executionIndex,
		source,
		executionStatus,
		// Every output slot is `main`: no other connection type exists here. A
		// failed step can hold the outputs that the engine emits if it goes on
		// past the failure. v1 shows no data for a failed node.
		...(step.outputs === null || step.status === 'failed'
			? {}
			: { data: { [MAIN_CONNECTION_TYPE]: toMainOutputs(step, namesById) } }),
		...(step.error === null ? {} : { error: toV1Error(step.error) }),
	};
}

function toTaskTiming(step: Pick<StepDetail, 'createdAt' | 'updatedAt'>) {
	// TODO(CET-304): report real run timing. Row timestamps include queue time.
	const startTime = Date.parse(step.createdAt);

	return { startTime, executionTime: Math.max(0, Date.parse(step.updatedAt) - startTime) };
}

function toMainOutputs(step: StepDetail, namesById: Map<string, string>): INodeExecutionData[][] {
	return linkOutputSources(fromStepInputs(step.outputs ?? []), step.outputSources, namesById);
}

/** @param keyOf The key of a run in the result: v1 uses the node name. */
function toRunData<Run extends { step: { iteration: number }; taskData: ITaskData }>(
	runs: Run[],
	keyOf: (run: Run) => string,
): IRunData {
	// The editor rejects `__proto__` as a node name, but an import or an API
	// call can set it, and a node id is any string. A Map holds any key.
	// `fromEntries` then makes each key an own property, and the result keeps
	// the methods of a plain object, such as `hasOwnProperty`, that readers of
	// run data call.
	const tasksByKey = new Map<string, ITaskData[]>();

	for (const run of runs) {
		const { step, taskData } = run;
		const key = keyOf(run);
		let tasks = tasksByKey.get(key);
		if (tasks === undefined) {
			tasks = [];
			tasksByKey.set(key, tasks);
		}
		while (tasks.length < step.iteration) {
			tasks.push(emptyRun(tasks.length));
		}
		tasks[step.iteration] = taskData;
	}

	return Object.fromEntries(tasksByKey);
}

/** `stack` is not restored: `ExecutionBaseError.toJSON` drops it anyway. */
function toV1Error(error: StepError): ExecutionError {
	return fromV1ErrorDetails(error.name, error.message, error.details);
}
