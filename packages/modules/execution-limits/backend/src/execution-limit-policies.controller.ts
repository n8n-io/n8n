import {
	AssignExecutionLimitPolicyProjectsDto,
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyPageQueryDto,
	UnassignExecutionLimitPolicyProjectsQueryDto,
	UpdateExecutionLimitPolicyDto,
	type ExecutionLimitPolicyDto,
	type ExecutionLimitPolicyListDto,
	type ExecutionLimitPolicyProjectListDto,
} from '@n8n/api-types';
import { encodeNextCursor, resolveOffsetPagination } from '@n8n/backend-services';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	GlobalScope,
	Licensed,
	Param,
	Patch,
	Post,
	Query,
	RestController,
} from '@n8n/decorators';
import type { ServerResponse } from 'node:http';

import { ExecutionLimitAssignmentService } from './execution-limit-assignment.service';
import { toValidPolicyId } from './execution-limit-policy-input';
import { ExecutionLimitPolicyService } from './execution-limit-policy.service';
import { internalApiActor } from './execution-limit-write-actor';

@RestController('/execution-limits/policies')
export class ExecutionLimitPoliciesController {
	constructor(
		private readonly policyService: ExecutionLimitPolicyService,
		private readonly assignmentService: ExecutionLimitAssignmentService,
	) {}

	@Get('/')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async listPolicies(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Query query: ExecutionLimitPolicyPageQueryDto,
	): Promise<ExecutionLimitPolicyListDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const { items, count } = await this.policyService.listPolicies({ offset, limit });

		return {
			data: items,
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Post('/')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async createPolicy(
		req: AuthenticatedRequest,
		res: ServerResponse,
		@Body dto: CreateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		const policy = await this.policyService.createPolicy(dto, internalApiActor(req));
		res.statusCode = 201;
		return policy;
	}

	@Get('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async getPolicy(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Param('policyId') policyId: string,
	): Promise<ExecutionLimitPolicyDto> {
		return await this.policyService.getPolicy(toValidPolicyId(policyId));
	}

	@Patch('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async updatePolicy(
		req: AuthenticatedRequest,
		_res: unknown,
		@Param('policyId') policyId: string,
		@Body dto: UpdateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		return await this.policyService.updatePolicy(
			toValidPolicyId(policyId),
			dto,
			internalApiActor(req),
		);
	}

	@Delete('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async deletePolicy(
		req: AuthenticatedRequest,
		res: ServerResponse,
		@Param('policyId') policyId: string,
	): Promise<void> {
		await this.policyService.deletePolicy(toValidPolicyId(policyId), internalApiActor(req));
		res.statusCode = 204;
		res.end();
	}

	@Post('/:policyId/duplicate')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async duplicatePolicy(
		req: AuthenticatedRequest,
		res: ServerResponse,
		@Param('policyId') policyId: string,
		@Body dto: DuplicateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		const policy = await this.policyService.duplicatePolicy(
			toValidPolicyId(policyId),
			dto.name,
			internalApiActor(req),
		);
		res.statusCode = 201;
		return policy;
	}

	@Get('/:policyId/projects')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async listProjectsOfPolicy(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Param('policyId') policyId: string,
		@Query query: ExecutionLimitPolicyPageQueryDto,
	): Promise<ExecutionLimitPolicyProjectListDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const { items, count } = await this.assignmentService.listProjectsOfPolicy(
			toValidPolicyId(policyId),
			{ offset, limit },
		);

		return {
			data: items,
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Post('/:policyId/projects')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async assignPolicyToProjects(
		req: AuthenticatedRequest,
		res: ServerResponse,
		@Param('policyId') policyId: string,
		@Body dto: AssignExecutionLimitPolicyProjectsDto,
	): Promise<void> {
		await this.assignmentService.assignPolicyToProjects(
			toValidPolicyId(policyId),
			dto.projectIds,
			internalApiActor(req),
		);
		res.statusCode = 204;
		res.end();
	}

	@Delete('/:policyId/projects')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:update')
	async unassignPolicyFromProjects(
		req: AuthenticatedRequest,
		res: ServerResponse,
		@Param('policyId') policyId: string,
		@Query query: UnassignExecutionLimitPolicyProjectsQueryDto,
	): Promise<void> {
		await this.assignmentService.unassignPolicyFromProjects(
			toValidPolicyId(policyId),
			query.projectIds,
			internalApiActor(req),
		);
		res.statusCode = 204;
		res.end();
	}
}
