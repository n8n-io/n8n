import { Container } from '@n8n/di';

import { KnowledgeCollectionUsageProxy } from '@/modules/knowledge/knowledge-collection-usage-proxy';
import { KnowledgeSandboxProviderProxy } from '@/modules/knowledge/knowledge-sandbox-provider-proxy';

import { AgentKnowledgeChangeListener } from './knowledge-change.listener';
import { AgentKnowledgeSandboxProvider } from './knowledge-sandbox-provider.adapter';
import { AgentRepository } from './repositories/agent.repository';

/**
 * Connects this module to the knowledge module, so that the knowledge module never
 * imports it: hands it the sandbox its mirror runs in and the agents of each
 * collection, and listens to the changes it reports.
 */
export function registerKnowledgeAdapters(): void {
	Container.get(KnowledgeSandboxProviderProxy).register(
		Container.get(AgentKnowledgeSandboxProvider),
	);
	const agentRepository = Container.get(AgentRepository);
	Container.get(KnowledgeCollectionUsageProxy).register({
		countAgentsByCollection: async (collectionIds) =>
			await agentRepository.countUnarchivedByKnowledgeCollection(collectionIds),
		findAgents: async (agentIds, ctx) =>
			await agentRepository.findNamesAndProjectsByIds(agentIds, ctx),
	});
	Container.get(AgentKnowledgeChangeListener).init();
}
