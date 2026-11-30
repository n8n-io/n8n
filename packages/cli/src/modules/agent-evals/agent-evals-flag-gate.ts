import { AGENT_EVALS_FLAG } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';

import { CliFeatureFlagService } from '@/services/feature-flag.service';

/**
 * Per-user rollout gate for every agent-eval surface, shared by the controller
 * and the services behind it so the two can't disagree on what "enabled" means.
 *
 * Delegates to {@link CliFeatureFlagService} for topology-agnostic evaluation
 * (PostHog, static snapshot, and `N8N_AGENT_EVALS_ENABLED` overrides).
 */
@Service()
export class AgentEvalsFlagGate {
	constructor(private readonly featureFlags: CliFeatureFlagService) {}

	async isEnabled(user: User): Promise<boolean> {
		return await this.featureFlags.isEnabled(AGENT_EVALS_FLAG, user);
	}

	// 404 rather than 403: a flag-off surface should look unknown, not forbidden.
	async assertEnabled(user: User): Promise<void> {
		if (!(await this.isEnabled(user))) throw new NotFoundError('Not found');
	}
}
