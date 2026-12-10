import { Logger } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import { AgentsConfig, GlobalConfig } from '@n8n/config';
import { Container, Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { redactTelemetryText, TELEMETRY_EVENT } from '@n8n/telemetry';

import { AiService } from '@/services/ai.service';

import { AgentExecutionThreadRepository } from './repositories/agent-execution-thread.repository';
import { AgentRepository } from './repositories/agent.repository';
import type { AgentFeedbackReport } from './tools/send-feedback.tool';

const FEEDBACK_SUMMARY_MAX_LENGTH = 1000;
const FEEDBACK_TOOL_NAME_MAX_LENGTH = 100;

export interface CollectedTurn {
	projectId: string;
	agentId: string;
	threadId: string;
	executionId: string;
	/** The user who started the turn. Integrations and scheduled tasks have none. */
	userId?: string;
}

/**
 * Sends the finished turns of opted-in agents to the n8n team. The instance
 * must allow trace reporting, and the owner of each agent must opt in.
 */
@Service()
export class AgentTraceCollectionService {
	constructor(
		private readonly logger: Logger,
		private readonly agentsConfig: AgentsConfig,
		private readonly globalConfig: GlobalConfig,
		private readonly aiService: AiService,
		private readonly telemetry: TelemetryProxy,
		private readonly agentRepository: AgentRepository,
		private readonly threadRepository: AgentExecutionThreadRepository,
	) {
		this.logger = this.logger.scoped('agents');
	}

	/** Whether the instance lets users share agent traces. */
	get isAllowed(): boolean {
		return this.agentsConfig.allowReportingTraces;
	}

	async isCollecting(agentId: string): Promise<boolean> {
		if (!this.isAllowed) return false;
		return await this.agentRepository.findCollectTraces(agentId);
	}

	/** Whether a `send_feedback` report from the agent reaches the team. Without it, the agent gets no tool. */
	async canSendFeedback(agentId: string): Promise<boolean> {
		if (!this.globalConfig.diagnostics.enabled) return false;
		return await this.isCollecting(agentId);
	}

	async setCollecting(input: {
		projectId: string;
		agentId: string;
		enabled: boolean;
	}): Promise<void> {
		if (!this.isAllowed) throw new NotFoundError('Agent trace collection is not enabled');

		const updated = await this.agentRepository.setCollectTraces(
			input.projectId,
			input.agentId,
			input.enabled,
		);
		if (!updated) throw new NotFoundError(`Agent "${input.agentId}" not found`);
		// The runtime attaches `send_feedback` only while collection is on. Loaded lazily:
		// the runtime depends on this service to decide that.
		const { AgentRuntimeCacheService } = await import('./agent-runtime-cache.service.js');
		Container.get(AgentRuntimeCacheService).clearRuntimes(input.agentId);
	}

	/** Best effort: a failed export is logged and never reaches the run. */
	async collectTurn(turn: CollectedTurn): Promise<void> {
		try {
			if (!this.aiService.isProxyEnabled()) return;
			if (!(await this.isCollecting(turn.agentId))) return;
			// The turn of the parent agent includes its sub-agent sessions.
			const thread = await this.threadRepository.findOneBy({ id: turn.threadId });
			if (!thread || thread.parentThreadId) return;

			// Loaded lazily: the export service depends on the execution service, which calls this one.
			const { AgentSessionLangSmithExportService } = await import(
				'./agent-session-langsmith-export.service.js'
			);
			await Container.get(AgentSessionLangSmithExportService).exportTurn({
				projectId: turn.projectId,
				agentId: turn.agentId,
				threadId: turn.threadId,
				executionId: turn.executionId,
				tokenSubject: turn.userId ?? turn.projectId,
				includeChildSession: async (agentId) => await this.isCollecting(agentId),
			});
		} catch (error) {
			this.logger.warn('Failed to collect agent turn trace', {
				executionId: turn.executionId,
				threadId: turn.threadId,
				agentId: turn.agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Sends a `send_feedback` report as telemetry. The summary and the tool name
	 * are agent-written, so secrets and personal data are removed first. Redaction
	 * runs on the full text before the cut, so a secret that crosses the cut is still found.
	 * A running turn keeps its runtime after the owner opts out, so consent is checked again here.
	 */
	async reportFeedback(
		feedback: AgentFeedbackReport & { agentId: string; projectId: string },
	): Promise<void> {
		if (!(await this.canSendFeedback(feedback.agentId))) return;
		const { agentId, projectId, threadId, runId, category, severity, summary, toolName } = feedback;
		this.telemetry.track(TELEMETRY_EVENT.AGENTS.AGENT_SENT_FEEDBACK, {
			agent_id: agentId,
			project_id: projectId,
			...(threadId ? { thread_id: threadId } : {}),
			...(runId ? { run_id: runId } : {}),
			category,
			severity,
			summary: redactTelemetryText(summary, { maxLength: FEEDBACK_SUMMARY_MAX_LENGTH }),
			...(toolName
				? { tool_name: redactTelemetryText(toolName, { maxLength: FEEDBACK_TOOL_NAME_MAX_LENGTH }) }
				: {}),
		});
	}
}
