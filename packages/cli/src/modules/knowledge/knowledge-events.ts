/** Why agents lost a collection. */
export type KnowledgeCollectionRemovalReason = 'deleted' | 'moved';

/** What this module tells its consumers through `EventService`. The agents module listens. */
export interface KnowledgeEventMap {
	/**
	 * A change that took a collection away from agents committed: a delete of the
	 * collection, or a move to a project that the agents are not in.
	 */
	'knowledge-collection-removed-from-agents': {
		collectionId: string;
		agentIds: string[];
		reason: KnowledgeCollectionRemovalReason;
	};

	/** An admin turned collections on or off for the instance. `agentIds` are the agents that use a collection. */
	'knowledge-collections-switch-changed': {
		enabled: boolean;
		agentIds: string[];
	};
}

declare module '@n8n/backend-services' {
	interface EventMap extends KnowledgeEventMap {}
}
