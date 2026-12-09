import { Logger } from '@n8n/backend-common';
import { Container, Service, type Constructable } from '@n8n/di';

import { NodeSecurityRule } from './rules/node-security-rule';
import type { ISecurityStartupRule } from './security-rule.types';

@Service()
export class SecurityRuleRegistry {
	private readonly startupRules = new Map<string, ISecurityStartupRule>();

	constructor(private readonly logger: Logger) {}

	/** Resolves the rule classes of `rules/index.ts`, and of the mock rules outside production. */
	registerRules(ruleClasses: Array<Constructable<ISecurityStartupRule>>) {
		for (const ruleClass of ruleClasses) {
			const rule = Container.get(ruleClass);
			const { id } = rule.getMetadata();
			if (this.startupRules.has(id)) {
				this.logger.warn('Skipping a security rule with a duplicate id', { ruleId: id });
				continue;
			}
			this.startupRules.set(id, rule);
		}
	}

	getStartupRules(): ISecurityStartupRule[] {
		return [...this.startupRules.values()];
	}

	getRule(ruleId: string): ISecurityStartupRule | undefined {
		return this.startupRules.get(ruleId);
	}

	getNodeRules(): NodeSecurityRule[] {
		return this.getStartupRules().filter(
			(rule): rule is NodeSecurityRule => rule instanceof NodeSecurityRule,
		);
	}
}
