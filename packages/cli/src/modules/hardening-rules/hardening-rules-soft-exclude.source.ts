import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import type {
	NodeSoftExcludeSource,
	SoftExcludeEntry,
} from '@/node-soft-exclude/node-soft-exclude.types';

import { HardeningRuleStateRepository } from './database/repositories/hardening-rule-state.repository';
import { HardeningRuleRegistry } from './hardening-rule-registry.service';

/**
 * Turns the stored scan results of the node rules into soft exclude entries. A `resolved` node is
 * excluded, a `kept` node is blocked. Registered on every instance type, so workers apply the
 * same node set as mains.
 */
@Service()
export class HardeningRulesSoftExcludeSource implements NodeSoftExcludeSource {
	readonly id = 'hardening-rules';

	constructor(
		private readonly logger: Logger,
		private readonly registry: HardeningRuleRegistry,
		private readonly repository: HardeningRuleStateRepository,
	) {}

	async load(): Promise<SoftExcludeEntry[]> {
		const results = new Map(
			(await this.repository.findAll()).map(({ ruleId, scanResult }) => [ruleId, scanResult]),
		);

		return this.registry.getNodeRules().flatMap((rule): SoftExcludeEntry[] => {
			const { id, description } = rule.getMetadata();
			const stored = results.get(id);
			// A rule that has not run yet leaves its node available.
			if (stored === undefined) return [];

			const parsed = rule.scanResultSchema.safeParse(stored);
			if (!parsed.success) {
				this.logger.warn('Ignoring a stored hardening rule result with an unknown shape', {
					ruleId: id,
				});
				return [];
			}

			return [
				{
					nodeType: rule.nodeType,
					version: rule.version,
					mode: parsed.data.decision === 'kept' ? 'blocked' : 'excluded',
					reason: { message: description },
				},
			];
		});
	}
}
