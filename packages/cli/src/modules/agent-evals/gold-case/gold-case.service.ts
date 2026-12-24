import type { GoldCaseRecord, GoldCaseState } from '@n8n/api-types';
import { UserRepository } from '@n8n/db';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { truncate } from '@n8n/utils/string/truncate';

import { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import { renderAuthor } from '@/modules/agents/repositories/agent-history.repository';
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
		private readonly users: UserRepository,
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

	/**
	 * Writes the user messages of the session again into its gold case, so that the turns after the
	 * mark are also replayed. It never makes or changes the state: a rejected case or a session with
	 * no case is not written. A session that cannot be a gold case (gone, a replay, failed, or with no
	 * user message) gives `refreshed: false` and no error, because the editor calls this after each
	 * turn without a user action.
	 */
	async refreshMessages(
		user: User,
		projectId: string,
		agentId: string,
		threadId: string,
	): Promise<{ refreshed: boolean }> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const detail = await this.executionService.getThreadDetail(
			threadId,
			projectId,
			agentId,
			user.id,
		);
		if (!detail || detail.thread.isReplay) return { refreshed: false };
		const session = toAgentSessionDetail(detail);
		if (session.executions.at(-1)?.status === 'error') return { refreshed: false };
		const userMessages = userMessagesOf(session);
		if (userMessages.length === 0) return { refreshed: false };

		const refreshed = await this.repository.updateGoldMessages(agentId, threadId, userMessages);
		return { refreshed };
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
		const visible = rows.filter(({ threadId }) => readable.has(threadId));
		const creatorIds = [
			...new Set(visible.flatMap(({ createdBy }) => (createdBy ? [createdBy] : []))),
		];
		const creators = creatorIds.length > 0 ? await this.users.findManyByIds(creatorIds) : [];
		const names = new Map(creators.map((creator) => [creator.id, renderAuthor(creator)]));
		return visible.map(({ id, threadId, state, userMessages, goal, createdBy, source }) => ({
			id,
			threadId,
			state,
			firstUserMessage: truncate(userMessages[0] ?? '', FIRST_MESSAGE_LENGTH),
			goal,
			createdBy,
			createdByName: (createdBy && names.get(createdBy)) ?? null,
			source,
		}));
	}

	/** Replaces the goal of a gold case. The user edits the goal that n8n found. */
	async setGoal(
		user: User,
		projectId: string,
		agentId: string,
		threadId: string,
		goal: string,
	): Promise<{ goal: string }> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const readable = await this.readableSessions.of(user.id, projectId, agentId, [threadId]);
		if (!readable.has(threadId)) {
			throw new NotFoundError(`Gold case for session "${threadId}" not found`);
		}
		if (!(await this.repository.updateGoal(agentId, threadId, goal))) {
			throw new NotFoundError(`Gold case for session "${threadId}" not found`);
		}
		return { goal };
	}
}
