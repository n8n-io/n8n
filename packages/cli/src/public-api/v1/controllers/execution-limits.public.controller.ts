import {
	ExecutionUsageDto,
	InstanceExecutionLimitDto,
	ProjectExecutionLimitDto,
	PutInstanceExecutionLimitDto,
	PutProjectExecutionLimitDto,
	projectIdParamSchema,
	toExecutionUsage,
	toInstanceExecutionLimit,
	toProjectExecutionLimit,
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
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ServiceUnavailableError } from '@n8n/errors';
import type { Response } from 'express';

const tags = ['ExecutionLimits'];

const PREVIEW = '**Preview** — breaking changes may still occur without major version bump.\n\n';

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
		`${PREVIEW}Sets where the limit of a team project comes from. \`source: project\` sets limits for this project only. \`source: policy\` gives the project a named policy. Either one replaces what the project had, and the last write wins. Project limits cannot be above the instance limit when the project period fits in the instance period. A personal project is rejected with 400.`,
	)
	@ApiTags(tags)
	@ApiResponse(200, ProjectExecutionLimitDto)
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
}
