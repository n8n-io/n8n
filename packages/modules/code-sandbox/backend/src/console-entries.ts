import { parseCodeTaskResult, type CodeTaskConsoleEntry } from '@n8n/code-task-contract';
import type { ExecuteContext } from 'n8n-core';

import type { CodeTaskOutcome } from './task-outcome';

function consoleEntriesOf(outcome: CodeTaskOutcome): CodeTaskConsoleEntry[] {
	const parsed = parseCodeTaskResult(outcome.result);
	return parsed.ok ? parsed.result.console.entries : [];
}

/**
 * Writes each console entry of a finished or failed task to the node console, in order.
 * Writes nothing when the task has no valid result.
 */
export function writeConsoleEntries(
	outcome: CodeTaskOutcome,
	context: Pick<ExecuteContext, 'logNodeOutput'>,
): void {
	for (const entry of consoleEntriesOf(outcome)) {
		context.logNodeOutput(...entry);
	}
}
