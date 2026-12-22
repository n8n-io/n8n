import type { GoldCaseRecord, GoldCaseState } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { truncate } from '@n8n/utils/string/truncate';

import { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { toAgentSessionDetail } from '@/modules/agents/agent-session-read';

import { ReadableSessions } from './readable-sessions';
import { userMessagesOf } from './user-messages';
import { assertAgentInProject } from '../agent-access';
import { GoldCaseRepository } from '../repositories/gold-case.repository';
import { ModelComparisonRepository } from '../repositories/model-comparison.repository';

const FIRST_MESSAGE_LENGTH = 140;

/** Marks sessions as gold cases and lists them. A gold case keeps the user messages of its session. */
@Service()
export class GoldCaseService {
	constructor(
		private readonly repository: GoldCaseRepository,
		private readonly executionService: AgentExecutionService,
		private readonly agents: AgentRepository,
		private readonly readableSessions: ReadableSessions,
		private readonly comparisons: ModelComparisonRepository,
	) {}

	/**
	 * `empty` removes the row, also when the session is gone. `gold` and `rejected` need a session of
	 * the user that did not fail. A rejected case keeps the messages that it had as a gold case.
	 */
	async setState(
		user: User,
		projectId: string,
		agentId: string,
		threadId: string,
		state: GoldCaseState | 'empty',
	): Promise<{ state: GoldCaseState | 'empty' }> {
		// First: every state writes or deletes by agent id, and the route only checks the project.
		await assertAgentInProject(this.agents, projectId, agentId);
		if (state === 'empty') {
			// Removing the row deletes the recordings of the case. A running comparison still replays them.
			if (await this.comparisons.hasUnfinished(agentId)) {
				throw new ConflictError(
					'A model comparison of this agent is running. Remove the gold case after it ends.',
				);
			}
			await this.repository.remove(agentId, threadId);
			return { state };
		}

		const detail = await this.executionService.getThreadDetail(
			threadId,
			projectId,
			agentId,
			user.id,
		);
		if (!detail) throw new NotFoundError(`Session "${threadId}" not found`);
		// The user turns of a replay come from a simulated user, so they are not an example.
		if (detail.thread.isReplay) {
			throw new BadRequestError('A replay of a model comparison cannot be a gold case.');
		}
		const session = toAgentSessionDetail(detail);
		if (session.executions.at(-1)?.status === 'error') {
			throw new BadRequestError('A failed session cannot be a gold case.');
		}

		const existing =
			state === 'rejected' ? await this.repository.findByThread(agentId, threadId) : null;
		const userMessages = existing ? existing.userMessages : userMessagesOf(session);
		if (userMessages.length === 0) {
			throw new BadRequestError('The session has no user message.');
		}

		await this.repository.upsert({ agentId, threadId, state, userMessages, createdBy: user.id });
		return { state };
	}

	/** Only the cases whose session the user can read: a case shows the text of its session. */
	async list(user: User, projectId: string, agentId: string): Promise<GoldCaseRecord[]> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const rows = await this.repository.listByAgent(agentId);
		const readable = await this.readableSessions.of(
			user.id,
			projectId,
			agentId,
			rows.map(({ threadId }) => threadId),
		);
		return rows
			.filter(({ threadId }) => readable.has(threadId))
			.map(({ id, threadId, state, userMessages, goal }) => ({
				id,
				threadId,
				state,
				firstUserMessage: truncate(userMessages[0] ?? '', FIRST_MESSAGE_LENGTH),
				goal,
			}));
	}
}
