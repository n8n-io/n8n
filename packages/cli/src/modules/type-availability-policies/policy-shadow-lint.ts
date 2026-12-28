import { TOOL_NODE_BASE_TYPES } from 'n8n-workflow';

import {
	nodeTypePackageResolver,
	type PackageResolver,
	type PolicedType,
} from './policy-evaluator';
import type { PolicyRule, PolicySelector } from './policy-rule.types';

/**
 * One case of an unreachable rule: `ruleId` can never match, because `shadowedByRuleId`
 * appears earlier in the same rule list and matches every type that `ruleId` would match.
 */
export type ShadowWarning = {
	readonly kind: 'shadowed';
	readonly ruleId: string;
	readonly shadowedByRuleId: string;
};

/** The earliest rule (by position) that first used a given selector value. */
type FirstOccurrence = { readonly rule: PolicyRule; readonly index: number };

/**
 * The earlier of two candidate occurrences, or whichever one is defined. Used to pick, among
 * several selectors that could each shadow a rule, the one that actually appears first.
 */
function earlierOccurrence(
	a: FirstOccurrence | undefined,
	b: FirstOccurrence | undefined,
): FirstOccurrence | undefined {
	if (!a) return b;
	if (!b) return a;
	return a.index <= b.index ? a : b;
}

/**
 * `resolvePackage` returns `null` for a type whose package is unknown, but the map it looks
 * up in is keyed by `string` — so a `null` short-circuits to "no earlier occurrence" instead
 * of becoming a lookup key.
 */
function resolvePackageOrUndefined(
	firstByPackage: ReadonlyMap<string, FirstOccurrence>,
	resolvePackage: PackageResolver,
	typeName: string,
): FirstOccurrence | undefined {
	const packageName = resolvePackage(typeName);
	return packageName === null ? undefined : firstByPackage.get(packageName);
}

/**
 * The tool nodes in `TOOL_NODE_BASE_TYPES` that follow `name`. A `name` rule for `name` also
 * matches them, and they can be in another package. A generated tool variant is always in the
 * package of its base node, so it does not need this.
 */
function toolNodesFollowing(name: string): string[] {
	return [...TOOL_NODE_BASE_TYPES].filter(([, base]) => base === name).map(([tool]) => tool);
}

/**
 * Finds rules in an ordered rule list that can never match, because an earlier rule in the
 * same list already matches every type the later rule would match.
 *
 * A name selector is shadowed by an earlier, identical name selector, or by an earlier name
 * selector for the base node that it follows — `gmail` matches `gmailTool` and `code` matches
 * `toolCode` too, so a later `gmailTool` or `toolCode` rule is dead. A package selector matches
 * every type in that package, so it also shadows a later name selector scoped to that same
 * package, but only when earlier package selectors also match every tool node that follows the
 * named type. A name selector never shadows a package selector: one type can't cover a whole
 * package.
 *
 * An `extends` selector shadows a later `name` or `extends` selector whose type is the same one
 * or built on it. Nothing else shadows an `extends`: its family can span several packages.
 *
 * Runs in one O(n) pass: instead of comparing each rule against every rule before it, it
 * keeps, per selector kind, only the earliest rule seen so far for each selector value, and
 * looks that up once per rule.
 *
 * Pure and synchronous, like `evaluateType` — it never throws and never blocks the write.
 * Callers decide what to do with the warnings (e.g. return them alongside the saved policy).
 *
 * `resolvePackage` and `policedType` must resolve the same way `evaluateType` will for this
 * policy's `kind` (see `package-resolver.ts`), so a shadow this lint warns about is exactly
 * one evaluation would also produce. Both default to the `node-types` convention, with no
 * knowledge of which names are synthetic variants.
 */
export function lintRulesForShadowing(
	rules: readonly PolicyRule[],
	resolvePackage: PackageResolver = nodeTypePackageResolver,
	policedType: (name: string) => PolicedType = (name) => ({ name, baseName: name }),
): ShadowWarning[] {
	const warnings: ShadowWarning[] = [];

	const firstByKind: Record<PolicySelector['kind'], Map<string, FirstOccurrence>> = {
		name: new Map(),
		package: new Map(),
		extends: new Map(),
	};

	/**
	 * The earliest `package` rule for the package of the type, when earlier `package` rules also
	 * match every tool node that follows the type. Else a `name` rule for the type still decides
	 * a tool node, so it is not dead.
	 */
	const firstPackageOccurrence = (name: string) =>
		toolNodesFollowing(name).every(
			(tool) => resolvePackageOrUndefined(firstByKind.package, resolvePackage, tool) !== undefined,
		)
			? resolvePackageOrUndefined(firstByKind.package, resolvePackage, name)
			: undefined;

	/** The earliest `extends` rule naming the type itself or one it is built on. */
	const firstFamilyOccurrence = (type: PolicedType) =>
		[type.name, ...(type.ancestors ?? [])]
			.map((name) => firstByKind.extends.get(name))
			.reduce(earlierOccurrence, undefined);

	for (let index = 0; index < rules.length; index++) {
		const rule = rules[index];
		const { selector } = rule;

		let shadowedBy: FirstOccurrence | undefined;
		switch (selector.kind) {
			case 'package':
				shadowedBy = firstByKind.package.get(selector.value);
				break;
			case 'extends':
				shadowedBy = firstFamilyOccurrence(policedType(selector.value));
				break;
			case 'name': {
				const type = policedType(selector.value);
				shadowedBy = [
					firstByKind.name.get(selector.value),
					firstByKind.name.get(type.baseName),
					firstPackageOccurrence(selector.value),
					firstFamilyOccurrence(type),
				].reduce(earlierOccurrence, undefined);
				break;
			}
		}

		if (shadowedBy) {
			warnings.push({ kind: 'shadowed', ruleId: rule.id, shadowedByRuleId: shadowedBy.rule.id });
		}

		const firstOccurrenceByValue = firstByKind[selector.kind];
		if (!firstOccurrenceByValue.has(selector.value)) {
			firstOccurrenceByValue.set(selector.value, { rule, index });
		}
	}

	return warnings;
}
