/** What this module tells its consumers through `EventService`. The agents module listens. */
export interface KnowledgeEventMap {
	/** A collection delete committed. `agentIds` are the agents that used the collection. */
	'knowledge-collection-deleted': { agentIds: string[] };
}

declare module '@n8n/backend-services' {
	interface EventMap extends KnowledgeEventMap {}
}
