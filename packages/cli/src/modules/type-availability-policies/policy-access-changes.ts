import type { TypeAccessChange } from '@n8n/api-types';
import { UnexpectedError } from '@n8n/errors';

import { toolNodesFollowing } from './package-resolver';
import {
	evaluateComposedType,
	evaluateRules,
	evaluateType,
	firstMatchIndex,
	type PackageResolver,
	type PolicedType,
	type ScopePolicy,
} from './policy-evaluator';
import type { PolicyAction, PolicyRule } from './policy-rule.types';

type PlacementResolvers = {
	readonly resolvePackage: PackageResolver;
	readonly policedType: (name: string) => PolicedType;
	readonly newRuleId: () => string;
};

const namesType = (rule: PolicyRule, typeName: string) =>
	rule.selector.kind === 'name' && rule.selector.value === typeName;

type PolicyDocument = {
	readonly rules: readonly PolicyRule[];
	readonly defaultAction: PolicyAction;
};

/** Places the fewest instance rules that give each type the requested access (see README). */
export function applyAccessChanges(
	instance: PolicyDocument,
	changes: readonly TypeAccessChange[],
	resolvers: PlacementResolvers,
): PolicyRule[] {
	const verdictOf = (rules: readonly PolicyRule[], typeName: string) =>
		evaluateRules(
			rules,
			instance.defaultAction,
			resolvers.policedType(typeName),
			resolvers.resolvePackage,
		).action;

	return placeFewestRules(
		'instance',
		instance.rules,
		changes,
		resolvers,
		verdictOf,
		({ access }) => access !== 'inherit',
	);
}

/** Places the fewest project rules that give each type the requested verdict (see README). */
export function applyProjectAccessChanges(
	project: PolicyDocument,
	instance: ScopePolicy,
	changes: readonly TypeAccessChange[],
	resolvers: PlacementResolvers,
): PolicyRule[] {
	const verdictOf = (rules: readonly PolicyRule[], typeName: string) =>
		evaluateComposedType(
			instance,
			asScope(rules, project.defaultAction),
			resolvers.policedType(typeName),
			resolvers.resolvePackage,
		).action;
	// No project rule changes the verdict of these types, so they get the requested rule as asked.
	const deniedByInstance = new Set(
		changes
			.map(({ type }) => type)
			.filter(
				(typeName) =>
					evaluateType(
						instance.attachments,
						instance.defaultAction,
						resolvers.policedType(typeName),
						resolvers.resolvePackage,
					).action === 'deny',
			),
	);

	return placeFewestRules(
		'project',
		project.rules,
		changes,
		resolvers,
		verdictOf,
		({ type, access }) => (access === 'allow' || access === 'deny') && !deniedByInstance.has(type),
	);
}

/**
 * Removes the `name` rules for each type and places a `name` rule only when `verdictOf` does not
 * then give the requested access. Changes that are not verdict changes get their rule as asked.
 */
function placeFewestRules(
	scope: 'instance' | 'project',
	rules: readonly PolicyRule[],
	changes: readonly TypeAccessChange[],
	resolvers: PlacementResolvers,
	verdictOf: (rules: readonly PolicyRule[], typeName: string) => PolicyAction,
	isVerdictChange: (change: TypeAccessChange) => boolean,
): PolicyRule[] {
	let working = [...rules];

	for (const change of basesFirst(changes, resolvers.policedType)) {
		const { type: typeName, access } = change;
		if (access !== 'inherit' && !isVerdictChange(change)) {
			working = withNameRule(working, typeName, access, resolvers);
			continue;
		}

		const withoutRules = withoutNameRules(working, typeName, resolvers.policedType);
		const reached =
			access === 'inherit' ||
			withFollowingToolNodes(working, typeName, resolvers).every(
				(name) => verdictOf(withoutRules, name) === access,
			);
		working = reached ? withoutRules : withNameRule(working, typeName, access, resolvers);
	}

	for (const change of changes.filter(isVerdictChange)) {
		if (verdictOf(working, change.type) !== change.access) {
			throw new UnexpectedError(
				`The ${scope} rules do not give "${change.type}" "${change.access}"`,
			);
		}
	}

	return working;
}

/**
 * `typeName` and the tool nodes in `TOOL_NODE_BASE_TYPES` that the rule of `typeName` decides now.
 * Such a tool node can be in another package, so without the `name` rules for `typeName` a
 * package rule can decide it. Removing the rules is correct only when they all get the access.
 */
function withFollowingToolNodes(
	rules: readonly PolicyRule[],
	typeName: string,
	resolvers: PlacementResolvers,
): string[] {
	const decidingIndex = (name: string) =>
		firstMatchIndex(rules, resolvers.policedType(name), resolvers.resolvePackage);
	const typeIndex = decidingIndex(typeName);

	return [
		typeName,
		...toolNodesFollowing(typeName).filter((tool) => decidingIndex(tool) === typeIndex),
	];
}

/** A tool variant can follow the rule of its base, so its change is decided after the base. */
function basesFirst(
	changes: readonly TypeAccessChange[],
	policedType: (name: string) => PolicedType,
): TypeAccessChange[] {
	const isVariant = ({ type }: TypeAccessChange) => policedType(type).baseName !== type;

	return [...changes.filter((change) => !isVariant(change)), ...changes.filter(isVariant)];
}

const asScope = (rules: readonly PolicyRule[], defaultAction: PolicyAction): ScopePolicy => ({
	attachments: [{ policyId: '', rules, priority: 0, isFloor: false }],
	defaultAction,
});

/**
 * Places a `name` rule that decides the type at the position of the rule that decides it now,
 * and removes the other `name` rules for the type. The position is found before any rule is
 * removed, so a dead tool-variant rule stays dead. Keeps the deciding rule when it already names
 * the type with the requested action, so a repeated change leaves the rules as they are.
 */
function withNameRule(
	rules: readonly PolicyRule[],
	typeName: string,
	access: PolicyAction,
	resolvers: PlacementResolvers,
): PolicyRule[] {
	const decidingIndex = firstMatchIndex(
		rules,
		resolvers.policedType(typeName),
		resolvers.resolvePackage,
	);
	const deciding = rules[decidingIndex];
	const placed =
		deciding && namesType(deciding, typeName) && deciding.action === access
			? deciding
			: {
					id: resolvers.newRuleId(),
					action: access,
					selector: { kind: 'name' as const, value: typeName },
				};

	const insertAt = decidingIndex === -1 ? rules.length : decidingIndex;
	const working = [...rules];
	working.splice(insertAt, 0, placed);

	return working.filter((rule, index) => index === insertAt || !namesType(rule, typeName));
}

/** Also drops the dead tool-variant rules behind the first rule for the type (see README). */
function withoutNameRules(
	rules: readonly PolicyRule[],
	typeName: string,
	policedType: (name: string) => PolicedType,
): PolicyRule[] {
	const firstIndex = rules.findIndex((rule) => namesType(rule, typeName));

	return rules.filter((rule, index) => {
		if (namesType(rule, typeName)) return false;
		if (firstIndex === -1 || index < firstIndex || rule.selector.kind !== 'name') return true;

		return policedType(rule.selector.value).baseName !== typeName;
	});
}
