import {
	GetExecutionSelfHealingStatusDto,
	GetWorkflowSelfHealingStatusDto,
	type ExecutionSelfHealingStatusBatchResponse,
	type SelfHealingStatusDto,
	type WorkflowSelfHealingStatusBatchResponse,
} from '@n8n/api-types';
import { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, Post, RestController } from '@n8n/decorators';

import { SelfHealingConfigurationService } from './self-healing-configuration.service';
import { SelfHealingResultService } from './self-healing-result.service';

@RestController('/self-healing')
export class SelfHealingStatusController {
	constructor(
		private readonly configurations: SelfHealingConfigurationService,
		private readonly results: SelfHealingResultService,
	) {}

	/** Tells the Inbox whether self-healing results can reach the current user. */
	@Get('/status')
	async status(req: AuthenticatedRequest): Promise<SelfHealingStatusDto> {
		return await this.configurations.getStatus(req.user);
	}

	/**
	 * Cross-project batch lookup: resource IDs come in the body, so authorization
	 * runs per workflow and per reviewer inside `SelfHealingResultService`.
	 */
	@Post('/workflows/status')
	async getWorkflowStatuses(
		req: AuthenticatedRequest,
		_res: unknown,
		@Body body: GetWorkflowSelfHealingStatusDto,
	): Promise<WorkflowSelfHealingStatusBatchResponse> {
		return await this.results.getWorkflowStatuses(req.user, body.workflowIds);
	}

	/**
	 * Cross-project batch lookup: execution IDs come in the body, so authorization
	 * runs per reviewer-visible open result inside `SelfHealingResultService`.
	 */
	@Post('/executions/status')
	async getExecutionStatuses(
		req: AuthenticatedRequest,
		_res: unknown,
		@Body body: GetExecutionSelfHealingStatusDto,
	): Promise<ExecutionSelfHealingStatusBatchResponse> {
		return await this.results.getExecutionStatuses(req.user, body.executionIds);
	}
}
