import { LicenseState } from '@n8n/backend-common';
import type {
	AfterProjectDeleted,
	ProjectDeletion,
	ProjectMutationHooks,
} from '@n8n/backend-services';
import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { ExecutionLimitAssignmentService } from './execution-limit-assignment.service';

/**
 * Keeps the policy assignments in step with the projects. A delete also runs without a licence,
 * because a limit set under an earlier licence still exists.
 */
@Service()
export class ExecutionLimitProjectHooks implements Partial<ProjectMutationHooks> {
	constructor(
		private readonly licenseState: LicenseState,
		private readonly assignmentService: ExecutionLimitAssignmentService,
	) {}

	async beforeProjectDeleted(
		{ projectId, userId, loginId }: ProjectDeletion,
		ctx: OperationContext,
	): Promise<AfterProjectDeleted | undefined> {
		return await this.assignmentService.removePolicyOfDeletedProject(
			projectId,
			userId,
			loginId,
			ctx,
		);
	}

	async afterTeamProjectCreated(projectId: string): Promise<void> {
		if (!this.licenseState.isExecutionLimitsLicensed()) return;

		await this.assignmentService.assignPolicyToNewProject(projectId);
	}
}
