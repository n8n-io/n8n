import {
	AssignExecutionLimitPolicyProjectsDto,
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyListDto,
	ExecutionLimitPolicyPageQueryDto,
	ExecutionLimitPolicyProjectListDto,
	UnassignExecutionLimitPolicyProjectsQueryDto,
	UpdateExecutionLimitPolicyDto,
	executionLimitPolicyIdParamSchema,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type {
	ExecutionLimitAssignmentService,
	ExecutionLimitPolicyService,
} from '@n8n/backend-module-execution-limits';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Delete,
	Get,
	GlobalScope,
	Licensed,
	Param,
	Patch,
	Post,
	PublicApiController,
	Query,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ServiceUnavailableError } from '@n8n/errors';
import type { Response } from 'express';

import type { PublicApiRequest } from '@/public-api/public-api-client';
import {
	encodeNextCursor,
	resolveOffsetPagination,
} from '@/public-api/v1/shared/services/pagination.service';

import { publicApiActor } from './execution-limit-write-actor';

const tags = ['ExecutionLimits'];

const PREVIEW = '**Preview** — breaking changes may still occur without major version bump.\n\n';

/**
 * Public API surface for named execution limit policies and the projects they apply to.
 * Each project of a policy counts its own executions against the policy maximum.
 */
@PublicApiController('/execution-limits/policies')
export class ExecutionLimitPoliciesPublicController {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	private async module() {
		if (!this.moduleRegistry.isActive('execution-limits')) {
			throw new ServiceUnavailableError('Execution limits module is not enabled');
		}
		return await import('@n8n/backend-module-execution-limits');
	}

	private async policies(): Promise<ExecutionLimitPolicyService> {
		const { ExecutionLimitPolicyService } = await this.module();
		return Container.get(ExecutionLimitPolicyService);
	}

	private async assignments(): Promise<ExecutionLimitAssignmentService> {
		const { ExecutionLimitAssignmentService } = await this.module();
		return Container.get(ExecutionLimitAssignmentService);
	}

	@Get('/')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: List the execution limit policies')
	@ApiDescription(
		`${PREVIEW}Returns the named execution limit policies, sorted by name. Each policy has \`projectCount\`, the number of team projects that have it, and \`scopes\`, the scopes that use it.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitPolicyListDto)
	@ApiErrorResponse(503)
	async listExecutionLimitPolicies(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: ExecutionLimitPolicyPageQueryDto,
	): Promise<ExecutionLimitPolicyListDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const { items, count } = await (await this.policies()).listPolicies({ offset, limit });

		return {
			data: items,
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Post('/')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Create an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Creates a named policy with no projects and no scopes, so \`projectCount\` is 0 and \`scopes\` is empty. The maximum cannot be above the instance limit when the policy period fits in the instance period. The name must not be used by another policy.`,
	)
	@ApiTags(tags)
	@ApiResponse(201, ExecutionLimitPolicyDto)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async createExecutionLimitPolicy(
		req: PublicApiRequest,
		_res: Response,
		@Body dto: CreateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		return await (await this.policies()).createPolicy(dto, publicApiActor(req));
	}

	@Get('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Returns one named policy, with \`projectCount\`, the number of team projects that have it, and \`scopes\`, the scopes that use it. When \`scopes\` has \`personalProjects\`, the policy applies to all personal projects.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitPolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getExecutionLimitPolicy(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
	): Promise<ExecutionLimitPolicyDto> {
		return await (await this.policies()).getPolicy(policyId);
	}

	@Patch('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Update an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Changes the given fields of a policy. Fields that are not in the body keep their values. A new period or maximum applies to each project of the policy. A changed maximum cannot be above the instance limit when the policy period fits in the instance period. The response has the current \`projectCount\` and \`scopes\` of the policy.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitPolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async updateExecutionLimitPolicy(
		req: PublicApiRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
		@Body dto: UpdateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		return await (await this.policies()).updatePolicy(policyId, dto, publicApiActor(req));
	}

	@Delete('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Delete an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Deletes a policy. A policy that a project or the new-projects scope uses is rejected with 409. Remove the policy from them first.`,
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async deleteExecutionLimitPolicy(
		req: PublicApiRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
	): Promise<void> {
		await (await this.policies()).deletePolicy(policyId, publicApiActor(req));
	}

	@Post('/:policyId/duplicate')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Duplicate an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Creates a policy with the description, the period, and the maximum of this policy and a new name. The copy has no projects and no scopes, so \`projectCount\` is 0 and \`scopes\` is empty.`,
	)
	@ApiTags(tags)
	@ApiResponse(201, ExecutionLimitPolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async duplicateExecutionLimitPolicy(
		req: PublicApiRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
		@Body dto: DuplicateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		return await (await this.policies()).duplicatePolicy(policyId, dto.name, publicApiActor(req));
	}

	@Get('/:policyId/projects')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: List the projects of an execution limit policy')
	@ApiDescription(`${PREVIEW}Returns the projects that have this policy, sorted by name.`)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitPolicyProjectListDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async listExecutionLimitPolicyProjects(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
		@Query query: ExecutionLimitPolicyPageQueryDto,
	): Promise<ExecutionLimitPolicyProjectListDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const { items, count } = await (await this.assignments()).listProjectsOfPolicy(policyId, {
			offset,
			limit,
		});

		return {
			data: items,
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Post('/:policyId/projects')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Assign an execution limit policy to projects')
	@ApiDescription(
		`${PREVIEW}Gives this policy to each team project. It replaces the policy or the project-specific limits that a project has. An unknown project fails the full request with 404, and a personal project with 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async assignExecutionLimitPolicyProjects(
		req: PublicApiRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
		@Body dto: AssignExecutionLimitPolicyProjectsDto,
	): Promise<void> {
		await (await this.assignments()).assignPolicyToProjects(
			policyId,
			dto.projectIds,
			publicApiActor(req),
		);
	}

	@Delete('/:policyId/projects')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Remove an execution limit policy from projects')
	@ApiDescription(
		`${PREVIEW}Removes this policy from each given project. A project with a different policy keeps it. An unknown project fails the full request with 404, and a personal project with 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async unassignExecutionLimitPolicyProjects(
		req: PublicApiRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
		@Query query: UnassignExecutionLimitPolicyProjectsQueryDto,
	): Promise<void> {
		await (await this.assignments()).unassignPolicyFromProjects(
			policyId,
			query.projectIds,
			publicApiActor(req),
		);
	}
}
