import {
	PaginationDto,
	PutExecutionLimitScopePolicyDto,
	PutInstanceExecutionLimitDto,
	toExecutionLimitScopePolicy,
	toExecutionUsage,
	toProjectExecutionUsage,
	toProjectExecutionUsageListItem,
	type ExecutionLimitScopePolicyDto,
	type ExecutionUsageDto,
	type InstanceExecutionLimitDto,
	type ProjectExecutionUsageDto,
	type ProjectExecutionUsagePage,
} from '@n8n/api-types';
import { loginOf } from '@n8n/backend-services';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	GlobalScope,
	Licensed,
	Param,
	ProjectScope,
	Put,
	Query,
	RestController,
} from '@n8n/decorators';
import type { ServerResponse } from 'node:http';

import { ExecutionLimitAssignmentService } from './execution-limit-assignment.service';
import { toValidPolicyScope } from './execution-limit-policy-input';
import { ExecutionLimitsService } from './execution-limits.service';
import type { LimitWriteActor } from './execution-limits.types';

@RestController('/execution-limits')
export class ExecutionLimitsController {
	constructor(
		private readonly executionLimitsService: ExecutionLimitsService,
		private readonly assignmentService: ExecutionLimitAssignmentService,
	) {}

	@Get('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async getInstanceLimit(): Promise<InstanceExecutionLimitDto> {
		return await this.executionLimitsService.getInstanceLimits();
	}

	@Get('/instance/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async getInstanceUsage(): Promise<ExecutionUsageDto> {
		const { usage, maxExecutions } = await this.executionLimitsService.getInstanceUsage();

		return toExecutionUsage(usage, maxExecutions);
	}

	@Get('/scopes/:scope')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async getScopePolicy(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Param('scope') scope: string,
	): Promise<ExecutionLimitScopePolicyDto> {
		const policy = await this.assignmentService.getScopePolicy(toValidPolicyScope(scope));
		return toExecutionLimitScopePolicy(policy);
	}

	@Put('/scopes/:scope')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async putScopePolicy(
		req: AuthenticatedRequest,
		_res: unknown,
		@Param('scope') scope: string,
		@Body dto: PutExecutionLimitScopePolicyDto,
	): Promise<ExecutionLimitScopePolicyDto> {
		const policy = await this.assignmentService.assignPolicyToScope(
			dto.policyId,
			toValidPolicyScope(scope),
			this.actor(req),
		);
		return toExecutionLimitScopePolicy(policy);
	}

	@Delete('/scopes/:scope')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async deleteScopePolicy(
		req: AuthenticatedRequest,
		res: ServerResponse,
		@Param('scope') scope: string,
	): Promise<void> {
		await this.assignmentService.unassignPolicyFromScope(
			toValidPolicyScope(scope),
			this.actor(req),
		);
		res.statusCode = 204;
		res.end();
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
			data: items.map((item) => toProjectExecutionUsageListItem(item)),
		};
	}

	@Get('/projects/:projectId/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ProjectScope('projectExecutionLimit:read')
	async getProjectUsage(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Param('projectId') projectId: string,
	): Promise<ProjectExecutionUsageDto> {
		return toProjectExecutionUsage(await this.executionLimitsService.getProjectUsage(projectId));
	}

	@Put('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async putInstanceLimit(
		req: AuthenticatedRequest,
		_res: unknown,
		@Body dto: PutInstanceExecutionLimitDto,
	): Promise<InstanceExecutionLimitDto> {
		return await this.executionLimitsService.updateInstanceLimits(
			{ periodUnit: dto.periodUnit, maxExecutions: dto.maxExecutions },
			this.actor(req),
		);
	}

	private actor(req: AuthenticatedRequest): LimitWriteActor {
		return { userId: req.user.id, loginId: loginOf(req.ctx).loginId, publicApi: false };
	}
}
