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

import { isByteCount } from './task-output-download';

/** The max size of a result file that n8n asks the code daemon to send inline. */
export const MAX_INLINE_RESULT_BYTES = 1024 * 1024;

/** The max size of a result file that n8n downloads. It is the default max output size of the code daemon. */
export const MAX_RESULT_BYTES = 64 * 1024 * 1024;

/** Downloads the content of an output file of a finished task. */
export type DownloadTaskOutput = (file: CodeTaskOutput) => Promise<Buffer>;

export class CodeTaskResultTooLargeError extends UserError {
	constructor(sizeBytes: number) {
		super('The result of the code is too large for the code sandbox', {
			description: `Return less data from the code. The max is ${MAX_RESULT_BYTES / 1024 / 1024} MiB.`,
			extra: { sizeBytes, maxBytes: MAX_RESULT_BYTES },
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

/**
 * Returns the result file of a task whose event has no inline result.
 * The sandbox must leave a result file out of the event only when the file is over the inline max.
 *
 * @throws {InvalidCodeTaskFileError} when the result file is missing, has no valid size, or is small enough for the event
 * @throws {CodeTaskResultTooLargeError} when the result file exceeds the download limit
 */
function downloadableResultFileOf(done: CodeTaskDoneEvent): CodeTaskOutput {
	const file = resultFileOf(done);
	if (!isByteCount(file.size)) {
		throw invalidResultFile('The result file has no valid size.');
	}
	if (file.size <= MAX_INLINE_RESULT_BYTES) {
		throw invalidResultFile('The task event has no inline result.');
	}
	if (file.size > MAX_RESULT_BYTES) {
		throw new CodeTaskResultTooLargeError(file.size);
	}

	return file;
}

/** @throws {InvalidCodeTaskFileError} when the content is not JSON */
function parseResultFile(content: Buffer): unknown {
	try {
		return JSON.parse(content.toString()) as unknown;
	} catch {
		throw invalidResultFile('The result file is not valid JSON.');
	}
}

async function downloadResult(
	done: CodeTaskDoneEvent,
	downloadOutput: DownloadTaskOutput,
): Promise<unknown> {
	return parseResultFile(await downloadOutput(downloadableResultFileOf(done)));
}

function hasInlineResult(done: CodeTaskDoneEvent) {
	return done.result !== null && done.result !== undefined;
}

/**
 * Returns the validated result of a finished task. Takes the inline result of the event.
 * Downloads the result file when the event has no inline result.
 *
 * @throws {CodeTaskResultTooLargeError} when the result file exceeds the download limit
 * @throws {InvalidCodeTaskFileError} when the result file is missing or not valid
 */
export async function readTaskResult(
	done: CodeTaskDoneEvent,
	downloadOutput: DownloadTaskOutput,
): Promise<CodeTaskResult> {
	const content = hasInlineResult(done) ? done.result : await downloadResult(done, downloadOutput);
	const parsed = parseCodeTaskResult(content);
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
