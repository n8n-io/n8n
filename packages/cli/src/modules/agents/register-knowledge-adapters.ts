import { Container } from '@n8n/di';

import { KnowledgeChangeListenerProxy } from '@/modules/knowledge/knowledge-change-listener-proxy';
import { KnowledgeSandboxProviderProxy } from '@/modules/knowledge/knowledge-sandbox-provider-proxy';

import { AgentKnowledgeChangeListener } from './knowledge-change-listener.adapter';
import { AgentKnowledgeSandboxProvider } from './knowledge-sandbox-provider.adapter';

/**
 * Hands the knowledge module what it needs from this module, so that it never imports
 * it: the sandbox its mirror runs in, and what to do after a change to the knowledge
 * of an agent.
 */
export function registerKnowledgeAdapters(): void {
	Container.get(KnowledgeSandboxProviderProxy).register(
		Container.get(AgentKnowledgeSandboxProvider),
	);
	Container.get(KnowledgeChangeListenerProxy).register(Container.get(AgentKnowledgeChangeListener));
}
