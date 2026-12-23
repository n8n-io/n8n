import type { PolicyViolation } from '@n8n/api-types';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { WorkflowSourceCompileFailureReason } from './workflow-source-compiler';
import { isOutsideThreadProjectError } from '../../errors/outside-thread-project.error';
import { isWorkflowEditorLockedError } from '../../errors/workflow-editor-locked.error';
import { isWorkflowNotFoundError } from '../../errors/workflow-not-found.error';
import { WorkflowSaveConflictError } from '../../errors/workflow-save-conflict.error';
import { POLICY_REFUSAL_REASON, createRemediation } from '../../workflow-loop/remediation';
import type { RemediationMetadata } from '../../workflow-loop/workflow-loop-state';
import { parsePolicyRefusal, policyRefusalGuidance } from '../shared/policy-refusal';

export const INVALID_WORKFLOW_ID_GUIDANCE =
	'Run workflow_builder_build_workflow through call_tool again with the same filePath and omit workflowId to create a new workflow only if that value was never a real n8n workflow id (for example an SDK slug). ' +
	'If you meant an existing workflow, confirm the id by running list_workflows through call_tool first — missing and inaccessible look the same. ' +
	'workflowId must be a real n8n workflow id from a prior workflow_builder_build_workflow or list_workflows tool result — never the first argument of workflow(slug, name).';

function getFailureText(error: unknown): string {
	return getErrorMessage(error).toLowerCase();
}

function isCredentialSaveFailure(text: string): boolean {
	if (!text.includes('credential')) return false;

	return (
		text.includes('not found') ||
		text.includes('missing') ||
		text.includes('not accessible') ||
		text.includes('no access') ||
		text.includes('do not have access') ||
		text.includes("don't have access") ||
		text.includes('not shared') ||
		text.includes('unauthorized')
	);
}

function isPermissionSaveFailure(text: string): boolean {
	return (
		text.includes('blocked by admin') ||
		text.includes('read-only') ||
		text.includes('permission') ||
		text.includes('forbidden') ||
		text.includes('not authorized')
	);
}

export function createCodeFixableRemediation(input: {
	reason: string;
	guidance: string;
}): RemediationMetadata {
	return createRemediation({
		category: 'code_fixable',
		shouldEdit: true,
		reason: input.reason,
		guidance: input.guidance,
	});
}

export function createWorkflowModifiedExternallyRemediation(): RemediationMetadata {
	return createCodeFixableRemediation({
		reason: 'workflow_modified_externally',
		guidance:
			'The workflow was modified outside this conversation since your last save (canvas edit, setup, credential change, or version revert). Run get_workflow_as_code through call_tool with workflowId: it regenerates the bound source file from the saved workflow. Re-apply your intended change in that file with workspace_str_replace_file, then run workflow_builder_build_workflow through call_tool again with the same filePath. If get_workflow_as_code reports status "conflict", the file still holds your unbuilt edits on top of the old version: delete the file, run get_workflow_as_code through call_tool again, and re-apply the change before building.',
	});
}

export function createWorkflowLockedByEditorRemediation(): RemediationMetadata {
	return createRemediation({
		category: 'blocked',
		shouldEdit: false,
		reason: 'workflow_locked_by_editor',
		guidance:
			'The workflow could not be saved because someone is editing it in the n8n editor right now — saving would overwrite their work. Stop editing the source and tell the user to finish or close their editing session, then retry.',
	});
}

export function createSaveFailureRemediation(
	error: unknown,
	hasBoundWorkflowId: boolean,
): RemediationMetadata {
	return saveFailureRemediation(error, hasBoundWorkflowId, parsePolicyRefusal(error));
}

export interface SaveFailure {
	remediation: RemediationMetadata;
	/** `null` when the save was not refused by a policy. */
	violations: PolicyViolation[] | null;
}

/** For a failed save: the remediation for the model and the policy violations for the chat. */
export function describeSaveFailure(error: unknown, hasBoundWorkflowId: boolean): SaveFailure {
	const violations = parsePolicyRefusal(error);
	return { remediation: saveFailureRemediation(error, hasBoundWorkflowId, violations), violations };
}

function saveFailureRemediation(
	error: unknown,
	hasBoundWorkflowId: boolean,
	policyViolations: PolicyViolation[] | null,
): RemediationMetadata {
	if (error instanceof WorkflowSaveConflictError) {
		return createWorkflowModifiedExternallyRemediation();
	}

	if (isWorkflowEditorLockedError(error)) {
		return createWorkflowLockedByEditorRemediation();
	}

	if (isOutsideThreadProjectError(error)) {
		return createRemediation({
			category: 'blocked',
			shouldEdit: false,
			reason: 'workflow_outside_thread_project',
			guidance:
				"The workflow is outside this conversation's project, so this conversation cannot change it. Stop editing and tell the user to start a conversation in the project that owns the workflow.",
		});
	}

	if (policyViolations) {
		return createRemediation({
			category: 'code_fixable',
			shouldEdit: false,
			reason: POLICY_REFUSAL_REASON,
			guidance: policyRefusalGuidance(policyViolations),
		});
	}

	const text = getFailureText(error);

	if (isCredentialSaveFailure(text)) {
		return createRemediation({
			category: 'needs_setup',
			shouldEdit: false,
			reason: 'workflow_save_credential_setup_required',
			guidance:
				'Workflow save failed because a credential is missing or inaccessible. Stop code edits and route the workflow through setup.',
		});
	}

	if (isWorkflowNotFoundError(error)) {
		if (hasBoundWorkflowId) {
			return createRemediation({
				category: 'blocked',
				shouldEdit: false,
				reason: 'bound_workflow_not_found',
				guidance:
					'The saved workflow bound to this source file no longer exists. Stop editing this source and explain that the workflow must be restored or a new build started.',
			});
		}

		return createRemediation({
			category: 'blocked',
			shouldEdit: false,
			reason: 'workflow_id_not_found',
			guidance: INVALID_WORKFLOW_ID_GUIDANCE,
		});
	}

	if (isPermissionSaveFailure(text)) {
		return createRemediation({
			category: 'blocked',
			shouldEdit: false,
			reason: 'workflow_save_permission_blocked',
			guidance:
				'Workflow save is blocked by permissions or read-only instance configuration. Stop editing and explain the blocker to the user.',
		});
	}

	return createCodeFixableRemediation({
		reason: 'workflow_save_failed',
		guidance:
			'The workflow did not save. Edit the workspace source file using the returned filePath, then run workflow_builder_build_workflow through call_tool again with the same filePath.',
	});
}

export function createSourceCompileRemediation(input: {
	reason: WorkflowSourceCompileFailureReason;
	editable: boolean;
}): RemediationMetadata {
	if (!input.editable) {
		return createRemediation({
			category: 'blocked',
			shouldEdit: false,
			reason: input.reason,
			guidance:
				'The workflow source could not be built because the Instance AI sandbox is unavailable. Stop editing and explain the infrastructure blocker to the user.',
		});
	}

	const isWorkflowJsonFailure =
		input.reason === 'workflow_json_parse_failed' || input.reason === 'workflow_json_invalid';

	return createCodeFixableRemediation({
		reason: input.reason,
		guidance: isWorkflowJsonFailure
			? 'Edit the workspace WorkflowJSON file using filePath, then run workflow_builder_build_workflow through call_tool again with the same filePath.'
			: 'Edit the workspace source file using filePath, then run workflow_builder_build_workflow through call_tool again with the same filePath.',
	});
}
