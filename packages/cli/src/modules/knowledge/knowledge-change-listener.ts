/**
 * What the knowledge module tells a consumer after a change to the knowledge of its
 * agents. The agents module implements it over its runtime cache and its sandbox
 * runtime, which keep ownership of what a change means for an agent.
 */
export interface KnowledgeChangeListener {
	/** Runs after a collection delete commits, with the agents that used it. Best effort; never throws. */
	onCollectionDeleted(agentIds: string[]): Promise<void>;
}
