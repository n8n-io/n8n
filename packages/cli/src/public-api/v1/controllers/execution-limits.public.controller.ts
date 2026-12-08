import {
	ExecutionLimitScopePolicyDto,
	ExecutionUsageDto,
	InstanceExecutionLimitDto,
	ListProjectExecutionUsageQueryDto,
	ProjectExecutionLimitDto,
	ProjectExecutionUsageDto,
	ProjectExecutionUsageListDto,
	PutExecutionLimitScopePolicyDto,
	PutInstanceExecutionLimitDto,
	PutProjectExecutionLimitDto,
	executionLimitPolicyScopeParamSchema,
	projectIdParamSchema,
	toExecutionLimitScopePolicy,
	toExecutionUsage,
	toInstanceExecutionLimit,
	toProjectExecutionLimit,
	toProjectExecutionUsage,
	toProjectExecutionUsageListItem,
	type ExecutionLimitPolicyAssignableScope,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { ExecutionLimitAssignmentService } from '@n8n/backend-module-execution-limits';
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
	PublicApiController,
	Put,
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

const PROJECT_USAGE_RULES = [
	'Only workflow executions in the trigger, webhook, CLI, retry, and evaluation modes count. Each one counts one time, when it starts. Manual, chat, sub-workflow, error workflow, and agent executions do not count, and neither do executions that n8n Assistant starts. An execution that the limit blocks does not count.',
	'A period uses UTC days. A day starts at 00:00 UTC, a week starts on Monday, and a month is the calendar month. Each project counts over the period of its own policy, so `periodUnit`, `periodStart`, and `resetsAt` can be different for each project.',
	'`source` shows where the limit comes from: `policy` for a named policy, with its `policyId` and `policyName`, or `project` for the limits of this project only. `policyId` and `policyName` are `null` when `source` is not `policy`.',
	'When the policy has no maximum, `maxExecutions` and `remaining` are `null`.',
	'`workflowExecutions` can be above `maxExecutions`, for example after the limit was lowered. `remaining` is then 0.',
	'A project with no executions in the period has `workflowExecutions: 0`.',
	'The count can be a few seconds behind the latest executions.',
]
	.map((rule) => `- ${rule}`)
	.join('\n');

/**
 * Public API surface for execution limits. Delegates to the same `ExecutionLimitsService`
 * methods and DTOs as the internal `/rest/execution-limits` controller.
 */
@PublicApiController('/execution-limits')
export class ExecutionLimitsPublicController {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	private async module() {
		if (!this.moduleRegistry.isActive('execution-limits')) {
			throw new ServiceUnavailableError('Execution limits module is not enabled');
		}
		return await import('@n8n/backend-module-execution-limits');
	}

	private async service() {
		const { ExecutionLimitsService } = await this.module();
		return Container.get(ExecutionLimitsService);
	}

	private async assignments(): Promise<ExecutionLimitAssignmentService> {
		const { ExecutionLimitAssignmentService } = await this.module();
		return Container.get(ExecutionLimitAssignmentService);
	}

	@Get('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the instance execution limit')
	@ApiDescription(
		`${PREVIEW}Returns the instance execution limit, the period unit, and the default limit for new team projects. A fresh instance returns \`periodUnit: month\`, \`maxExecutions: null\`, and \`defaultProjectMaxExecutions: null\`.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, InstanceExecutionLimitDto)
	@ApiErrorResponse(503)
	async getInstanceExecutionLimit(): Promise<InstanceExecutionLimitDto> {
		const settings = await (await this.service()).getSettings();

		return toInstanceExecutionLimit(settings);
	}

	@Get('/instance/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the instance execution usage')
	@ApiDescription(
		`${PREVIEW}Returns the instance execution usage for the current period: the period unit, the start date of the period, the time of the next reset, the instance execution limit, the workflow executions counted, and the executions that remain. Executions that the limit blocked are not counted. When the instance has no limit, \`maxExecutions\` and \`remaining\` are \`null\`.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionUsageDto)
	@ApiErrorResponse(503)
	async getInstanceExecutionUsage(): Promise<ExecutionUsageDto> {
		const { usage, maxExecutions } = await (await this.service()).getInstanceUsage();

		return toExecutionUsage(usage, maxExecutions);
	}

	// Routes register in declaration order, so this route must stay above any `/projects/:projectId` route.
	@Get('/projects/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: List the execution usage of projects')
	@ApiDescription(
		`${PREVIEW}Returns a cursor-paginated list of the team projects that have a policy, sorted by project ID. Each item has the execution usage of the current period of the project against the limit of its policy. A project with a policy that has no maximum is in the list. Projects with no policy and personal projects are not in the list. When no project has a policy, the response is \`{ "data": [], "nextCursor": null }\`.\n\n${PROJECT_USAGE_RULES}`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionUsageListDto)
	@ApiErrorResponse(503)
	async listProjectExecutionUsage(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListProjectExecutionUsageQueryDto,
	): Promise<ProjectExecutionUsageListDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const { items, count } = await (await this.service()).listProjectUsage({ offset, limit });

		return {
			data: items.map((item) => toProjectExecutionUsageListItem(item)),
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Get('/projects/:projectId/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution usage of a project')
	@ApiDescription(
		`${PREVIEW}Returns the execution usage of one team project for the current period of its policy: the period unit, the start date of the period, the time of the next reset, the execution limit, the workflow executions counted, the executions that remain, and the policy that sets the limit.\n\n${PROJECT_USAGE_RULES}\n- When the project has no policy, it has no period to count over. Returns 200 with \`source: none\`, and every field except \`source\` and \`projectId\` is \`null\`.\n- Returns 404 when no project has this ID, and 400 for a personal project, because a personal project cannot have a policy yet.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionUsageDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getProjectExecutionUsage(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<ProjectExecutionUsageDto> {
		return toProjectExecutionUsage(await (await this.service()).getProjectUsage(projectId));
	}

	@Put('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Replace the instance execution limit')
	@ApiDescription(
		`${PREVIEW}Replaces the instance execution limit settings. All three fields are required, and a \`GET\` response is a valid \`PUT\` body. \`defaultProjectMaxExecutions\` cannot be above \`maxExecutions\`.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, InstanceExecutionLimitDto)
	@ApiErrorResponse(503)
	async putInstanceExecutionLimit(
		req: AuthenticatedRequest,
		_res: Response,
		@Body dto: PutInstanceExecutionLimitDto,
	): Promise<InstanceExecutionLimitDto> {
		const saved = await (await this.service()).updateSettings(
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

	@Get('/projects/:projectId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution limit of a project')
	@ApiDescription(
		`${PREVIEW}Returns the execution limit that applies to a team project. \`source\` is \`policy\` for a named policy, with its ID and name, \`project\` for the limits of this project only, and \`none\` when the project has no limit. A personal project is rejected with 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionLimitDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getProjectExecutionLimit(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<ProjectExecutionLimitDto> {
		return toProjectExecutionLimit(await (await this.assignments()).getProjectLimits(projectId));
	}

	@Put('/projects/:projectId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Set the execution limit of a project')
	@ApiDescription(
		`${PREVIEW}Sets where the limit of a team project comes from. \`source: project\` sets limits for this project only. \`source: policy\` gives the project a named policy. Either one replaces what the project had, and the last write wins. Limits set with \`source: project\` cannot be above the instance limit when the project period fits in the instance period. A \`GET\` response is not a valid \`PUT\` body. A personal project is rejected with 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionLimitDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async putProjectExecutionLimit(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body dto: PutProjectExecutionLimitDto,
	): Promise<ProjectExecutionLimitDto> {
		const limit = await (await this.assignments()).setProjectLimit(
			projectId,
			dto,
			req.user.id,
			loginIdOf(req.ctx),
		);

		return toProjectExecutionLimit(limit);
	}

	@Delete('/projects/:projectId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Remove the execution limits of a project')
	@ApiDescription(
		`${PREVIEW}Removes the named policy or the limits of a team project. The project then has no limit. A personal project is rejected with 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async deleteProjectExecutionLimit(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<void> {
		await (await this.assignments()).removeProjectLimits(
			projectId,
			req.user.id,
			loginIdOf(req.ctx),
		);
	}

	@Get('/scopes/:scope')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution limit policy of a scope')
	@ApiDescription(
		`${PREVIEW}Returns the ID and name of the named policy of the scope. When the scope has no policy, both values are \`null\`. Supported scopes are \`newProjects\` and \`personalProjects\`. Another scope returns 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitScopePolicyDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(503)
	async getExecutionLimitScopePolicy(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('scope', executionLimitPolicyScopeParamSchema)
		scope: ExecutionLimitPolicyAssignableScope,
	): Promise<ExecutionLimitScopePolicyDto> {
		return toExecutionLimitScopePolicy(await (await this.assignments()).getScopePolicy(scope));
	}

	@Put('/scopes/:scope')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Replace the execution limit policy of a scope')
	@ApiDescription(
		`${PREVIEW}Gives the scope a named policy, or removes its policy when \`policyId\` is \`null\`. Each new team project gets the policy of the \`newProjects\` scope, while existing team projects keep their policy. Every personal project uses the policy of the \`personalProjects\` scope, with each personal project counting its own executions. Supported scopes are \`newProjects\` and \`personalProjects\`. Another scope returns 400. An unknown policy returns 404. The policy of the project-specific limits of a project returns 400. A \`GET\` response is not a valid \`PUT\` body: send \`policyId\` only. The \`defaultProjectMaxExecutions\` of the instance execution limit is a different setting, and this route does not change it.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitScopePolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async putExecutionLimitScopePolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('scope', executionLimitPolicyScopeParamSchema)
		scope: ExecutionLimitPolicyAssignableScope,
		@Body dto: PutExecutionLimitScopePolicyDto,
	): Promise<ExecutionLimitScopePolicyDto> {
		const assignments = await this.assignments();
		if (dto.policyId === null) {
			await assignments.unassignPolicyFromScope(scope, req.user.id, loginIdOf(req.ctx));
			return toExecutionLimitScopePolicy(null);
		}

		return toExecutionLimitScopePolicy(
			await assignments.assignPolicyToScope(dto.policyId, scope, req.user.id, loginIdOf(req.ctx)),
		);
	}
}
