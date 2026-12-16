import type { OperationContext } from '@n8n/db';

/** An agent that uses a collection. */
export interface KnowledgeCollectionAgent {
	id: string;
	name: string;
	projectId: string;
	isArchived: boolean;
}

/**
 * What the knowledge module needs to know about the agents that use a collection.
 * The agents module implements it and registers it on `KnowledgeCollectionUsageProxy`
 * on init, so this module never imports the agents module.
 */
export abstract class KnowledgeCollectionUsage {
	/**
	 * Agents per collection, without archived agents. An archived agent keeps its link,
	 * so it counts again when it is unarchived. Collections nobody uses are left out.
	 */
	abstract countAgentsByCollection(collectionIds: string[]): Promise<Map<string, number>>;

	/** The project agents among `agentIds`, archived agents included. */
	abstract findAgents(
		agentIds: string[],
		ctx: OperationContext,
	): Promise<KnowledgeCollectionAgent[]>;

	/**
	 * Whether an admin has Agents on. Collections are off while it is false. Read from the
	 * database, not from the cached module settings, which workers do not refresh.
	 * Temporary, while Agents are the only consumer of knowledge.
	 */
	abstract isAgentsEnabled(): Promise<boolean>;
}
