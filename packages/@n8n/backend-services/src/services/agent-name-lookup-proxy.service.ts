import { Service } from '@n8n/di';

export interface AgentNameLookup {
	/** The name of each agent among `agentIds`. An agent that does not exist is not in the map. */
	findNamesByIds(agentIds: string[]): Promise<Map<string, string>>;
}

/**
 * Lets a module show agent names without an import of the agents module. The agents module
 * registers the provider on init. Without a provider, no agent has a name.
 */
@Service()
export class AgentNameLookupProxy implements AgentNameLookup {
	private provider: AgentNameLookup | null = null;

	registerProvider(provider: AgentNameLookup): void {
		this.provider = provider;
	}

	async findNamesByIds(agentIds: string[]): Promise<Map<string, string>> {
		if (!this.provider || agentIds.length === 0) return new Map();
		return await this.provider.findNamesByIds(agentIds);
	}
}
