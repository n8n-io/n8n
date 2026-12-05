import {
	PutInstanceExecutionLimitDto,
	toExecutionUsage,
	toInstanceExecutionLimit,
	type ExecutionUsageDto,
	type InstanceExecutionLimitDto,
} from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, GlobalScope, Licensed, Put, RestController } from '@n8n/decorators';

import { internalApiActor } from './execution-limit-write-actor';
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
			internalApiActor(req),
		);

		return toInstanceExecutionLimit(saved);
	}
}
