import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';

import { SystemAgentConversationRepository } from '../repositories/system-agent-conversation.repository';

/** The conversations of one user with one system agent in one project. */
export interface SystemAgentConversationScope {
	agentId: string;
	userId: string;
	projectId: string;
}

export interface SystemAgentThreadListScope extends SystemAgentConversationScope {
	/** The session the user is in now. Lists and searches leave it out. */
	excludeThreadId: string;
}

export interface SystemAgentConversationThread {
	id: string;
	/** Empty when the session has no title yet. */
	title: string;
	updatedAt: Date;
}

export interface SystemAgentConversationMessage {
	id: string;
	role: string;
	/** When the message entered the conversation. The runtime orders its history by this time. */
	createdAt: Date;
	/** The serialized `AgentMessage`. */
	content: string;
}

/**
 * Selects messages by their role and by text in the serialized message. All
 * the fields that are set must match.
 */
export interface SystemAgentMessageFilter {
	roles?: string[];
	/** Case-insensitive text that the message contains. */
	text?: string;
	/** The message contains at least one of these. */
	containsAny?: string[];
	/** The message contains none of these. */
	containsNone?: string[];
}

export interface SystemAgentMessageQuery {
	/** Messages that match at least one filter. Absent or empty: every shown message. */
	match?: SystemAgentMessageFilter[];
	order: 'oldest-first' | 'newest-first';
	limit: number;
	/** Only this message. */
	messageId?: string;
	/**
	 * Only the messages before or after this position. `createdAt` is the
	 * `createdAt` of a returned message: the time it entered the conversation.
	 */
	boundary?: {
		createdAt: Date;
		id: string;
		side: 'before' | 'after';
		/** Also the message at the position. */
		inclusive?: boolean;
	};
}

/**
 * Reads the past conversations of a user with a system agent, for the module
 * that owns the agent. Each read is limited to the private top-level sessions
 * of the user in the project. A session of another user or project reads as
 * missing. Hidden machine turns and inputs that the runtime did not consume
 * are not part of a conversation.
 */
@Service()
export class SystemAgentConversationService {
	constructor(private readonly repository: SystemAgentConversationRepository) {}

	/** The provider gets the input in options. A retry uses the same message ID. */
	async startInternalTurn(params: {
		agentId: string;
		threadId: string;
		projectId: string;
		user: User;
		messageId: string;
		options: Record<string, unknown>;
	}): Promise<void> {
		const { agentId, threadId, projectId, user, messageId, options } = params;
		// History reads also run when Agents is off. Load the runtime only for writes.
		const { SystemAgentExecutionService } = await import('./system-agent-execution.service.js');
		const execution = Container.get(SystemAgentExecutionService);
		if (execution.getProvider(agentId).visibility !== 'internal') {
			throw new NotFoundError('Internal agent not found');
		}
		await execution.createThread({ agentId, threadId, projectId, user });
		await execution.sendMessage({
			agentId,
			threadId,
			user,
			messageId,
			options,
			message: '',
			hidden: true,
		});
	}

	async cancelInternalTurn(
		agentId: string,
		threadId: string,
	): Promise<'absent' | 'discarded' | 'running'> {
		const { AgentMessageQueueService } = await import('../agent-message-queue.service.js');
		const queue = Container.get(AgentMessageQueueService);
		let stop;
		try {
			stop = await queue.prepareSessionStop(threadId, { agentId });
		} catch (error) {
			if (error instanceof NotFoundError) return 'absent';
			throw error;
		}
		if (stop.executionIds.length === 0) return stop.queueIds.length > 0 ? 'discarded' : 'absent';
		const { AgentSessionStopService } = await import('../agent-session-stop.service.js');
		const sessions = Container.get(AgentSessionStopService);
		for (const id of stop.executionIds) {
			await sessions.abortExecution(agentId, threadId, id);
		}
		return 'running';
	}

	async isInternalTurnActive(agentId: string, threadId: string): Promise<boolean> {
		return await this.repository.hasActiveTurn(agentId, threadId);
	}

	/**
	 * Sessions whose title contains `query`, or that have a message that
	 * matches one of the `match` filters. Newest first.
	 */
	async searchThreads(
		scope: SystemAgentThreadListScope,
		search: { query: string; match: SystemAgentMessageFilter[]; limit: number },
	): Promise<SystemAgentConversationThread[]> {
		return await this.repository.searchThreads(scope, search);
	}

	/** Sessions that hold a message, newest first. */
	async listThreads(
		scope: SystemAgentThreadListScope,
		limit: number,
	): Promise<SystemAgentConversationThread[]> {
		return await this.repository.listThreads(scope, limit);
	}

	/** The number of sessions that {@link listThreads} pages over. */
	async countThreads(scope: SystemAgentThreadListScope): Promise<number> {
		return await this.repository.countThreads(scope);
	}

	async findThread(
		scope: SystemAgentConversationScope,
		threadId: string,
	): Promise<{ id: string; title: string } | null> {
		return await this.repository.findThread(scope, threadId);
	}

	async readMessages(
		scope: SystemAgentConversationScope,
		threadId: string,
		query: SystemAgentMessageQuery,
	): Promise<SystemAgentConversationMessage[]> {
		return await this.repository.readMessages(scope, threadId, query);
	}
}
