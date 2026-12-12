import type { WorkflowExecuteMode } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

export interface ScopeKey {
	value: string;
	/** If true, n8n releases the scope after the task. */
	singleUse: boolean;
	/** The execution of the scope. A single-use scope has none. */
	executionId?: string;
	/** If true, the execution id is unique without the instance id, so all instances share the scope. */
	hasGloballyUniqueExecutionId?: boolean;
}

export function buildExecutionScopeKey(
	executionId: string | undefined,
	mode: WorkflowExecuteMode,
	hasGloballyUniqueExecutionId?: boolean,
): ScopeKey {
	if (!executionId) return { value: `r:${randomUUID()}`, singleUse: true };

	const value = mode === 'manual' ? `e:${executionId}:manual` : `e:${executionId}`;

	return { value, singleUse: false, executionId, hasGloballyUniqueExecutionId };
}
