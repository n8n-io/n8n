import type { PushPayload } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { OnPubSubEvent, type PubSubCommandMap } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { type PubSub, Publisher, PushProxy } from '@n8n/backend-services';

import type { AgentExecutionThread } from './entities/agent-execution-thread.entity';
import { AgentClusterService } from './agent-cluster.service';
import { AgentPushRecipientsService } from './agent-push-recipients.service';
import { AgentExecutionThreadRepository } from './repositories/agent-execution-thread.repository';
import { SystemAgentRegistry } from './system-agents/system-agent-registry';
import { threadBelongsTo } from './utils/agent-thread-access';

type AgentExecutionUpdate = PushPayload<'agentExecutionUpdated'>;

@Service()
export class AgentExecutionUpdateBroadcaster {
	constructor(
		private readonly logger: Logger,
		private readonly recipients: AgentPushRecipientsService,
		private readonly push: PushProxy,
		private readonly publisher: Publisher,
		private readonly cluster: AgentClusterService,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly systemAgents: SystemAgentRegistry,
	) {
		this.logger = this.logger.scoped('agents');
	}

	notify(data: AgentExecutionUpdate): void {
		void this.broadcast(data).catch((error: unknown) => {
			this.logger.warn('Failed to broadcast agent execution update', {
				executionId: data.executionId,
				threadId: data.threadId,
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	private async broadcast(data: AgentExecutionUpdate): Promise<void> {
		const thread = await this.threadRepository.findOneBy({ id: data.threadId });
		if (!thread || thread.projectId !== data.projectId || thread.agentId !== data.agentId) return;
		const userIds = await this.getRecipients(thread);
		if (userIds.length === 0) return;

		this.push.sendToUsers({ type: 'agentExecutionUpdated', data }, userIds);

		await this.relay({ command: 'relay-agent-execution-update', payload: { data, userIds } });
	}

	notifyBackgroundJobsUpdated(agentId: string, threadId: string): void {
		void this.broadcastBackgroundJobsUpdated(agentId, threadId).catch((error: unknown) => {
			this.logger.warn('Failed to broadcast background job update', { agentId, threadId, error });
		});
	}

	private async broadcastBackgroundJobsUpdated(agentId: string, threadId: string): Promise<void> {
		const thread = await this.threadRepository.findOneBy({ id: threadId });
		if (!thread || thread.agentId !== agentId) return;

		const data = { projectId: thread.projectId, agentId, threadId };
		const userIds = await this.getRecipients(thread);
		if (userIds.length === 0) return;

		this.push.sendToUsers({ type: 'agentBackgroundTasksUpdated', data }, userIds);
		await this.relay({
			command: 'relay-agent-background-tasks-update',
			payload: { data, userIds },
		});
	}

	/** Tells the users of a thread its new generated title, so open lists show it at once. */
	notifyThreadTitleUpdated(data: PushPayload<'agentThreadTitleUpdated'>): void {
		void this.broadcastThreadTitleUpdated(data).catch((error: unknown) => {
			this.logger.warn('Failed to broadcast agent thread title update', {
				threadId: data.threadId,
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	private async broadcastThreadTitleUpdated(
		data: PushPayload<'agentThreadTitleUpdated'>,
	): Promise<void> {
		const thread = await this.threadRepository.findOneBy({ id: data.threadId });
		if (!thread || thread.projectId !== data.projectId || thread.agentId !== data.agentId) return;
		const userIds = await this.getRecipients(thread);
		if (userIds.length === 0) return;

		this.push.sendToUsers({ type: 'agentThreadTitleUpdated', data }, userIds);
		await this.relay({ command: 'relay-agent-thread-title-update', payload: { data, userIds } });
	}

	@OnPubSubEvent('relay-agent-thread-title-update', { instanceType: 'main' })
	handleThreadTitleRelay({
		data,
		userIds,
	}: PubSubCommandMap['relay-agent-thread-title-update']): void {
		if (this.systemAgents.get(data.agentId)?.visibility === 'internal') return;
		this.push.sendToUsers({ type: 'agentThreadTitleUpdated', data }, userIds);
	}

	notifyQueueUpdated(threadId: string): void {
		void this.broadcastQueueUpdated(threadId).catch((error: unknown) => {
			this.logger.warn('Failed to broadcast agent queue update', { threadId, error });
		});
	}

	private async broadcastQueueUpdated(threadId: string): Promise<void> {
		const thread = await this.threadRepository.findOneBy({ id: threadId });
		if (!thread || thread.accessScope !== 'user' || !thread.ownerId) return;
		const data = { projectId: thread.projectId, agentId: thread.agentId, threadId };
		const userIds = await this.getRecipients(thread);
		if (userIds.length === 0) return;
		this.push.sendToUsers({ type: 'agentMessageQueueUpdated', data }, userIds);
		await this.relay({ command: 'relay-agent-message-queue-update', payload: { data, userIds } });
	}

	/** Browsers can be connected to any main. Oversized updates are skipped: clients refetch. */
	private async relay(
		command: Extract<
			PubSub.Command,
			{
				command:
					| 'relay-agent-execution-update'
					| 'relay-agent-background-tasks-update'
					| 'relay-agent-message-queue-update'
					| 'relay-agent-thread-title-update';
			}
		>,
	): Promise<void> {
		if (!this.cluster.shouldRelayAcrossProcesses()) return;
		if (!this.cluster.fitsInPubSubMessage(command.payload)) {
			this.logger.warn('Skipped an agent update relay because the payload is too large', {
				command: command.command,
				threadId: command.payload.data.threadId,
			});
			this.cluster.metrics.record({ type: 'relay-dropped', channel: 'execution-update' });
			return;
		}
		await this.publisher.publishCommand(command);
	}

	@OnPubSubEvent('relay-agent-message-queue-update', { instanceType: 'main' })
	handleQueueRelay({ data, userIds }: PubSubCommandMap['relay-agent-message-queue-update']): void {
		if (this.systemAgents.get(data.agentId)?.visibility === 'internal') return;
		this.push.sendToUsers({ type: 'agentMessageQueueUpdated', data }, userIds);
	}

	private async getRecipients(thread: AgentExecutionThread): Promise<string[]> {
		if (this.systemAgents.get(thread.agentId)?.visibility === 'internal') return [];
		// A private thread's owner needs only the scope to use it: a chat-only member has no agent:read.
		const scope = thread.accessScope === 'user' ? 'agent:execute' : 'agent:read';
		const userIds = await this.recipients.getProjectUsersWithScope(thread.projectId, scope);
		return userIds.filter((id) => threadBelongsTo(thread, thread.projectId, thread.agentId, id));
	}

	@OnPubSubEvent('relay-agent-background-tasks-update', { instanceType: 'main' })
	handleBackgroundJobsRelay({
		data,
		userIds,
	}: PubSubCommandMap['relay-agent-background-tasks-update']): void {
		if (this.systemAgents.get(data.agentId)?.visibility === 'internal') return;
		this.push.sendToUsers({ type: 'agentBackgroundTasksUpdated', data }, userIds);
	}

	@OnPubSubEvent('relay-agent-execution-update', { instanceType: 'main' })
	handleRelay({ data, userIds }: PubSubCommandMap['relay-agent-execution-update']): void {
		if (this.systemAgents.get(data.agentId)?.visibility === 'internal') return;
		this.push.sendToUsers({ type: 'agentExecutionUpdated', data }, userIds);
	}
}
