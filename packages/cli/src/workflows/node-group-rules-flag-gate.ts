import { GROUPS_WITH_MANY_BOUNDARIES_FLAG, GROUPS_WITH_TRIGGERS_FLAG } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import type { NodeGroupRuleOptions } from 'n8n-workflow';

import { CliFeatureFlagService } from '@/services/feature-flag.service';

/**
 * Per-user gate for the two relaxed node group rules.
 *
 * {@link CliFeatureFlagService} resolves across cloud, self-hosted, and air-gapped
 * deployments with deterministic env overrides and license ceilings.
 */
@Service()
export class NodeGroupRulesFlagGate {
	constructor(private readonly featureFlags: CliFeatureFlagService) {}

	/** One resolver read serves both rules, because it returns the whole flag map. */
	async getEnabledRules(user: User): Promise<Required<NodeGroupRuleOptions>> {
		const { featureFlags } = await this.featureFlags.resolveAll(user);

		return {
			allowTriggerInGroup: featureFlags?.[GROUPS_WITH_TRIGGERS_FLAG] === true,
			allowMultipleBoundaryNodes: featureFlags?.[GROUPS_WITH_MANY_BOUNDARIES_FLAG] === true,
		};
	}
}
