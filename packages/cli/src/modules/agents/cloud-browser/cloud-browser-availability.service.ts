import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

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
		private readonly logger: Logger,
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
			(await this.isEnabledForAgent({ rootAgentId, agentId }))
		);
	}

	/** Only a system agent can turn the browser on, for itself or for a sub-agent. */
	private async isEnabledForAgent({
		rootAgentId,
		agentId,
	}: { rootAgentId: string; agentId: string }) {
		const systemAgent = this.systemAgents.get(rootAgentId);
		if (!systemAgent?.isCloudBrowserEnabled) return false;
		try {
			return await systemAgent.isCloudBrowserEnabled(agentId);
		} catch (error) {
			// The run continues without the browser.
			this.logger.warn('Could not check if the cloud browser is on for an agent', {
				rootAgentId,
				agentId,
				error: ensureError(error).message,
			});
			return false;
		}
	}
}
