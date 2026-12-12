import { Service } from '@n8n/di';

import type {
	NodeSoftExcludeSource,
	SoftExcludeEntry,
} from '@/node-soft-exclude/node-soft-exclude.types';

import { SecurityRuleStateRepository } from './database/repositories/security-rule-state.repository';
import { SecurityRuleRegistry } from './security-rule-registry.service';

/**
 * Turns the stored decisions of the node rules into soft exclude entries. A `resolved` node is
 * excluded, a `kept` node is blocked. Registered on every instance type, so workers apply the
 * same node set as mains.
 */
@Service()
export class SecurityCenterSoftExcludeSource implements NodeSoftExcludeSource {
	readonly id = 'security-center';

	constructor(
		private readonly registry: SecurityRuleRegistry,
		private readonly repository: SecurityRuleStateRepository,
	) {}

	async load(): Promise<SoftExcludeEntry[]> {
		const decisions = new Map(
			(await this.repository.findAll()).map(({ ruleId, decision }) => [ruleId, decision]),
		);

		return this.registry.getNodeRules().flatMap((rule): SoftExcludeEntry[] => {
			const { id, description } = rule.getMetadata();
			const decision = decisions.get(id);
			// A rule that has not run yet leaves its node available.
			if (!decision) return [];

			return [
				{
					nodeType: rule.nodeType,
					version: rule.version,
					mode: decision === 'kept' ? 'blocked' : 'excluded',
					reason: { message: description },
				},
			];
		});
	}
}
