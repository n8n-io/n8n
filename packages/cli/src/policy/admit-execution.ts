import type { ProjectType } from '@n8n/api-types';
import { isEntityNotFoundError, type Project } from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import type { IWorkflowBase, WorkflowExecuteMode, WorkflowExecutionSource } from 'n8n-workflow';

import type { OwnershipService } from '@/services/ownership.service';

import type { PolicyEnforcementService } from './policy-enforcement.service';

export type ExecutionToAdmit = {
	workflow: Pick<IWorkflowBase, 'id' | 'name'>;
	mode: WorkflowExecuteMode;
	source?: WorkflowExecutionSource;
	/** The owner project, when the caller knows it. An empty ID counts as unknown. */
	projectId?: string;
	/** With `projectId`, skips the owner project lookup. */
	projectType?: ProjectType;
};

/**
 * Enforces the `executionAdmission` policy for an engine v1 run that has no execution row yet.
 * A refusal throws. The returned token is required to create the run's execution row.
 *
 * Looks up the owner project only when a check is registered and the caller does not supply
 * the project ID and type, so an absent feature costs no query.
 */
export async function admitExecution(
	policyEnforcementService: PolicyEnforcementService,
	ownershipService: OwnershipService,
	{ workflow, mode, source, projectId, projectType }: ExecutionToAdmit,
): Promise<PolicyCleared<'executionAdmission'>> {
	const supplied = projectId ? { id: projectId, type: projectType ?? null } : null;
	// Without a supplied type, take the ID and type from one project, so they never disagree.
	const owner: { id: string; type: ProjectType | null } | null =
		supplied?.type || !policyEnforcementService.hasChecksFor('executionAdmission')
			? supplied
			: ((await findOwnerProject(ownershipService, workflow.id)) ?? supplied);

	return await policyEnforcementService.enforceExecutionAdmission(
		{
			artifact: { kind: 'workflow', id: workflow.id, name: workflow.name },
			projectId: owner?.id ?? null,
			projectType: owner?.type ?? null,
			mode,
			source: source ?? null,
			engine: 'v1',
		},
		{ kind: 'system', reason: 'execution' },
	);
}

/** Null when the workflow has no owner project, for example an unsaved workflow. */
async function findOwnerProject(
	ownershipService: OwnershipService,
	workflowId: string,
): Promise<Pick<Project, 'id' | 'type'> | null> {
	if (!workflowId) return null;

	try {
		return await ownershipService.getWorkflowProjectCached(workflowId);
	} catch (error) {
		if (isEntityNotFoundError(error)) return null;
		throw error;
	}
}
