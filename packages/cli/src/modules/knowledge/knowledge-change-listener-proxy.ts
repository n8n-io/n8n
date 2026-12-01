import { Service } from '@n8n/di';

import type { KnowledgeChangeListener } from './knowledge-change-listener';

/**
 * Holds the `KnowledgeChangeListener` a consumer registers on init (the agents module)
 * and stands in for it inside the module, as `KnowledgeSandboxProviderProxy` does for
 * the sandbox. A change has committed by the time it is called, so without a listener
 * it does nothing instead of throwing: there is no consumer to tell.
 */
@Service()
export class KnowledgeChangeListenerProxy implements KnowledgeChangeListener {
	private listener: KnowledgeChangeListener | null = null;

	register(listener: KnowledgeChangeListener): void {
		this.listener = listener;
	}

	/** Whether a consumer registered its listener. */
	get isRegistered(): boolean {
		return this.listener !== null;
	}

	async onCollectionDeleted(agentIds: string[]): Promise<void> {
		if (!this.listener || agentIds.length === 0) {
			return;
		}

		await this.listener.onCollectionDeleted(agentIds);
	}
}
