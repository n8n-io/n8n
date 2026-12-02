import { parseCodeTaskResult, type CodeTaskConsoleEntry } from '@n8n/code-task-contract';
import type { ExecuteContext } from 'n8n-core';
import type { IExecuteFunctions } from 'n8n-workflow';

import type { CodeTaskOutcome } from './task-outcome';

function consoleEntriesOf(outcome: CodeTaskOutcome): CodeTaskConsoleEntry[] {
	const parsed = parseCodeTaskResult(outcome.result);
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
 * Writes each console entry of a finished or failed task to the node console, in order.
 * Writes nothing when the task has no valid result or the execute functions have no node console.
 */
export function writeConsoleEntries(
	outcome: CodeTaskOutcome,
	executeFunctions: IExecuteFunctions,
): void {
	if (hasNodeConsole(executeFunctions)) {
		for (const entry of consoleEntriesOf(outcome)) {
			executeFunctions.logNodeOutput(...entry);
		}
	}
}
