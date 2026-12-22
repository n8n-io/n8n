import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import type { KnowledgeEventMap } from '@/modules/knowledge/knowledge-events';
import { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';

import { AgentRuntimeCacheService } from './agent-runtime-cache.service';
import { AgentRepository } from './repositories/agent.repository';

type CollectionRemovedEvent = KnowledgeEventMap['knowledge-collection-removed-from-agents'];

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
		this.eventService.on('knowledge-collection-removed-from-agents', (event) => {
			this.onCollectionRemoved(event);
		});
		// The knowledge tools are attached when a runtime is built, so these runtimes must be built again.
		this.eventService.on('knowledge-collections-switch-changed', ({ agentIds }) => {
			for (const agentId of agentIds) {
				this.runtimeCacheService.clearRuntimes(agentId);
			}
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
	private onCollectionRemoved(event: CollectionRemovedEvent): void {
		for (const agentId of event.agentIds) {
			this.runtimeCacheService.clearRuntimes(agentId);
		}

		// Runs in the background, because it is slow when there are many agents.
		void this.destroySandboxesWithoutFiles(event);
	}

	/** Never throws: the change already committed, so an error is only logged. */
	private async destroySandboxesWithoutFiles({
		collectionId,
		agentIds,
		reason,
	}: CollectionRemovedEvent): Promise<void> {
		const agents = await this.agentRepository
			.findProjectIdsByIds(agentIds)
			.catch((error: unknown) => {
				this.logger.warn('Failed to load the projects of refreshed agents', {
					agentIds,
					collectionId,
					reason,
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
					collectionId,
					reason,
					error: ensureError(error).message,
				});
			}
		}
	}
}
