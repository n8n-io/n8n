import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import {
	KnowledgeCollectionUsage,
	type KnowledgeCollectionAgent,
} from './knowledge-collection-usage';

/**
 * Holds the `KnowledgeCollectionUsage` of the agents module, which registers it on init.
 * Services that the container creates before then still get a working instance. Until
 * the registration (the agents module is off), no agent uses a collection and Agents
 * count as off.
 */
@Service()
export class KnowledgeCollectionUsageProxy extends KnowledgeCollectionUsage {
	private impl: KnowledgeCollectionUsage | null = null;

	register(impl: KnowledgeCollectionUsage): void {
		this.impl = impl;
	}

	async countAgentsByCollection(collectionIds: string[]): Promise<Map<string, number>> {
		if (!this.impl || collectionIds.length === 0) return new Map();
		return await this.impl.countAgentsByCollection(collectionIds);
	}

	async findAgents(agentIds: string[], ctx: OperationContext): Promise<KnowledgeCollectionAgent[]> {
		if (!this.impl || agentIds.length === 0) return [];
		return await this.impl.findAgents(agentIds, ctx);
	}

	async isAgentsEnabled(): Promise<boolean> {
		if (!this.impl) return false;
		return await this.impl.isAgentsEnabled();
	}
}
