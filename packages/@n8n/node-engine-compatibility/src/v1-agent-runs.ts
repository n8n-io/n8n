/**
 * The runs that an agent step makes under it, as engine v1 reports them: one
 * run for each tool call, chat model call and memory call, keyed by the name
 * of the sub-node. Read path only.
 *
 * A tool call is a spawned step. A chat model call or a memory call is an
 * entry of the step journal. Each run names the agent step as its source, so
 * the logs panel shows it under the agent.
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
 * @param statusOf The v1 status of a step, `undefined` for a step that v1 does not report.
 * @param nameOf The name of the graph node of a step.
 */
export function toSubNodeRuns(
	steps: StepDetail[],
	journal: StepJournalEntryDetail[],
	statusOf: (step: StepDetail) => ExecutionStatus | undefined,
	nameOf: (step: StepDetail) => string | undefined,
): SubNodeRun[] {
	const stepsById = new Map(steps.map((step) => [step.id, step]));
	const parentOf = (stepId: string | null | undefined) => {
		const parent = stepId ? stepsById.get(stepId) : undefined;
		if (!parent || statusOf(parent) === undefined) return undefined;
		const name = nameOf(parent);
		return name === undefined ? undefined : { step: parent, name };
	};

	const runs: SubNodeRun[] = [];

	for (const step of steps) {
		if (!isSpawnedStepDetail(step)) continue;
		const executionStatus = statusOf(step);
		if (executionStatus === undefined) continue;
		const parent = parentOf(step.declaringStepId);
		if (!parent) continue;
		const action = isV1Action(step.actionContext) ? step.actionContext : undefined;
		if (!action) continue;

		runs.push({
			nodeName: action.nodeName,
			parentStep: parent.step,
			toolStep: step,
			taskData: toToolTaskData(step, action, executionStatus, parent),
		});
	}

	for (const entry of journal) {
		if (!isSubNodeRunJournalEntry(entry.payload)) continue;
		const parent = parentOf(entry.stepId);
		if (!parent) continue;

		runs.push({
			nodeName: entry.payload.node,
			parentStep: parent.step,
			taskData: toJournalTaskData(entry.payload, parent),
		});
	}

	// Stable: a tie keeps tool steps in their order, then journal entries in theirs.
	return runs.sort((a, b) => a.taskData.startTime - b.taskData.startTime);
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
	parent: { step: StepDetail; name: string },
): ITaskData {
	// TODO(CET-304): report real run timing. Row timestamps include queue time.
	const startTime = Date.parse(step.createdAt);
	const outputs = step.outputs === null ? undefined : fromStepInputs(step.outputs);

	return {
		startTime,
		executionTime: Math.max(0, Date.parse(step.updatedAt) - startTime),
		executionIndex: 0,
		source: [toToolSource(parent)],
		executionStatus,
		// As in engine v1, the run shows only the arguments that the model gave.
		inputOverride: { [action.type]: [[{ json: action.input }]] },
		...(outputs === undefined ? {} : { data: { [action.type]: outputs } }),
		...(step.error === null
			? {}
			: { error: fromV1ErrorDetails(step.error.name, step.error.message, step.error.details) }),
	};
}

function toJournalTaskData(
	entry: SubNodeRunJournalEntry,
	parent: { step: StepDetail; name: string },
): ITaskData {
	const run = {
		startTime: entry.startTime,
		executionTime: entry.executionTime,
		executionIndex: 0,
		// As in engine v1, the source of a sub-node call names no output. A
		// sub-node of a nested agent names that agent, which has no step of its
		// own. Its run index is not known, so the run points to the first one.
		source: [
			{
				previousNode: entry.parentNode,
				previousNodeRun: entry.parentNode === parent.name ? parent.step.iteration : 0,
			},
		],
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

/** The run of the agent step that declared the tool call, which is the run at its iteration. */
function toToolSource({ step, name }: { step: StepDetail; name: string }): ISourceData {
	return { previousNode: name, previousNodeOutput: 0, previousNodeRun: step.iteration };
}

function isSubNodeRunJournalEntry(payload: JsonValue): payload is SubNodeRunJournalEntry {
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
