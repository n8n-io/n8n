import type { AvailableCredentialTypesResponse, AvailableTypesResponse } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import { isEntityNotFoundError, type Project } from '@n8n/db';
import { Get, Licensed, Param, ProjectScope, RestController } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';
import type { Request, Response } from 'express';

import { OwnershipService } from '@/services/ownership.service';

import { CREDENTIAL_TYPES_KIND, NODE_TYPES_KIND } from './constants';
import { TypeAvailabilityPolicyService } from './type-availability-policy.service';

/**
 * The effective type sets of a workflow's home project, for a user who can open the workflow
 * but has no role in that project, such as a user the workflow is shared with. The policy checks
 * judge the workflow against its home project, so the builder must show that project's policy.
 *
 * Same answers as `AvailableTypesController` and `AvailableCredentialTypesController`. The
 * response never names the home project.
 */
@RestController('/workflows')
export class WorkflowAvailableTypesController {
	constructor(
		private readonly service: TypeAvailabilityPolicyService,
		private readonly ownershipService: OwnershipService,
	) {}

	@Get('/:workflowId/available-types')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ProjectScope('workflow:read')
	async getAvailableTypes(
		_req: Request,
		_res: Response,
		@Param('workflowId') workflowId: string,
	): Promise<AvailableTypesResponse> {
		const project = await this.getHomeProject(workflowId);
		return await this.service.availabilityFor(NODE_TYPES_KIND, project.id);
	}

	@Get('/:workflowId/available-credential-types')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ProjectScope('workflow:read')
	async getAvailableCredentialTypes(
		_req: Request,
		_res: Response,
		@Param('workflowId') workflowId: string,
	): Promise<AvailableCredentialTypesResponse> {
		const project = await this.getHomeProject(workflowId);
		return await this.service.availabilityFor(CREDENTIAL_TYPES_KIND, project.id);
	}

	/** A user with a global scope passes the access check before the workflow lookup. */
	private async getHomeProject(workflowId: string): Promise<Project> {
		try {
			return await this.ownershipService.getWorkflowProjectCached(workflowId);
		} catch (error) {
			if (isEntityNotFoundError(error)) {
				throw new NotFoundError(`Workflow with ID "${workflowId}" not found.`);
			}
			throw error;
		}
	}
}
