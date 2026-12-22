import { AGENTS_APPROVALS_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import { Service } from '@n8n/di';

/**
 * Resolves whether agent approvals (human review) are enabled on this instance.
 * The env module token is a one-way true override of the instance PostHog flag.
 */
@Service()
export class AgentApprovalsFlagGate {
	constructor(
		private readonly agentsConfig: AgentsConfig,
		private readonly postHogClient: PostHogClient,
	) {}

	async isEnabled(): Promise<boolean> {
		if (this.agentsConfig.humanReviewEnabled) return true;
		return await this.isFlagEnabled();
	}

	/** Reads the PostHog flag. The caller checks N8N_AGENTS_MODULES first. */
	async isFlagEnabled(): Promise<boolean> {
		try {
			return (await this.postHogClient.getFeatureFlagForInstance(AGENTS_APPROVALS_FLAG)) === true;
		} catch {
			return false;
		}
	}
}
