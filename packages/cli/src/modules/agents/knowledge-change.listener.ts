import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';

import { AgentRuntimeCacheService } from './agent-runtime-cache.service';
import { AgentRepository } from './repositories/agent.repository';

/**
 * What a change to the knowledge of an agent means in this module. The knowledge
 * module emits the change on `EventService`, and this module subscribes on init.
 */
@Service()
export class AgentKnowledgeChangeListener {
	constructor(
		private readonly eventService: EventService,
		private readonly agentRepository: AgentRepository,
		private readonly runtimeCacheService: AgentRuntimeCacheService,
		private readonly knowledgeRetrievalService: KnowledgeRetrievalService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	init(): void {
		this.eventService.on('knowledge-collection-deleted', ({ agentIds }) => {
			this.onCollectionDeleted(agentIds);
		});
	}

	/**
	 * Clears the cached runtime of each agent now, so its next message no longer sees
	 * the collection.
	 *
	 * Then deletes the sandbox of each agent that has no files left.
	 *
	 * Not `async` because nobody awaits an event handler, so an error must not become a rejected promise.
	 */
	private onCollectionDeleted(agentIds: string[]): void {
		for (const agentId of agentIds) {
			this.runtimeCacheService.clearRuntimes(agentId);
		}

		// Runs in the background, because it is slow when there are many agents.
		void this.destroySandboxesWithoutFiles(agentIds);
	}

	/**
	 * Never throws: the collection is already deleted, so an error is only logged.
	 * */
	private async destroySandboxesWithoutFiles(agentIds: string[]): Promise<void> {
		const agents = await this.agentRepository
			.findProjectIdsByIds(agentIds)
			.catch((error: unknown) => {
				this.logger.warn('Failed to load the projects of refreshed agents', {
					agentIds,
					error: ensureError(error).message,
				});
				return [];
			});

		// One agent at a time, so a large collection does not flood the provider.
		for (const agent of agents) {
			const scope: KnowledgeConsumerScope = {
				kind: 'agent',
				projectId: agent.projectId,
				agentId: agent.id,
			};

			try {
				await this.knowledgeRetrievalService.destroySandboxWithoutFiles(scope);
			} catch (error) {
				this.logger.warn('Failed to check the knowledge sandbox of a refreshed agent', {
					agentId: agent.id,
					projectId: agent.projectId,
					error: ensureError(error).message,
				});
			}
		}
	}
}
