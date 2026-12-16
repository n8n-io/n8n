import type { AvailableCredentialTypesResponse } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import { Get, Licensed, Param, ProjectScope, RestController } from '@n8n/decorators';
import type { Request, Response } from 'express';

import { CREDENTIAL_TYPES_KIND } from './constants';
import { TypeAvailabilityPolicyService } from './type-availability-policy.service';

/**
 * The effective credential type set for one project — the builder UI's only source for what a
 * member may use and why. Gated on `project:read`, same as `AvailableTypesController`: reading
 * effective availability takes only project membership, while authoring the policy takes
 * `credentialTypePolicy:manage`.
 *
 * Kept out of `CredentialTypePolicyProjectController` because that controller's whole surface is
 * admin-gated, and this is the one read every member makes.
 */
@RestController('/projects/:projectId/available-credential-types')
export class AvailableCredentialTypesController {
	constructor(private readonly service: TypeAvailabilityPolicyService) {}

	@Get('/')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ProjectScope('project:read')
	async getAvailableCredentialTypes(
		_req: Request,
		_res: Response,
		@Param('projectId') projectId: string,
	): Promise<AvailableCredentialTypesResponse> {
		return await this.service.availabilityFor(CREDENTIAL_TYPES_KIND, projectId);
	}
}
