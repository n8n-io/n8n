import { Service } from '@n8n/di';

import { AiGatewayBrowserUseService } from '@/services/ai-gateway-browser-use.service';

import { AgentExecutionLiveness } from '../agent-execution-liveness';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';

/** Tells if a run can have the cloud browser tools. */
@Service()
export class CloudBrowserAvailabilityService {
	constructor(
		private readonly gatewayBrowserUse: AiGatewayBrowserUseService,
		private readonly liveness: AgentExecutionLiveness,
		private readonly systemAgents: SystemAgentRegistry,
	) {}

	/**
	 * `agentId` is the agent of the run. `rootAgentId` is the agent at the root
	 * of its delegation tree.
	 */
	async isAvailable({
		rootAgentId,
		agentId,
	}: { rootAgentId: string; agentId: string }): Promise<boolean> {
		return (
			this.gatewayBrowserUse.isGatewayBrowserUseEnabled() &&
			// One process holds the connection of a session, and no other process can reach it.
			this.liveness.isSingleProcess() &&
			// Only a system agent can turn the browser on, for itself or for a sub-agent.
			(await this.systemAgents.get(rootAgentId)?.isCloudBrowserEnabled?.(agentId)) === true
		);
	}
}
