import { parseCodeTaskResult, type CodeTaskConsoleEntry } from '@n8n/code-task-contract';
import type { CodeTaskErrorEvent } from '@n8n/sandbox-client';
import type { ExecuteContext } from 'n8n-core';
import type { IExecuteFunctions } from 'n8n-workflow';

/** Returns the console entries of a failed task. Returns none when the task has no valid result. */
export function consoleEntriesOfFailedTask(failure: CodeTaskErrorEvent): CodeTaskConsoleEntry[] {
	const parsed = parseCodeTaskResult(failure.result);
	return parsed.ok ? parsed.result.console.entries : [];
}

type NodeConsole = Pick<ExecuteContext, 'logNodeOutput'>;

/** `IExecuteFunctions` does not declare the node console that the execution contexts of n8n-core have. */
function hasNodeConsole(
	executeFunctions: IExecuteFunctions,
): executeFunctions is IExecuteFunctions & NodeConsole {
	return (
		'logNodeOutput' in executeFunctions && typeof executeFunctions.logNodeOutput === 'function'
	);
}

/**
 * Writes each console entry to the node console, in order.
 * Writes nothing when the execute functions have no node console.
 */
export function writeConsoleEntries(
	entries: CodeTaskConsoleEntry[],
	executeFunctions: IExecuteFunctions,
): void {
	if (hasNodeConsole(executeFunctions)) {
		for (const entry of entries) {
			executeFunctions.logNodeOutput(...entry);
		}
	}
}
