/**
 * The runs that an agent step makes under it, as engine v1 reports them: one
 * run for each tool call, chat model call and memory call, keyed by the name
 * of the sub-node.
 *
 * A tool call is a spawned step. A chat model call or a memory call is an
 * entry of the step journal. Each run names the run of its parent node as its
 * source, so the logs panel shows it under that node.
 *
 * The live relay of the CLI builds the same runs from lifecycle events with
 * the exported helpers.
 */

import type { JsonValue, StepDetail, StepJournalEntryDetail } from '@n8n/engine';
import type {
	ExecutionStatus,
	INodeExecutionData,
	IRunData,
	ISourceData,
	ITaskData,
} from 'n8n-workflow';

import { isRecord, isV1Action } from './guards';
import { fromStepInputs } from './io';
import type { SubNodeRunJournalEntry, V1Action } from './types';
import { fromV1ErrorDetails } from './v1-error-details';

/** A run of a sub-node, before it gets its place in the run data. */
export interface SubNodeRun {
	nodeName: string;
	/** The step that declared the tool call or wrote the journal entry. */
	parentStep: StepDetail;
	/** The tool step, when this run is a tool call. */
	toolStep?: StepDetail;
	taskData: ITaskData;
}

export function isSpawnedStepDetail(step: StepDetail): boolean {
	return step.kind === 'spawned';
}

/**
 * The runs of the tool steps and the journal entries, in the order they
 * started. A run whose parent step is not reported is dropped: the logs panel
 * cannot show it under a node that has no run.
 *
 * The parent step of a run is a graph step, or the tool step of an agent that
 * runs as a tool. A retry runs one round again, so for each round only the
 * journal entries of the latest attempt are reported.
 *
 * @param statusOf The v1 status of a step, `undefined` for a step that v1 does not report.
 * @param nameOf The name of the graph node of a graph step.
 */
export function toSubNodeRuns(
	steps: StepDetail[],
	journal: StepJournalEntryDetail[],
	statusOf: (step: StepDetail) => ExecutionStatus | undefined,
	nameOf: (step: StepDetail) => string | undefined,
): SubNodeRun[] {
	const stepsById = new Map(steps.map((step) => [step.id, step]));
	const tools = new Map<string, ReportedTool>();
	for (const step of steps) {
		if (!isSpawnedStepDetail(step)) continue;
		const executionStatus = statusOf(step);
		const action = isV1Action(step.actionContext) ? step.actionContext : undefined;
		if (executionStatus !== undefined && action) {
			tools.set(step.id, { step, action, executionStatus });
		}
	}

	// A step is a parent when it is reported, and for a tool step, when its own parent is a parent.
	const parentStepOf = (
		stepId: string | null | undefined,
		seen = new Set<string>(),
	): StepDetail | undefined => {
		const step = stepId ? stepsById.get(stepId) : undefined;
		if (!step || seen.has(step.id)) return undefined;
		seen.add(step.id);
		if (!isSpawnedStepDetail(step)) {
			return statusOf(step) !== undefined && nameOf(step) !== undefined ? step : undefined;
		}
		return tools.has(step.id) && parentStepOf(step.declaringStepId, seen) ? step : undefined;
	};

	const runs: PendingRun[] = [];

	for (const { step, action, executionStatus } of tools.values()) {
		const parentStep = parentStepOf(step.declaringStepId);
		if (!parentStep) continue;
		runs.push({
			nodeName: action.nodeName,
			parentStep,
			toolStep: step,
			action,
			taskData: toToolTaskData(step, action, executionStatus),
		});
	}

	for (const entry of latestAttempts(journal)) {
		if (!isSubNodeRunJournalEntry(entry.payload)) continue;
		const parentStep = parentStepOf(entry.stepId);
		if (!parentStep) continue;
		runs.push({
			nodeName: entry.payload.node,
			parentStep,
			parentNode: entry.payload.parentNode,
			taskData: toJournalTaskData(entry.payload),
		});
	}

	// Stable: a tie keeps tool steps in their order, then journal entries in theirs.
	runs.sort((a, b) => a.taskData.startTime - b.taskData.startTime);

	// The run index that each run gets in the run data.
	const runIndexes = new Map<PendingRun, number>();
	const countByName = new Map<string, number>();
	for (const run of runs) {
		const index = countByName.get(run.nodeName) ?? 0;
		runIndexes.set(run, index);
		countByName.set(run.nodeName, index + 1);
	}
	const runIndexOfTool = new Map(
		runs.flatMap((run) => (run.toolStep ? [[run.toolStep.id, runIndexes.get(run) ?? 0]] : [])),
	);

	const parentRunOf = (step: StepDetail): ParentRun => {
		const tool = tools.get(step.id);
		if (tool) return { name: tool.action.nodeName, run: runIndexOfTool.get(step.id) ?? 0 };
		return { name: nameOf(step) ?? '', run: step.iteration };
	};

	// The number of runs of each sub-node so far, for the source of a tool behind an approval node.
	const runsSoFar = new Map<string, number>();
	return runs.map(({ action, parentNode, ...run }) => {
		const parent = parentRunOf(run.parentStep);
		run.taskData.source = [
			action ? toToolSource(parent, action, runsSoFar) : toJournalSource(parent, parentNode),
		];
		runsSoFar.set(run.nodeName, (runsSoFar.get(run.nodeName) ?? 0) + 1);
		return run;
	});
}

interface ReportedTool {
	step: StepDetail;
	action: V1Action;
	executionStatus: ExecutionStatus;
}

