import type { PolicyViolation } from './schemas/policy-violation.schema';

export type WorkflowTransferResult =
	/** The destination's policy refused the republish, so the move unpublished the workflow. */
	| { unpublishReasons: PolicyViolation[] }
	/** The republish failed for another reason, so the workflow is unpublished. */
	| { error: { name: string; message: string } }
	| { reviewRequired: true };

export type UnpublishedWorkflow = {
	id: string;
	name: string;
} & WorkflowTransferResult;

/** Response of `PUT /projects/:projectId/folders/:folderId/transfer`. */
export type FolderTransferResult = {
	unpublishedWorkflows: UnpublishedWorkflow[];
};
