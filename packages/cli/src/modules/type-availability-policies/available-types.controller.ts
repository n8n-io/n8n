import type { AvailableTypesResponse } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import { Get, Licensed, Param, ProjectScope, RestController } from '@n8n/decorators';
import type { Request, Response } from 'express';

import { NODE_TYPES_KIND } from './constants';
import { TypeAvailabilityPolicyService } from './type-availability-policy.service';

/**
 * The effective node type set for one project — the builder UI's only source for what a member
 * may use and why. Gated on `project:read`: per the RFC, reading effective availability takes
 * only project membership, while authoring the policy stays with project admins.
 *
 * Kept out of `TypeAvailabilityPolicyProjectController` because that controller's whole surface
 * is admin-gated, and this is the one read every member makes.
 */
@RestController('/projects/:projectId/available-types')
export class AvailableTypesController {
	constructor(private readonly service: TypeAvailabilityPolicyService) {}

	@Get('/')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ProjectScope('project:read')
	async getAvailableTypes(
		_req: Request,
		_res: Response,
		@Param('projectId') projectId: string,
	): Promise<AvailableTypesResponse> {
		return await this.service.availabilityFor(NODE_TYPES_KIND, projectId);
	}
}
