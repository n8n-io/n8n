import {
	ExecutionLimitScopePolicyDto,
	ExecutionUsageDto,
	InstanceExecutionLimitDto,
	InstanceExecutionLimitStatusDto,
	ListProjectExecutionLimitStatusQueryDto,
	ListProjectExecutionUsageQueryDto,
	ProjectExecutionLimitDto,
	ProjectExecutionLimitStatusDto,
	ProjectExecutionLimitStatusListDto,
	ProjectExecutionUsageDto,
	ProjectExecutionUsageListDto,
	PutExecutionLimitScopePolicyDto,
	PutInstanceExecutionLimitDto,
	PutProjectExecutionLimitDto,
	executionLimitPolicyScopeParamSchema,
	projectIdParamSchema,
	toExecutionLimitScopePolicy,
	toExecutionUsage,
	toInstanceExecutionLimitStatus,
	toProjectExecutionLimit,
	toProjectExecutionLimitStatus,
	toProjectExecutionLimitStatusListItem,
	toProjectExecutionUsage,
	toProjectExecutionUsageListItem,
	type ExecutionLimitPolicyAssignableScope,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { ExecutionLimitAssignmentService } from '@n8n/backend-module-execution-limits';
import { LICENSE_FEATURES } from '@n8n/constants';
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

import type { PublicApiRequest } from '@/public-api/public-api-client';
import { encodeNextCursor, resolveOffsetPagination } from '@n8n/backend-services';

import { publicApiActor } from './execution-limit-write-actor';

const tags = ['ExecutionLimits'];

const PREVIEW = '**Preview** — breaking changes may still occur without major version bump.\n\n';

const COUNTED_EXECUTIONS =
	'Only workflow executions in the trigger, webhook, CLI, retry, and evaluation modes count. Each one counts one time, when it starts. Manual, chat, sub-workflow, error workflow, and agent executions do not count, and neither do executions that n8n Assistant starts. An execution that the limit blocks does not count.';

const COUNT_DELAY = 'The count can be a few seconds behind the latest executions.';

const PROJECT_USAGE_RULES = [
	COUNTED_EXECUTIONS,
	'A period uses UTC days. A day starts at 00:00 UTC, a week starts on Monday, and a month is the calendar month. Each project counts over the period of its own policy, so `periodUnit`, `periodStart`, and `resetsAt` can be different for each project.',
	'`source` shows where the limit comes from: `policy` for a named policy, with its `policyId` and `policyName`, or `project` for the limits of this project only. `policyId` and `policyName` are `null` when `source` is not `policy`.',
	'When the policy has no maximum, `maxExecutions` and `remaining` are `null`.',
	'`workflowExecutions` can be above `maxExecutions`, for example after the limit was lowered. `remaining` is then 0.',
	'A project with no executions in the period has `workflowExecutions: 0`.',
	COUNT_DELAY,
]
	.map((rule) => `- ${rule}`)
	.join('\n');

const STATUS_RULES = [
	COUNTED_EXECUTIONS,
	'A period uses UTC days. A day starts at 00:00 UTC, a week starts on Monday, and a month is the calendar month. `resetsAt` is the start of the next period.',
	'`remaining` is the number of executions left in the current period. It is never below 0, for example after the limit was lowered. It is `null` when there is no maximum.',
	COUNT_DELAY,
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
		`${PREVIEW}Returns the instance execution limit and the period unit. If no limit was ever set, returns \`periodUnit: month\` and \`maxExecutions: null\`.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, InstanceExecutionLimitDto)
	@ApiErrorResponse(503)
	async getInstanceExecutionLimit(): Promise<InstanceExecutionLimitDto> {
		return await (await this.service()).getInstanceLimits();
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

	@Get('/instance/status')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the status of the instance execution limit')
	@ApiDescription(
		`${PREVIEW}Returns the instance execution limit and its status in the current period: the period unit, the limit, the executions that remain, and the start of the next period. If no limit was ever set, returns \`periodUnit: month\` and \`maxExecutions: null\`.\n\n${STATUS_RULES}`,
	)
	@ApiTags(tags)
	@ApiResponse(200, InstanceExecutionLimitStatusDto)
	@ApiErrorResponse(503)
	async getInstanceExecutionLimitStatus(): Promise<InstanceExecutionLimitStatusDto> {
		const { usage, maxExecutions } = await (await this.service()).getInstanceUsage();

		return toInstanceExecutionLimitStatus(usage, maxExecutions);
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
		_req: PublicApiRequest,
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

	@Get('/projects/status')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: List the execution limit status of projects')
	@ApiDescription(
		`${PREVIEW}Returns a cursor-paginated list of the team projects that have a policy, sorted by project ID. Each item has the shape of \`GET /execution-limits/projects/{projectId}/status\`, and \`policy\` is never \`null\`. A project with a policy that has no maximum is in the list. Projects with no policy and personal projects are not in the list. When no project has a policy, the response is \`{ "data": [], "nextCursor": null }\`.\n\n${STATUS_RULES}`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionLimitStatusListDto)
	@ApiErrorResponse(503)
	async listProjectExecutionLimitStatus(
		_req: PublicApiRequest,
		_res: Response,
		@Query query: ListProjectExecutionLimitStatusQueryDto,
	): Promise<ProjectExecutionLimitStatusListDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const { items, count } = await (await this.service()).listProjectUsage({ offset, limit });

		return {
			data: items.map((item) => toProjectExecutionLimitStatusListItem(item)),
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Get('/projects/:projectId/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution usage of a project')
	@ApiDescription(
		`${PREVIEW}Returns the execution usage of one project for the current period of its policy: the period unit, the start date, the next reset, the limit, the executions counted, the executions that remain, and the policy. A personal project uses the policy of the \`personalProjects\` scope.\n\n${PROJECT_USAGE_RULES}\n- With no policy, returns 200 with \`source: none\`, and every field except \`source\` and \`projectId\` is \`null\`.\n- Returns 404 for an unknown project.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionUsageDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getProjectExecutionUsage(
		_req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<ProjectExecutionUsageDto> {
		return toProjectExecutionUsage(await (await this.service()).getProjectUsage(projectId));
	}

	@Get('/projects/:projectId/status')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution limit status of a project')
	@ApiDescription(
		`${PREVIEW}Returns the limit of one project and its status in the current period of its policy. \`policy\` has the fields of \`GET /execution-limits/projects/{projectId}\`, and adds \`remaining\` and \`resetsAt\`. A personal project uses the policy of the \`personalProjects\` scope. The status does not show the instance limit. To get it, use \`GET /execution-limits/instance/status\`.\n\n${STATUS_RULES}\n- When the project has limits of its own, \`policy.id\` and \`policy.name\` are \`null\`.\n- With no policy, returns 200 with \`policy: null\`.\n- Returns 404 for an unknown project.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionLimitStatusDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getProjectExecutionLimitStatus(
		_req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<ProjectExecutionLimitStatusDto> {
		return toProjectExecutionLimitStatus(await (await this.service()).getProjectUsage(projectId));
	}

	@Put('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Replace the instance execution limit')
	@ApiDescription(
		`${PREVIEW}Replaces the instance execution limit. Both fields are required, and a \`GET\` response is a valid \`PUT\` body. \`maxExecutions: null\` removes the maximum. The limit uses the \`periodUnit\` that you send.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, InstanceExecutionLimitDto)
	@ApiErrorResponse(503)
	async putInstanceExecutionLimit(
		req: PublicApiRequest,
		_res: Response,
		@Body dto: PutInstanceExecutionLimitDto,
	): Promise<InstanceExecutionLimitDto> {
		return await (await this.service()).updateInstanceLimits(
			{ periodUnit: dto.periodUnit, maxExecutions: dto.maxExecutions },
			publicApiActor(req),
		);
	}

	@Get('/projects/:projectId')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution limit of a project')
	@ApiDescription(
		`${PREVIEW}Returns the limit that applies to a project. A team project has \`source\` \`policy\` (a named policy), \`project\` (its own limits), or \`none\`. \`policy\` holds the \`id\`, \`name\`, \`periodUnit\`, and \`maxExecutions\` of the limit. When \`source\` is \`project\`, \`policy.id\` and \`policy.name\` are \`null\`. When \`source\` is \`none\`, \`policy\` is \`null\`. A personal project uses the \`personalProjects\` scope policy: \`source\` is \`policy\` when that scope has one, otherwise \`none\`. Returns 404 for an unknown project.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionLimitDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getProjectExecutionLimit(
		_req: PublicApiRequest,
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
		`${PREVIEW}Sets where the limit of a team project comes from. \`source: project\` sets limits for this project only. \`source: policy\` gives the project a named policy. Either one replaces what the project had, and the last write wins. Returns the limit of the project in the same shape as \`GET\`. Limits set with \`source: project\` cannot be above the instance limit when the project period fits in the instance period. A \`GET\` response is not a valid \`PUT\` body. A personal project is rejected with 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionLimitDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async putProjectExecutionLimit(
		req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body dto: PutProjectExecutionLimitDto,
	): Promise<ProjectExecutionLimitDto> {
		const limit = await (await this.assignments()).setProjectLimit(
			projectId,
			dto,
			publicApiActor(req),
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
		req: PublicApiRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<void> {
		await (await this.assignments()).removeProjectLimits(projectId, publicApiActor(req));
	}

	@Get('/scopes/:scope')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution limit policy of a scope')
	@ApiDescription(
		`${PREVIEW}Returns the named policy of the scope in \`policy\`, with its \`id\`, \`name\`, \`description\`, \`periodUnit\`, and \`maxExecutions\`. When the scope has no policy, \`policy\` is \`null\`. Supported scopes are \`newProjects\` and \`personalProjects\`. Another scope returns 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitScopePolicyDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(503)
	async getExecutionLimitScopePolicy(
		_req: PublicApiRequest,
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
		`${PREVIEW}Gives the scope a named policy. To remove the policy of the scope, use \`DELETE\`. Returns the policy of the scope in the same shape as \`GET\`. Each new team project gets the policy of the \`newProjects\` scope, while existing team projects keep their policy. Every personal project uses the policy of the \`personalProjects\` scope, with each personal project counting its own executions. Supported scopes are \`newProjects\` and \`personalProjects\`. Another scope returns 400. An unknown policy returns 404. The policy of the project-specific limits of a project returns 400. A \`GET\` response is not a valid \`PUT\` body: send \`policyId\` only.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ExecutionLimitScopePolicyDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async putExecutionLimitScopePolicy(
		req: PublicApiRequest,
		_res: Response,
		@Param('scope', executionLimitPolicyScopeParamSchema)
		scope: ExecutionLimitPolicyAssignableScope,
		@Body dto: PutExecutionLimitScopePolicyDto,
	): Promise<ExecutionLimitScopePolicyDto> {
		return toExecutionLimitScopePolicy(
			await (await this.assignments()).assignPolicyToScope(
				dto.policyId,
				scope,
				publicApiActor(req),
			),
		);
	}

	@Delete('/scopes/:scope')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Remove the execution limit policy of a scope')
	@ApiDescription(
		`${PREVIEW}Removes the named policy of the scope. When you remove the policy of the \`newProjects\` scope, new team projects get no policy, and existing team projects keep their policy. When you remove the policy of the \`personalProjects\` scope, personal projects have no limit of their own. When the scope has no policy, returns 204 and changes nothing. Supported scopes are \`newProjects\` and \`personalProjects\`. Another scope returns 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(400)
	@ApiErrorResponse(503)
	async deleteExecutionLimitScopePolicy(
		req: PublicApiRequest,
		_res: Response,
		@Param('scope', executionLimitPolicyScopeParamSchema)
		scope: ExecutionLimitPolicyAssignableScope,
	): Promise<void> {
		await (await this.assignments()).unassignPolicyFromScope(scope, publicApiActor(req));
	}
}
