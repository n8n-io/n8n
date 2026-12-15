import { AGENTS_GOAL_BASED_RUNS_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import { Service } from '@n8n/di';

export interface AgentGoalBasedFlags {
	planToolsEnabled: boolean;
	backgroundTasksEnabled: boolean;
}

export interface AgentGoalBasedTelemetryState {
	goalBasedEnabled: boolean;
	postHogFlagEnabled: boolean;
}

/**
 * Resolves whether goal-based agent features (plan tools and background tasks) are
 * enabled on this instance. Dedicated env vars act as one-way true overrides on top
 * of the instance-level PostHog rollout flag.
 */
@Service()
export class AgentGoalBasedFlagGate {
	constructor(
		private readonly agentsConfig: AgentsConfig,
		private readonly postHogClient: PostHogClient,
	) {}

	async isGoalBasedFlagEnabled(): Promise<boolean> {
		try {
			return (
				(await this.postHogClient.getFeatureFlagForInstance(AGENTS_GOAL_BASED_RUNS_FLAG)) === true
			);
		} catch {
			return false;
		}
	}

	async isPlanToolsEnabled(): Promise<boolean> {
		return this.agentsConfig.planToolsEnabled || (await this.isGoalBasedFlagEnabled());
	}

	async isBackgroundTasksEnabled(): Promise<boolean> {
		return this.agentsConfig.backgroundTasksEnabled || (await this.isGoalBasedFlagEnabled());
	}

	async resolveFlags(): Promise<AgentGoalBasedFlags> {
		if (this.agentsConfig.planToolsEnabled && this.agentsConfig.backgroundTasksEnabled) {
			return { planToolsEnabled: true, backgroundTasksEnabled: true };
		}

		const flagEnabled = await this.isGoalBasedFlagEnabled();

		return {
			planToolsEnabled: this.agentsConfig.planToolsEnabled || flagEnabled,
			backgroundTasksEnabled: this.agentsConfig.backgroundTasksEnabled || flagEnabled,
		};
	}

	async resolveTelemetryState(): Promise<AgentGoalBasedTelemetryState> {
		const postHogFlagEnabled = await this.isGoalBasedFlagEnabled();

		return {
			goalBasedEnabled: this.agentsConfig.planToolsEnabled || postHogFlagEnabled,
			postHogFlagEnabled,
		};
	}
}
