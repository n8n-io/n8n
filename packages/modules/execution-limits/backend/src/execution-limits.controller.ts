import {
	ProjectExecutionUsageQueryDto,
	PaginationDto,
	PutInstanceExecutionLimitDto,
	toExecutionUsage,
	toInstanceExecutionLimit,
	toProjectExecutionUsage,
	type ExecutionUsageDto,
	type InstanceExecutionLimitDto,
	type ProjectExecutionUsageDto,
	type ProjectExecutionUsagePage,
} from '@n8n/api-types';
import { loginIdOf } from '@n8n/backend-services';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Get,
	GlobalScope,
	Licensed,
	Param,
	ProjectScope,
	Put,
	Query,
	RestController,
} from '@n8n/decorators';

import { ExecutionLimitsService } from './execution-limits.service';

@RestController('/execution-limits')
export class ExecutionLimitsController {
	constructor(private readonly executionLimitsService: ExecutionLimitsService) {}

	@Get('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async getInstanceLimit(): Promise<InstanceExecutionLimitDto> {
		return toInstanceExecutionLimit(await this.executionLimitsService.getSettings());
	}

	@Get('/instance/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async getInstanceUsage(): Promise<ExecutionUsageDto> {
		const { usage, maxExecutions } = await this.executionLimitsService.getInstanceUsage();

		return toExecutionUsage(usage, maxExecutions);
	}

	// Routes register in declaration order, so this route must stay above any `/projects/:projectId` route.
	@Get('/projects/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async listProjectUsage(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Query query: PaginationDto,
	): Promise<ProjectExecutionUsagePage> {
		const { items, count } = await this.executionLimitsService.listProjectUsage({
			offset: query.skip,
			limit: query.take,
		});

		return {
			count,
			data: items.map(({ projectId, usage, limits }) =>
				toProjectExecutionUsage(projectId, usage, limits),
			),
		};
	}

	@Get('/projects/:projectId/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ProjectScope('projectExecutionLimit:read')
	async getProjectUsage(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Param('projectId') projectId: string,
		@Query query: ProjectExecutionUsageQueryDto,
	): Promise<ProjectExecutionUsageDto> {
		const { usage, limits } = await this.executionLimitsService.getProjectUsage(
			projectId,
			query.period,
		);

		return toProjectExecutionUsage(projectId, usage, limits);
	}

	@Put('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async putInstanceLimit(
		req: AuthenticatedRequest,
		_res: unknown,
		@Body dto: PutInstanceExecutionLimitDto,
	): Promise<InstanceExecutionLimitDto> {
		const saved = await this.executionLimitsService.updateSettings(
			{
				periodUnit: dto.periodUnit,
				instanceMaxExecutions: dto.maxExecutions,
				defaultProjectMaxExecutions: dto.defaultProjectMaxExecutions,
			},
			req.user.id,
			loginIdOf(req.ctx),
		);

		return toInstanceExecutionLimit(saved);
	}
}
