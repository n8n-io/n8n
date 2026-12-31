import { AGENTS_SHARED_PERSONAL_CREDENTIALS_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import { Service } from '@n8n/di';

/**
 * Resolves whether agents in team projects can use personal-route credentials.
 * The env var is a one-way true override of the instance PostHog flag.
 * Lives outside the agents module because core credentials code gates on it too.
 */
@Service()
export class SharedPersonalCredentialsFlagGate {
	constructor(
		private readonly agentsConfig: AgentsConfig,
		private readonly postHogClient: PostHogClient,
	) {}

	async isEnabled(): Promise<boolean> {
		if (this.agentsConfig.sharedPersonalCredentialsEnabled) return true;
		return await this.isFlagEnabled();
	}

	/** Reads the PostHog flag. Fails closed. */
	async isFlagEnabled(): Promise<boolean> {
		try {
			return (
				(await this.postHogClient.getFeatureFlagForInstance(
					AGENTS_SHARED_PERSONAL_CREDENTIALS_FLAG,
				)) === true
			);
		} catch {
			return false;
		}
	}
}
