import {
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyListDto,
	ExecutionLimitPolicyPageQueryDto,
	UpdateExecutionLimitPolicyDto,
	executionLimitPolicyIdParamSchema,
	toExecutionLimitPolicy,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { ExecutionLimitPolicyService } from '@n8n/backend-module-execution-limits';
import { loginIdOf } from '@n8n/backend-services';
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

import {
	encodeNextCursor,
	resolveOffsetPagination,
} from '@/public-api/v1/shared/services/pagination.service';

const tags = ['ExecutionLimits'];

const PREVIEW = '**Preview** — breaking changes may still occur without major version bump.\n\n';

/**
 * Public API surface for named execution limit policies.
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

	@Get('/')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: List the execution limit policies')
	@ApiDescription(
		`${PREVIEW}Returns the named execution limit policies, sorted by name, with the number of projects that have each policy.`,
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
			data: items.map(toExecutionLimitPolicy),
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Post('/')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Create an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Creates a named policy with no projects. The maximum cannot be above the instance limit when the policy period fits in the instance period. The name must not be used by another policy.`,
	)
	@ApiTags(tags)
	@ApiResponse(201, ExecutionLimitPolicyDto)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async createExecutionLimitPolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Body dto: CreateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		const policy = await (await this.policies()).createPolicy(dto, req.user.id, loginIdOf(req.ctx));

		return toExecutionLimitPolicy(policy);
	}

	@Get('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve an execution limit policy')
	@ApiDescription(`${PREVIEW}Returns one named policy and the number of projects that have it.`)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitPolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getExecutionLimitPolicy(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
	): Promise<ExecutionLimitPolicyDto> {
		return toExecutionLimitPolicy(await (await this.policies()).getPolicy(policyId));
	}

	@Patch('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Update an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Changes the given fields of a policy. Fields that are not in the body keep their values. A new period or maximum applies to each project of the policy. A changed maximum cannot be above the instance limit when the policy period fits in the instance period.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitPolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async updateExecutionLimitPolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
		@Body dto: UpdateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		const policy = await (await this.policies()).updatePolicy(
			policyId,
			dto,
			req.user.id,
			loginIdOf(req.ctx),
		);

		return toExecutionLimitPolicy(policy);
	}

	@Delete('/:policyId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Delete an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Deletes a policy. Its projects and the new-projects scope then have no policy, so they have no project limit.`,
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async deleteExecutionLimitPolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
	): Promise<void> {
		await (await this.policies()).deletePolicy(policyId, req.user.id, loginIdOf(req.ctx));
	}

	@Post('/:policyId/duplicate')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Duplicate an execution limit policy')
	@ApiDescription(
		`${PREVIEW}Creates a policy with the period and maximum of this policy and a new name. The copy has no projects.`,
	)
	@ApiTags(tags)
	@ApiResponse(201, ExecutionLimitPolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async duplicateExecutionLimitPolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', executionLimitPolicyIdParamSchema) policyId: string,
		@Body dto: DuplicateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		const copy = await (await this.policies()).duplicatePolicy(
			policyId,
			dto.name,
			req.user.id,
			loginIdOf(req.ctx),
		);

		return toExecutionLimitPolicy(copy);
	}
}
