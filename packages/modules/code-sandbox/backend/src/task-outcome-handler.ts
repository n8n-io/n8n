import type { CodeTaskRequest } from '@n8n/backend-services';
import type { CodeTaskDoneEvent, CodeTaskErrorEvent } from '@n8n/sandbox-client';
import { createResultError, type Result } from '@n8n/utils/result';

import { consoleEntriesOfFailedTask, writeConsoleEntries } from './console-entries';
import { toTaskError } from './task-error';
import type { CodeTaskOutcome } from './task-outcome';
import { applyTaskResult, readTaskResult } from './task-result';

/** Writes the console entries of a finished task to the node console, then applies its result to the execution. */
function handleDoneTask(
	done: CodeTaskDoneEvent,
	request: CodeTaskRequest,
): Result<unknown, unknown> {
	const result = readTaskResult(done);
	writeConsoleEntries(result.console.entries, request.executeFunctions);
	return applyTaskResult(result, request);
}

/** Writes the console entries of a failed task to the node console, then returns its error. */
function handleFailedTask(
	failure: CodeTaskErrorEvent,
	request: CodeTaskRequest,
): Result<unknown, unknown> {
	writeConsoleEntries(consoleEntriesOfFailedTask(failure), request.executeFunctions);
	return createResultError(toTaskError(failure));
}

/**
 * Writes the console entries of the task to the node console, then returns its result or its error.
 * A finished task also writes its custom data and its static data to the execution.
 *
 * @throws {CodeTaskResultTooLargeError} when the result file of a finished task exceeds the inline limit
 * @throws {InvalidCodeTaskFileError} when the result file of a finished task is missing or not valid
 */
export function handleTaskOutcome(
	outcome: CodeTaskOutcome,
	request: CodeTaskRequest,
): Result<unknown, unknown> {
	return outcome.type === 'done'
		? handleDoneTask(outcome, request)
		: handleFailedTask(outcome, request);
}
