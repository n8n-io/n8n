import type { WorkflowExecuteMode } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

export interface ScopeKey {
	value: string;
	/** If true, n8n releases the scope after the task. */
	singleUse: boolean;
}

/** The start of the scope keys of all runs of the execution. */
export function executionScopePrefix(executionId: string, mode: WorkflowExecuteMode): string {
	return mode === 'manual' ? `e:${executionId}:manual:run:` : `e:${executionId}:run:`;
}

/** Builds the scope key of one run of an execution. */
export function buildRunScopeKey(
	executionId: string,
	mode: WorkflowExecuteMode,
	runId: string,
): ScopeKey {
	return { value: `${executionScopePrefix(executionId, mode)}${runId}`, singleUse: false };
}

/** Builds a new scope key for one task that has no execution. */
export function buildSingleUseScopeKey(): ScopeKey {
	return { value: `r:${randomUUID()}`, singleUse: true };
}
