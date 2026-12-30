import type { CodeTaskRequest } from '@n8n/backend-services';
import type { CodeTaskResult } from '@n8n/code-task-contract';
import type { CodeTaskErrorEvent } from '@n8n/sandbox-client';
import { createResultError, type Result } from '@n8n/utils/result';

import { consoleEntriesOfFailedTask, writeConsoleEntries } from './console-entries';
import { toTaskError } from './task-error';
import type { CodeTaskOutcome } from './task-outcome';
import { applyTaskResult } from './task-result';

/** Writes the console entries of a finished task to the node console, then applies its result to the execution. */
function handleDoneTask(
	result: CodeTaskResult,
	request: CodeTaskRequest,
): Result<unknown, unknown> {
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
 */
export function handleTaskOutcome(
	outcome: CodeTaskOutcome,
	request: CodeTaskRequest,
): Result<unknown, unknown> {
	return outcome.type === 'done'
		? handleDoneTask(outcome.result, request)
		: handleFailedTask(outcome, request);
}
