/**
 * What the knowledge module tells a consumer after a change to the knowledge of its
 * agents. The agents module implements it over its runtime cache and its sandbox
 * runtime, which keep ownership of what a change means for an agent.
 */
export interface KnowledgeChangeListener {
	/**
	 * After a change to their knowledge commits, such as a collection delete: the agents
	 * pick it up. Best effort; never throws.
	 */
	refreshAgents(agentIds: string[]): Promise<void>;
}
