import type { AgentExecutionStatus } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { UrlService } from '@n8n/backend-services';
import { ProjectRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type { IDataObject } from 'n8n-workflow';

import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';

import type { AgentRunTelemetryType } from './agent-telemetry.types';
import { AgentRepository } from './repositories/agent.repository';
import { AgentExecutionThreadRepository } from './repositories/agent-execution-thread.repository';
import {
	extractErrorHandlingWorkflowId,
	type AgentErrorHandlingSnapshot,
} from './utils/extract-agent-workflow-refs';

export interface MaybeStartAgentErrorWorkflowParams {
	agentId: string;
	agentName: string;
	projectId: string;
	threadId: string;
	executionId: string;
	status: AgentExecutionStatus;
	error: string | null;
	source: string | null;
	runType?: AgentRunTelemetryType;
	/** Set on evaluation and replay turns before they start. Nested turns inherit it. */
	evaluationTurn?: boolean;
	/** Error handling of the version that the runner selected for this turn. */
	errorHandling?: AgentErrorHandlingSnapshot;
}

/**
 * Starts the linked Error Trigger workflow after an agent turn ends with
 * status `error`. Failures stay in the logs so the stored turn stays failed.
 */
@Service()
export class AgentErrorWorkflowService {
	constructor(
		private readonly logger: Logger,
		private readonly agentRepository: AgentRepository,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly projectRepository: ProjectRepository,
		private readonly urlService: UrlService,
		private readonly workflowExecutionService: WorkflowExecutionService,
	) {}

	async maybeStart(params: MaybeStartAgentErrorWorkflowParams): Promise<void> {
		if (params.status !== 'error') return;
		if (params.evaluationTurn) return;

		try {
			const thread = await this.threadRepository.findOneBy({ id: params.threadId });
			if (!thread || thread.isReplay) return;

			const agent = await this.agentRepository.findByIdAndProjectId(
				params.agentId,
				params.projectId,
			);
			if (!agent) return;

			const isTestChat = thread.testChat || params.runType === 'test';
			const handling = params.errorHandling;
			if (handling?.enabled !== true) return;

			const workflowId = extractErrorHandlingWorkflowId({ config: { errorHandling: handling } });
			if (!workflowId) return;

			const project = await this.projectRepository.findOneBy({ id: params.projectId });
			if (!project) {
				this.logger.warn('Skipped agent error workflow: project not found', {
					agentId: params.agentId,
					projectId: params.projectId,
					executionId: params.executionId,
				});
				return;
			}

			const payload: IDataObject = {
				agent: { id: agent.id, name: agent.name },
				execution: {
					id: params.executionId,
					url: `${this.urlService.getInstanceBaseUrl()}/projects/${params.projectId}/agents/${params.agentId}/sessions/${params.threadId}`,
					threadId: params.threadId,
					error: { message: params.error ?? 'Unknown error' },
					source: params.source,
					mode: isTestChat ? 'test' : 'production',
				},
			};

			await this.workflowExecutionService.executeErrorWorkflowFromAgent(
				workflowId,
				payload,
				project,
			);
		} catch (error) {
			this.logger.error('Failed to start the agent error workflow', {
				agentId: params.agentId,
				executionId: params.executionId,
				error,
			});
		}
	}
}
