import { Logger } from '@n8n/backend-common';
import { Container, Service, type Constructable } from '@n8n/di';

import { NodeHardeningRule } from './rules/node-hardening-rule';
import type { IHardeningStartupRule } from './hardening-rule.types';

@Service()
export class HardeningRuleRegistry {
	private readonly startupRules = new Map<string, IHardeningStartupRule>();

	constructor(private readonly logger: Logger) {}

	/** Resolves the rule classes of `rules/index.ts`. */
	registerRules(ruleClasses: Array<Constructable<IHardeningStartupRule>>) {
		for (const ruleClass of ruleClasses) {
			const rule = Container.get(ruleClass);
			const { id } = rule.getMetadata();
			if (this.startupRules.has(id)) {
				this.logger.warn('Skipping a hardening rule with a duplicate id', { ruleId: id });
				continue;
			}
			this.startupRules.set(id, rule);
		}
	}

	getStartupRules(): IHardeningStartupRule[] {
		return [...this.startupRules.values()];
	}

	getNodeRules(): NodeHardeningRule[] {
		return this.getStartupRules().filter(
			(rule): rule is NodeHardeningRule => rule instanceof NodeHardeningRule,
		);
	}
}
