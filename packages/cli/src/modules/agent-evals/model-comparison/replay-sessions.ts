import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';

/**
 * Deletes the sessions that the runs of a comparison replayed, when a replay replaces the runs or the
 * comparison is deleted. A replay session is a private session of the user who ran it, so it is
 * deleted as that user. Only sessions marked as replays of this agent are deleted.
 */
@Service()
export class ReplaySessions {
	constructor(
		private readonly logger: Logger,
		private readonly threads: AgentExecutionThreadRepository,
		private readonly executionService: AgentExecutionService,
	) {}

	/** Never rejects: a session that stays is only stale data. */
	async delete(
		projectId: string,
		agentId: string,
		sessionIds: Array<string | null>,
	): Promise<void> {
		const ids = [...new Set(sessionIds.filter((id): id is string => id !== null))];
		if (ids.length === 0) return;
		try {
			const sessions = await this.threads.findManyByIds(ids);
			for (const session of sessions) {
				if (!session.isReplay || session.agentId !== agentId || session.projectId !== projectId) {
					continue;
				}
				if (!session.ownerId) continue;
				try {
					await this.executionService.deleteThread(projectId, agentId, session.id, session.ownerId);
				} catch (error) {
					this.logger.warn('[ModelComparison] A replay session was not deleted', {
						sessionId: session.id,
						error: getErrorMessage(error),
					});
				}
			}
		} catch (error) {
			this.logger.warn('[ModelComparison] The replay sessions were not deleted', {
				agentId,
				error: getErrorMessage(error),
			});
		}
	}
}
