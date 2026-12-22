import { INLINE_SUB_AGENT_ID } from '@n8n/agents';
import type { AgentSessionStopResponse } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { ExecutionsConfig } from '@n8n/config';
import { OnPubSubEvent, type PubSubCommandMap } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ConflictError, NotFoundError } from '@n8n/errors';
import { sleep } from '@n8n/utils/sleep';

import { Publisher } from '@n8n/backend-services';

import { AgentExecutionThreadRepository } from './repositories/agent-execution-thread.repository';
import { AgentExecutionService } from './agent-execution.service';
import { AgentChatExecutionService } from './agent-chat-execution.service';
import { AgentMessageQueueService } from './agent-message-queue.service';
import { AgentQueuedTestStreamService } from './agent-queued-test-stream.service';
import { AgentChatAttachmentService } from './agent-chat-attachment.service';
import { AgentGoalBasedTelemetryService } from './agent-goal-based-telemetry.service';
import { AgentWakeupTimerService } from './scheduling/agent-wakeup-timer.service';
import { SystemAgentRegistry } from './system-agents/system-agent-registry';

@Service()
export class AgentSessionStopService {
	constructor(
		private readonly executionService: AgentExecutionService,
		private readonly messageQueue: AgentMessageQueueService,
		private readonly publisher: Publisher,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly systemAgents: SystemAgentRegistry,
		private readonly chatExecutionService: AgentChatExecutionService,
		private readonly queuedStreams: AgentQueuedTestStreamService,
		private readonly attachments: AgentChatAttachmentService,
		private readonly threads: AgentExecutionThreadRepository,
		private readonly goalBasedTelemetry: AgentGoalBasedTelemetryService,
		private readonly wakeupTimerService?: AgentWakeupTimerService,
		private readonly logger?: Logger,
	) {}

	async stopSession(
		projectId: string,
		agentId: string,
		threadId: string,
		userId: string,
	): Promise<AgentSessionStopResponse> {
		const thread = await this.executionService.findAccessibleThreadById(
			threadId,
			projectId,
			agentId,
			userId,
		);
		if (!thread || this.systemAgents.has(agentId)) {
			throw new NotFoundError('Session not found');
		}

		// Cancel wakeups before the queue drain. A due timer enqueues a hidden
		// wake message; if the drain runs first, that message can start a new turn
		// after the user stopped the session.
		const cancelledWakeups = await this.cancelWakeupsUntilIdle(threadId, { projectId, agentId });
		const { executionIds, queueIds, attachmentIds } =
			await this.messageQueue.prepareSessionStop(threadId);
		if (executionIds.length === 0 && queueIds.length === 0) {
			if (cancelledWakeups === 0) {
				return { cancelRequested: false };
			}
			void this.goalBasedTelemetry.trackUserStoppedRun({
				agentId,
				threadId,
				userId,
				surface: 'sessions',
				stopKind: 'session',
			});
			return { cancelRequested: true };
		}

		void this.goalBasedTelemetry.trackUserStoppedRun({
			agentId,
			threadId,
			userId,
			surface: 'sessions',
			stopKind: 'session',
		});

		const payload = { agentId, threadId, executionIds, queueIds };
		this.onStopSession(payload);
		try {
			if (this.executionsConfig.mode === 'queue') {
				await this.publisher.publishCommand({
					command: 'stop-agent-session',
					payload,
				});
			}
		} finally {
			await Promise.all([
				this.chatExecutionService.cancelSessionWork(agentId, threadId, executionIds),
				this.attachments.deleteByIds(attachmentIds),
			]);
		}

		return { cancelRequested: true };
	}

	private async cancelWakeupsUntilIdle(
		threadId: string,
		scope?: { projectId: string; agentId: string },
	): Promise<number> {
		if (!this.wakeupTimerService) return 0;

		const maxAttempts = 50;
		for (let attempt = 0; attempt < maxAttempts; attempt++) {
			try {
				return (await this.wakeupTimerService.cancelAllForThread(threadId, scope)) ?? 0;
			} catch (error) {
				if (error instanceof ConflictError && attempt < maxAttempts - 1) {
					await sleep(100);
					continue;
				}
				this.logger?.warn('Failed to cancel wakeup timers on session stop', {
					threadId,
					error: error instanceof Error ? error.message : String(error),
				});
				return 0;
			}
		}
		return 0;
	}

	/**
	 * Abort one execution. A controller on this process stops immediately.
	 * In queue mode the same command reaches the main that holds the run.
	 * Returns false when this process has no controller and no other main can.
	 */
	async abortExecution(agentId: string, threadId: string, executionId: string): Promise<boolean> {
		if (this.executionService.stopExecution(executionId)) {
			this.chatExecutionService.stopSessionExecutions(agentId, threadId, [executionId]);
			return true;
		}
		if (this.executionsConfig.mode !== 'queue') return false;

		await this.publisher.publishCommand({
			command: 'stop-agent-session',
			payload: { agentId, threadId, executionIds: [executionId] },
		});
		return true;
	}

	/** Internal cleanup includes system and delegated sessions in this project. */
	async stopProjectSessions(projectId: string): Promise<void> {
		let threadsWithWakeups: Set<string> | null = null;
		if (this.wakeupTimerService) {
			try {
				threadsWithWakeups = new Set(
					await this.wakeupTimerService.findPendingThreadIdsByProject(projectId),
				);
			} catch {
				// Best effort: fall back to cancelling wakeups for every thread when lookup fails.
			}
		}

		for (const thread of await this.threads.findMemoryThreadsForProject(projectId)) {
			try {
				if (threadsWithWakeups === null || threadsWithWakeups.has(thread.id)) {
					await this.cancelWakeupsUntilIdle(thread.id);
				}
				const { executionIds, queueIds } = await this.messageQueue.prepareSessionStop(thread.id, {
					preserveInput: true,
				});
				const payload = {
					agentId: thread.agentId ?? INLINE_SUB_AGENT_ID,
					threadId: thread.id,
					executionIds,
					queueIds,
				};
				this.onStopSession(payload);
				if (this.executionsConfig.mode === 'queue')
					await this.publisher.publishCommand({ command: 'stop-agent-session', payload });
				if (thread.agentId)
					await this.chatExecutionService.cancelProjectSessionWork(thread.agentId, thread.id);
			} catch (error) {
				if (!(error instanceof NotFoundError)) throw error;
			}
		}
	}

	@OnPubSubEvent('stop-agent-session')
	onStopSession({
		agentId,
		threadId,
		executionIds,
		queueIds = [],
	}: PubSubCommandMap['stop-agent-session']): void {
		const localExecutionIds = executionIds.filter((id) => this.executionService.stopExecution(id));
		this.chatExecutionService.stopSessionExecutions(agentId, threadId, localExecutionIds);
		this.queuedStreams.closeQueuedStreams(queueIds);
	}
}
