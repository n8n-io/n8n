import {
	AssistantUsageProjectsQueryDto,
	AssistantUsageQueryDto,
	AssistantUsageUsersQueryDto,
	type AssistantUsageProjectsResponse,
	type AssistantUsageResponse,
	type AssistantUsageUsersResponse,
} from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Licensed, Query, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { assertAssistantUsageRange } from './assistant-usage-range';
import { AssistantUsageService } from './assistant-usage.service';

/**
 * Usage of the n8n Assistant by the users of this instance, for admins. The usage
 * is a page of Insights, so it has the same license and history limit as the Insights dashboard.
 */
@RestController('/assistant/usage')
export class AssistantUsageController {
	constructor(
		private readonly usageService: AssistantUsageService,
		private readonly licenseState: LicenseState,
	) {}

	@Get('/')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	async getUsage(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantUsageQueryDto,
	): Promise<AssistantUsageResponse> {
		assertAssistantUsageRange(query, this.licenseState);
		return await this.usageService.getUsage(query);
	}

	@Get('/users')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	async getUsers(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantUsageUsersQueryDto,
	): Promise<AssistantUsageUsersResponse> {
		assertAssistantUsageRange(query, this.licenseState);
		return await this.usageService.getUsers(query);
	}

	@Get('/projects')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	async getProjects(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantUsageProjectsQueryDto,
	): Promise<AssistantUsageProjectsResponse> {
		assertAssistantUsageRange(query, this.licenseState);
		return await this.usageService.getProjects(query);
	}
}
