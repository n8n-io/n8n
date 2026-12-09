import { Service } from '@n8n/di';

import { SecurityRuleStateRepository } from './database/repositories/security-rule-state.repository';
import { SecurityRuleRegistry } from './security-rule-registry.service';
import { SecurityRuleScanner } from './security-rule-scanner';

/**
 * Keeps the affected workflows of the rules that already ran current between startups. It never
 * changes a decision: a rule decides once, and only its list of affected workflows moves.
 */
@Service()
export class SecurityRuleRecheckService {
	constructor(
		private readonly registry: SecurityRuleRegistry,
		private readonly repository: SecurityRuleStateRepository,
		private readonly scanner: SecurityRuleScanner,
	) {}

	async recheckWorkflow(workflowId: string): Promise<void> {
		const ran = new Set((await this.repository.findAll()).map(({ ruleId }) => ruleId));
		const rules = this.registry.getStartupRules().filter((rule) => ran.has(rule.getMetadata().id));
		if (rules.length === 0) return;

		// A deleted workflow takes its rows with it through the foreign key.
		const affected = await this.scanner.scanWorkflow(rules, workflowId);
		if (!affected) return;

		for (const [ruleId, isAffected] of affected) {
			await this.repository.setWorkflowAffected(ruleId, workflowId, isAffected);
		}
	}
}
