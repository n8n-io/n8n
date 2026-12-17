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
	 * Whether this instance can run a cloud browser: the gateway browser is on,
	 * and one process runs agent executions. It never throws: every system-agent
	 * turn calls it, and a failed check must not stop the turn.
	 */
	isSupportedOnInstance(): boolean {
		try {
			if (!this.gatewayBrowserUse.isGatewayBrowserUseEnabled()) return false;

			// No multi-main support for now: the browser session lives in the memory of the process that opened it.
			return this.liveness.isSingleProcess();
		} catch (error) {
			this.logger.warn('Could not check if this instance can run a cloud browser', {
				error: ensureError(error).message,
			});
			return false;
		}
	}

	/**
	 * Whether a run of `agentId` gets the cloud browser tools. `rootAgentId` is
	 * the agent at the root of its delegation tree.
	 */
	async isAvailableForAgent({
		rootAgentId,
		agentId,
	}: { rootAgentId: string; agentId: string }): Promise<boolean> {
		// Only a system agent can turn the browser on, for itself or for a sub-agent.
		const systemAgent = this.systemAgents.get(rootAgentId);
		if (!systemAgent?.isCloudBrowserEnabled) return false;

		if (!this.isSupportedOnInstance()) return false;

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
