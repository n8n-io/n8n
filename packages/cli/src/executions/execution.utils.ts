import type { IExecutionResponse } from '@n8n/db';
import type { IWorkflowBase, WorkflowExecuteMode } from 'n8n-workflow';

/** Execution storage keeps the version ID separate from the workflow snapshot. */
export function getWorkflowDataForRun({
	workflowData,
	workflowVersionId,
}: Pick<IExecutionResponse, 'workflowData' | 'workflowVersionId'>): IWorkflowBase {
	return workflowVersionId ? { ...workflowData, versionId: workflowVersionId } : workflowData;
}

/**
 * Determines the active status of a workflow from workflow data.
 *
 * This function handles backward compatibility:
 * - Newer workflow data uses `activeVersionId` (string = active, null/undefined = inactive)
 * - Older workflow data (before activeVersionId was introduced) falls back to the `active` boolean field
 *
 * @param workflowData - Workflow data
 * @returns true if the workflow should be considered active, false otherwise
 */
export function getWorkflowActiveStatusFromWorkflowData(workflowData: IWorkflowBase): boolean {
	return !!workflowData.activeVersionId || workflowData.active;
}

/**
 * Determines if an execution mode is manual or chat.
 *
 * Manual and chat executions use draft sub-workflows to enable
 * iterating on sub-workflows without requiring them to be published.
 *
 * Note: Test webhooks use 'manual' execution mode, so they also use draft versions.
 * Production webhooks use 'webhook' execution mode and use published versions.
 */
export function isManualOrChatExecution(executionMode?: string): boolean {
	if (!executionMode) return false;
	return ['manual', 'chat'].includes(executionMode);
}

/**
 * Whether a person asked for this run. Anything outside this set either carries
 * no user at all, or carries the publishing user that `WorkflowPublisherService`
 * attaches for attribution — and a stand-in for "who owns this workflow" must
 * not be read as "who asked for this".
 *
 * Deliberately broader than {@link isManualOrChatExecution}: a retry and an
 * evaluation are started by a real user too, and both carried a `userId` long
 * before any of this existed.
 */
export function isUserInitiated(executionMode: WorkflowExecuteMode | undefined): boolean {
	if (!executionMode) return false;
	return (['manual', 'chat', 'retry', 'evaluation'] as WorkflowExecuteMode[]).includes(
		executionMode,
	);
}
