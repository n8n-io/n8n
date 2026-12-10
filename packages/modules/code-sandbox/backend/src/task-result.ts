import type { CodeTaskRequest } from '@n8n/backend-services';
import {
	InvalidCodeTaskFileError,
	parseCodeTaskResult,
	TASK_RESULT_PATH,
	type CodeTaskResult,
} from '@n8n/code-task-contract';
import { UserError, WrappedExecutionError } from '@n8n/errors';
import type { CodeTaskDoneEvent, CodeTaskOutput } from '@n8n/sandbox-client';
import { createResultError, createResultOk, type Result } from '@n8n/utils/result';
import { setAllWorkflowExecutionMetadata } from 'n8n-core';
import type { IDataObject } from 'n8n-workflow';

// TODO(CET-1335): download a result that is larger than this size.
/** The max size of a result file that n8n asks the code daemon to send inline. */
export const MAX_INLINE_RESULT_BYTES = 1024 * 1024;

export class CodeTaskResultTooLargeError extends UserError {
	constructor(sizeBytes: number) {
		super('The result of the code is too large for the code sandbox', {
			description: `Return less data from the code. The max is ${MAX_INLINE_RESULT_BYTES / 1024 / 1024} MiB.`,
			extra: { sizeBytes, maxBytes: MAX_INLINE_RESULT_BYTES },
		});
	}
}

const invalidResultFile = (problem: string) =>
	new InvalidCodeTaskFileError('task result', [problem]);

/** Returns the output files of a finished task. An event with no list of outputs has no output files. */
export function taskOutputsOf(done: CodeTaskDoneEvent): CodeTaskOutput[] {
	return Array.isArray(done.outputs) ? done.outputs : [];
}

/** @throws {InvalidCodeTaskFileError} when the task has no result file */
function resultFileOf(done: CodeTaskDoneEvent): CodeTaskOutput {
	const file = taskOutputsOf(done).find((output) => output.path === TASK_RESULT_PATH);
	if (!file) {
		throw invalidResultFile('The task has no result file.');
	}

	return file;
}

/** The sandbox must leave a result file out of the event only when the file is over the inline max. */
function missingInlineResultError(file: CodeTaskOutput) {
	return file.size > MAX_INLINE_RESULT_BYTES
		? new CodeTaskResultTooLargeError(file.size)
		: invalidResultFile('The task event has no inline result.');
}

function inlineResultOf(done: CodeTaskDoneEvent): unknown {
	if (done.result === null || done.result === undefined) {
		throw missingInlineResultError(resultFileOf(done));
	}

	return done.result;
}

/**
 * Returns the validated inline result of a finished task.
 *
 * @throws {CodeTaskResultTooLargeError} when the omitted result file exceeds the inline limit
 * @throws {InvalidCodeTaskFileError} when the result file is missing or not valid
 */
export function readTaskResult(done: CodeTaskDoneEvent): CodeTaskResult {
	const parsed = parseCodeTaskResult(inlineResultOf(done));
	if (!parsed.ok) {
		throw parsed.error;
	}

	return parsed.result;
}

type TaskResultTarget = Pick<CodeTaskRequest, 'runExecutionData' | 'workflow'>;

function applyCustomData(
	customData: Record<string, string> | undefined,
	runExecutionData: TaskResultTarget['runExecutionData'],
) {
	if (customData) {
		setAllWorkflowExecutionMetadata(runExecutionData, customData);
	}
}

/** Static data is present only when the code changed it. */
function applyStaticData(
	staticData: Record<string, unknown> | undefined,
	workflow: TaskResultTarget['workflow'],
) {
	if (staticData) {
		workflow.overrideStaticData(staticData as IDataObject);
	}
}

/**
 * Writes the custom data and the static data of a successful task to the
 * execution, and returns what the code returned. A failed task changes
 * nothing and returns the user error.
 *
 * @throws {InvalidExecutionMetadataError} when the execution cannot store the custom data.
 * The static data is written before.
 */
export function applyTaskResult(
	result: CodeTaskResult,
	{ runExecutionData, workflow }: TaskResultTarget,
): Result<unknown, WrappedExecutionError> {
	if (result.status === 'error') {
		return createResultError(new WrappedExecutionError(result.error));
	}

	// Apply static data first, so a custom data error does not discard it.
	applyStaticData(result.staticData, workflow);
	applyCustomData(result.customData, runExecutionData);

	return createResultOk(result.result);
}