/** A run before it gets its source. */
interface PendingRun extends SubNodeRun {
	/** The call of a tool run. */
	action?: V1Action;
	/** The node that a journal entry names as its parent. */
	parentNode?: string;
}

/** The node and the run index of the parent step of a run. */
export interface ParentRun {
	name: string;
	run: number;
}

/** For each step and round, the journal entries of the latest attempt. */
function latestAttempts(journal: StepJournalEntryDetail[]): StepJournalEntryDetail[] {
	const keyOf = (entry: StepJournalEntryDetail) => `${entry.stepId}:${entry.round}`;
	const latest = new Map<string, number>();
	for (const entry of journal) {
		latest.set(keyOf(entry), Math.max(latest.get(keyOf(entry)) ?? entry.attempt, entry.attempt));
	}
	return journal.filter((entry) => entry.attempt === latest.get(keyOf(entry)));
}

/**
 * Adds each run to the run data under the name of its sub-node, after the
 * runs already there. `executionIndex` continues from `firstExecutionIndex`.
 */
export function addSubNodeRuns(
	runData: IRunData,
	runs: SubNodeRun[],
	firstExecutionIndex: number,
): IRunData {
	const tasksByName = new Map(Object.entries(runData));
	runs.forEach((run, index) => {
		run.taskData.executionIndex = firstExecutionIndex + index;
		const tasks = tasksByName.get(run.nodeName) ?? [];
		tasks.push(run.taskData);
		tasksByName.set(run.nodeName, tasks);
	});
	return Object.fromEntries(tasksByName);
}

function toToolTaskData(
	step: StepDetail,
	action: V1Action,
	executionStatus: ExecutionStatus,
): ITaskData {
	// TODO(CET-304): report real run timing. Row timestamps include queue time.
	const startTime = Date.parse(step.createdAt);
	const outputs = step.outputs === null ? undefined : fromStepInputs(step.outputs);

	return {
		startTime,
		executionTime: Math.max(0, Date.parse(step.updatedAt) - startTime),
		executionIndex: 0,
		// The source comes when the run index of the parent is known.
		source: [],
		executionStatus,
		...toToolCallData(action, outputs),
		...(step.error === null
			? {}
			: { error: fromV1ErrorDetails(step.error.name, step.error.message, step.error.details) }),
	};
}

/**
 * The input and the outputs of a tool call. As in engine v1, the run shows
 * only the arguments that the model gave.
 */
export function toToolCallData(
	action: V1Action,
	outputs: INodeExecutionData[][] | undefined,
): Pick<ITaskData, 'inputOverride' | 'data'> {
	return {
		inputOverride: { [action.type]: [[{ json: action.input }]] },
		...(outputs === undefined ? {} : { data: { [action.type]: outputs } }),
	};
}

/** The run of a chat model call or a memory call, with an empty source. */
export function toJournalTaskData(entry: SubNodeRunJournalEntry): ITaskData {
	const run = {
		startTime: entry.startTime,
		executionTime: entry.executionTime,
		executionIndex: 0,
		// The source comes when the run index of the parent is known.
		source: [],
	};

	if (entry.status === 'success') {
		// The shim wrote the v1 output of the call, so it has the v1 shape.
		const output = entry.output as unknown as INodeExecutionData[][];
		return {
			...run,
			executionStatus: 'success',
			// The editor reads the token usage of a chat model call from here.
			data: { [entry.connectionType]: output },
		};
	}

	const { name, message, details } = entry.error;
	return {
		...run,
		executionStatus: 'error',
		error: fromV1ErrorDetails(name, message, details),
	};
}

/**
 * The run that the tool call shows under. As in engine v1, this is the run of
 * the parent step, or for a tool behind an approval node, the last run so far
 * of the approval node.
 */
export function toToolSource(
	parent: ParentRun,
	action: V1Action,
	runsSoFar: Map<string, number>,
): ISourceData {
	const approvalNode = isRecord(action.metadata) ? action.metadata.parentNodeName : undefined;
	if (typeof approvalNode === 'string' && approvalNode !== parent.name) {
		const runs = runsSoFar.get(approvalNode) ?? 1;
		return { previousNode: approvalNode, previousNodeOutput: 0, previousNodeRun: runs - 1 };
	}
	return { previousNode: parent.name, previousNodeOutput: 0, previousNodeRun: parent.run };
}

/**
 * As in engine v1, the source of a sub-node call names no output. A sub-node
 * that names another node as its parent, for example a nested agent that runs
 * in the same step, points to the first run of that node.
 */
export function toJournalSource(parent: ParentRun, parentNode: string | undefined): ISourceData {
	if (parentNode === undefined || parentNode === parent.name) {
		return { previousNode: parent.name, previousNodeRun: parent.run };
	}
	return { previousNode: parentNode, previousNodeRun: 0 };
}

/** Whether the payload of a journal entry is a chat model call or a memory call. */
export function isSubNodeRunJournalEntry(payload: JsonValue): payload is SubNodeRunJournalEntry {
	if (!isRecord(payload) || payload.type !== 'sub-node-run') return false;
	if (typeof payload.node !== 'string' || typeof payload.parentNode !== 'string') return false;
	if (payload.connectionType !== 'ai_languageModel' && payload.connectionType !== 'ai_memory') {
		return false;
	}
	if (typeof payload.startTime !== 'number' || typeof payload.executionTime !== 'number') {
		return false;
	}
	if (payload.status === 'success') return 'output' in payload;
	return payload.status === 'error' && isRecord(payload.error);
}
