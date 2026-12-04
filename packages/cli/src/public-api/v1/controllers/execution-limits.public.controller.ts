import {
	ExecutionUsageDto,
	InstanceExecutionLimitDto,
	ListProjectExecutionUsageQueryDto,
	ProjectExecutionUsageDto,
	ProjectExecutionUsageQueryDto,
	ProjectExecutionUsageListDto,
	projectIdParamSchema,
	PutInstanceExecutionLimitDto,
	toExecutionUsage,
	toInstanceExecutionLimit,
	toProjectExecutionUsage,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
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

const PREVIEW = '**Preview** — breaking changes may still occur without major version bump.';

const PROJECT_USAGE_RULES = [
	'Only workflow executions in the trigger, webhook, CLI, retry, and evaluation modes count. Each one counts one time, when it starts. Manual, chat, sub-workflow, error workflow, and agent executions do not count, and neither do executions that n8n Assistant starts. An execution that the limit blocks does not count.',
	'A period uses UTC days. A day starts at 00:00 UTC, a week starts on Monday, and a month is the calendar month. Each project counts over the period of its own policy, so `periodUnit`, `periodStart`, and `resetsAt` can be different for each project.',
	'`policyId` and `policyName` show the policy that sets the limit of the project. When the project has its own limits, `policyName` is `null`.',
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

	private async service() {
		if (!this.moduleRegistry.isActive('execution-limits')) {
			throw new ServiceUnavailableError('Execution limits module is not enabled');
		}
		const { ExecutionLimitsService } = await import('@n8n/backend-module-execution-limits');
		return Container.get(ExecutionLimitsService);
	}

	@Get('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the instance execution limit')
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nReturns the instance execution limit, the period unit, and the default limit for new team projects. A fresh instance returns `periodUnit: month`, `maxExecutions: null`, and `defaultProjectMaxExecutions: null`.',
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
		'**Preview** — breaking changes may still occur without major version bump.\n\nReturns the instance execution usage for the current period: the period unit, the start date of the period, the time of the next reset, the instance execution limit, the workflow executions counted, and the executions that remain. Executions that the limit blocked are not counted. When the instance has no limit, `maxExecutions` and `remaining` are `null`.',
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
		`${PREVIEW}\n\nReturns a cursor-paginated list of the team projects that have a policy, sorted by project ID. Each item has the execution usage of the current period of the project against the limit of its policy. A project with a policy that has no maximum is in the list. Projects with no policy and personal projects are not in the list. When no project has a policy, the response is \`{ "data": [], "nextCursor": null }\`.\n\n${PROJECT_USAGE_RULES}`,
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
			data: items.map(({ projectId, usage, limits }) =>
				toProjectExecutionUsage(projectId, usage, limits),
			),
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Get('/projects/:projectId/usage')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:read')
	@GlobalScope('executionLimit:read')
	@ApiSummary('Preview: Retrieve the execution usage of a project')
	@ApiDescription(
		`${PREVIEW}\n\nReturns the execution usage of one team project for the current period of its policy, or of the given \`period\`: the period unit, the start date of the period, the time of the next reset, the execution limit, the workflow executions counted, the executions that remain, and the policy that sets the limit.\n\n${PROJECT_USAGE_RULES}\n- A \`period\` changes only the period of the count: \`periodStart\`, \`resetsAt\`, and \`workflowExecutions\` use it. \`periodUnit\`, \`maxExecutions\`, \`policyId\`, and \`policyName\` stay those of the policy, and \`remaining\` is \`maxExecutions\` minus \`workflowExecutions\`. So when \`period\` is not the period of the policy, \`remaining\` is not the number of executions that the limit still allows.\n- When the project has no policy, \`period\` is required, because the project has no period of its own. Without it, returns 400. \`periodUnit\` is the given \`period\`, and \`maxExecutions\`, \`remaining\`, \`policyId\`, and \`policyName\` are \`null\`.\n- Returns 404 when no team project has this ID. A personal project also returns 404.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionUsageDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getProjectExecutionUsage(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Query query: ProjectExecutionUsageQueryDto,
	): Promise<ProjectExecutionUsageDto> {
		const { usage, limits } = await (await this.service()).getProjectUsage(projectId, query.period);

		return toProjectExecutionUsage(projectId, usage, limits);
	}

	@Put('/instance')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@ApiKeyScope('executionLimit:update')
	@GlobalScope('executionLimit:update')
	@ApiSummary('Preview: Replace the instance execution limit')
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nReplaces the instance execution limit settings. All three fields are required, and a `GET` response is a valid `PUT` body. `defaultProjectMaxExecutions` cannot be above `maxExecutions`.',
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
}
