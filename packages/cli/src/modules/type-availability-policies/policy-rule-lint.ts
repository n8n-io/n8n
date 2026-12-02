import { firstMatchIndex, type PackageResolver, type PolicedType } from './policy-evaluator';
import type { PolicyRule, PolicySelector } from './policy-rule.types';
import { lintRulesForShadowing, type ShadowWarning } from './policy-shadow-lint';

/**
 * `ruleId` names a package or type this instance has not loaded. The rule still applies by
 * name, for example to an imported workflow. `NODES_EXCLUDE` and `NODES_INCLUDE` count too.
 */
export type NotLoadedWarning = {
	readonly kind: 'notLoaded';
	readonly ruleId: string;
};

/**
 * `ruleId` is a project `allow` rule that the instance policy denies for every type the rule
 * is the first match for, so the rule changes nothing. It carries no instance rule id: a
 * project admin cannot read the instance policy.
 */
export type BlockedByInstanceWarning = {
	readonly kind: 'blockedByInstance';
	readonly ruleId: string;
};

export type PolicyRuleWarning = ShadowWarning | NotLoadedWarning | BlockedByInstanceWarning;

/**
 * Warns instead of rejecting: a package can be uninstalled after its rule is saved, and the
 * rule must not block later, unrelated writes to the same policy.
 */
export function lintRulesForMissingTypes(
	rules: readonly PolicyRule[],
	isLoaded: (selector: PolicySelector) => boolean,
): NotLoadedWarning[] {
	return rules
		.filter((rule) => !isLoaded(rule.selector))
		.map((rule) => ({ kind: 'notLoaded', ruleId: rule.id }));
}

/**
 * Finds project `allow` rules that the instance denies for every type they are the first match
 * for. A rule that the instance cuts only in part gets no warning, and neither does a rule that
 * an earlier rule shadows.
 *
 * `isDeniedByInstance` answers for the flattened instance rule list, in the evaluator's order.
 * It returns a boolean so that no instance rule id can reach a warning.
 *
 * The candidate types are the known type names plus every `name` value in `rules`: a synthetic
 * tool variant is not a known type, but a rule can name it.
 */
export function lintRulesForInstanceBlock(
	rules: readonly PolicyRule[],
	isDeniedByInstance: (type: PolicedType) => boolean,
	context: {
		resolvePackage: PackageResolver;
		policedType: (name: string) => PolicedType;
		typeNames: readonly string[];
	},
): BlockedByInstanceWarning[] {
	if (!rules.some((rule) => rule.action === 'allow')) return [];

	const candidates = new Set(context.typeNames);
	for (const { selector } of rules) {
		if (selector.kind === 'name') candidates.add(selector.value);
	}

	// Count by position, not by id: rules from different attached documents can share an id.
	const total = new Map<number, number>();
	const blocked = new Map<number, number>();

	for (const name of candidates) {
		const type = context.policedType(name);
		const index = firstMatchIndex(rules, type, context.resolvePackage);
		if (rules[index]?.action !== 'allow') continue;

		total.set(index, (total.get(index) ?? 0) + 1);
		if (isDeniedByInstance(type)) blocked.set(index, (blocked.get(index) ?? 0) + 1);
	}

	return rules.flatMap((rule, index) =>
		total.has(index) && blocked.get(index) === total.get(index)
			? [{ kind: 'blockedByInstance' as const, ruleId: rule.id }]
			: [],
	);
}

/**
 * Every warning for a rule list, in rule order. A rule with several kinds lists `shadowed`,
 * then `notLoaded`, then `blockedByInstance`, since the sort is stable. Pass `instance` only
 * for a project scope: it turns on the `blockedByInstance` check.
 */
export function lintPolicyRules(
	rules: readonly PolicyRule[],
	resolvers: {
		resolvePackage: PackageResolver;
		policedType: (name: string) => PolicedType;
		isLoaded: (selector: PolicySelector) => boolean;
		instance?: { isDenied: (type: PolicedType) => boolean; typeNames: readonly string[] };
	},
): PolicyRuleWarning[] {
	const position = new Map(rules.map((rule, index) => [rule.id, index]));
	const warnings: PolicyRuleWarning[] = [
		...lintRulesForShadowing(rules, resolvers.resolvePackage, resolvers.policedType),
		...lintRulesForMissingTypes(rules, resolvers.isLoaded),
		...(resolvers.instance
			? lintRulesForInstanceBlock(rules, resolvers.instance.isDenied, {
					resolvePackage: resolvers.resolvePackage,
					policedType: resolvers.policedType,
					typeNames: resolvers.instance.typeNames,
				})
			: []),
	];

	return warnings.sort((a, b) => (position.get(a.ruleId) ?? 0) - (position.get(b.ruleId) ?? 0));
}
