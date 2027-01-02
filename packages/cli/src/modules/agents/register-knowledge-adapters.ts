import { Container } from '@n8n/di';

import { KnowledgeCollectionUsageProxy } from '@/modules/knowledge/knowledge-collection-usage-proxy';
import { KnowledgeSandboxProviderProxy } from '@/modules/knowledge/knowledge-sandbox-provider-proxy';

import { AgentsSettingsService } from './agents-settings.service';
import { AgentKnowledgeChangeListener } from './knowledge-change.listener';
import { AgentKnowledgeSandboxProvider } from './knowledge-sandbox-provider.adapter';
import { AgentRepository } from './repositories/agent.repository';

/**
 * Connects this module to the knowledge module, so that the knowledge module never
 * imports it: hands it the sandbox its mirror runs in, the agents of each
 * collection and the Agents switch, and listens to the changes it reports.
 */
export function registerKnowledgeAdapters(): void {
	Container.get(KnowledgeSandboxProviderProxy).register(
		Container.get(AgentKnowledgeSandboxProvider),
	);
	const agentRepository = Container.get(AgentRepository);
	const agentsSettings = Container.get(AgentsSettingsService);
	Container.get(KnowledgeCollectionUsageProxy).register({
		countAgentsByCollection: async (collectionIds) =>
			await agentRepository.countUnarchivedByKnowledgeCollection(collectionIds),
		findAgents: async (agentIds, ctx) =>
			await agentRepository.findNamesAndProjectsByIds(agentIds, ctx),
		isAgentsEnabled: async () => await agentsSettings.getEnabled(),
	});
	Container.get(AgentKnowledgeChangeListener).init();
}
