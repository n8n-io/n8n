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

/** One count for each warning kind, so a new kind needs one change here, not at each emit. */
export function countWarningsByKind(warnings: readonly PolicyRuleWarning[]) {
	const count = (kind: PolicyRuleWarning['kind']) =>
		warnings.filter((warning) => warning.kind === kind).length;

	return {
		shadowWarningCount: count('shadowed'),
		notLoadedWarningCount: count('notLoaded'),
		blockedByInstanceWarningCount: count('blockedByInstance'),
	};
}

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
 *
 * `instanceTypeNames` are the `name` values of the instance rules. The instance can treat a
 * tool variant apart from its base node only by its name, so these names complete the check.
 * A type that only the instance names can clear a warning, but it cannot create one: one such
 * type does not show that the instance denies the rest of its package.
 */
export function lintRulesForInstanceBlock(
	rules: readonly PolicyRule[],
	isDeniedByInstance: (type: PolicedType) => boolean,
	context: {
		resolvePackage: PackageResolver;
		policedType: (name: string) => PolicedType;
		typeNames: readonly string[];
		instanceTypeNames?: readonly string[];
	},
): BlockedByInstanceWarning[] {
	if (!rules.some((rule) => rule.action === 'allow')) return [];

	const candidates = new Set(context.typeNames);
	for (const { selector } of rules) {
		if (selector.kind === 'name') candidates.add(selector.value);
	}
	const instanceOnly = new Set(
		(context.instanceTypeNames ?? []).filter((name) => !candidates.has(name)),
	);

	// Count by position, not by id: rules from different attached documents can share an id.
	const total = new Map<number, number>();
	const blocked = new Map<number, number>();

	for (const name of [...candidates, ...instanceOnly]) {
		const type = context.policedType(name);
		const index = firstMatchIndex(rules, type, context.resolvePackage);
		if (rules[index]?.action !== 'allow') continue;

		const denied = isDeniedByInstance(type);
		if (denied && instanceOnly.has(name)) continue;

		total.set(index, (total.get(index) ?? 0) + 1);
		if (denied) blocked.set(index, (blocked.get(index) ?? 0) + 1);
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
		instance?: {
			isDenied: (type: PolicedType) => boolean;
			typeNames: readonly string[];
			instanceTypeNames?: readonly string[];
		};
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
					instanceTypeNames: resolvers.instance.instanceTypeNames,
				})
			: []),
	];

	return warnings.sort((a, b) => (position.get(a.ruleId) ?? 0) - (position.get(b.ruleId) ?? 0));
}
