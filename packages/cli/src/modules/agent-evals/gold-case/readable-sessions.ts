import { Service } from '@n8n/di';

import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import { threadBelongsTo } from '@/modules/agents/utils/agent-thread-access';

/**
 * Which original sessions of gold cases a user can read. A gold case keeps the user messages of its
 * session, so its text and its replay are only for a user who can open that session.
 */
@Service()
export class ReadableSessions {
	constructor(private readonly threads: AgentExecutionThreadRepository) {}

	/** The ids in `threadIds` of the sessions that the user can read. A deleted session is not in it. */
	async of(
		userId: string,
		projectId: string,
		agentId: string,
		threadIds: string[],
	): Promise<Set<string>> {
		if (threadIds.length === 0) return new Set();
		const threads = await this.threads.findManyByIds([...new Set(threadIds)]);
		return new Set(
			threads
				.filter((thread) => threadBelongsTo(thread, projectId, agentId, userId))
				.map(({ id }) => id),
		);
	}
}
