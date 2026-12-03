import { Container } from '@n8n/di';

import { KnowledgeSandboxProviderProxy } from '@/modules/knowledge/knowledge-sandbox-provider-proxy';

import { AgentKnowledgeChangeListener } from './knowledge-change.listener';
import { AgentKnowledgeSandboxProvider } from './knowledge-sandbox-provider.adapter';

/**
 * Connects this module to the knowledge module, so that the knowledge module never
 * imports it: hands it the sandbox its mirror runs in, and listens to the changes
 * it reports.
 */
export function registerKnowledgeAdapters(): void {
	Container.get(KnowledgeSandboxProviderProxy).register(
		Container.get(AgentKnowledgeSandboxProvider),
	);
	Container.get(AgentKnowledgeChangeListener).init();
}
