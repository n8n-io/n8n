import {
	PaginationDto,
	PutExecutionLimitScopePolicyDto,
	PutInstanceExecutionLimitDto,
	toExecutionLimitScopePolicy,
	toInstanceExecutionLimitStatus,
	toProjectExecutionLimitStatus,
	toProjectExecutionLimitStatusListItem,
	type ExecutionLimitScopePolicyDto,
	type InstanceExecutionLimitDto,
	type InstanceExecutionLimitStatusDto,
	type ProjectExecutionLimitStatusDto,
	type ProjectExecutionLimitStatusPage,
} from '@n8n/api-types';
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
import { internalApiActor } from './execution-limit-write-actor';
import { ExecutionLimitsService } from './execution-limits.service';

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

	@Get('/instance/status')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async getInstanceStatus(): Promise<InstanceExecutionLimitStatusDto> {
		const { usage, maxExecutions } = await this.executionLimitsService.getInstanceUsage();

		return toInstanceExecutionLimitStatus(usage, maxExecutions);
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
			internalApiActor(req),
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
			internalApiActor(req),
		);
		res.statusCode = 204;
		res.end();
	}

	// Routes register in declaration order, so this route must stay above any `/projects/:projectId` route.
	@Get('/projects/status')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async listProjectStatus(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Query query: PaginationDto,
	): Promise<ProjectExecutionLimitStatusPage> {
		const { items, count } = await this.executionLimitsService.listProjectUsage({
			offset: query.skip,
			limit: query.take,
		});

		return {
			count,
			data: items.map((item) => toProjectExecutionLimitStatusListItem(item)),
		};
	}

	@Get('/projects/:projectId/status')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ProjectScope('projectExecutionLimit:read')
	async getProjectStatus(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Param('projectId') projectId: string,
	): Promise<ProjectExecutionLimitStatusDto> {
		return toProjectExecutionLimitStatus(
			await this.executionLimitsService.getProjectUsage(projectId),
		);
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
			internalApiActor(req),
		);
	}
}
