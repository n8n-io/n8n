import type { NodeTypeAvailabilityScope, TypeAccessChange } from '@n8n/api-types';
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
import type { PolicyAction, PolicyRule, PolicyVerdict } from './policy-rule.types';

type PlacementResolvers = {
	readonly resolvePackage: PackageResolver;
	readonly policedType: (name: string) => PolicedType;
	readonly newRuleId: () => string;
};

const namesType = (rule: PolicyRule, typeName: string) =>
	rule.selector.kind === 'name' && rule.selector.value === typeName;

/** At project scope `scope` names the scope whose rule or default action decides. */
type Verdict = PolicyVerdict & { readonly scope?: NodeTypeAvailabilityScope };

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
		);

	return placeFewestRules(
		'instance',
		instance.rules,
		changes,
		resolvers,
		verdictOf,
		({ access }) => access !== 'inherit',
		() => false,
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
		);
	const instanceVerdictOf = (typeName: string) =>
		evaluateType(
			instance.attachments,
			instance.defaultAction,
			resolvers.policedType(typeName),
			resolvers.resolvePackage,
		);
	// No project rule changes the verdict of these types, so they get the requested rule as asked.
	const deniedByInstance = new Set(
		changes
			.map(({ type }) => type)
			.filter((typeName) => instanceVerdictOf(typeName).action === 'deny'),
	);
	// An instance `name` rule of its own sets a tool node apart from its base node.
	const setApartByInstance = (tool: string) => {
		const { matchedRuleId } = instanceVerdictOf(tool);
		return instance.attachments.some(({ rules }) =>
			rules.some((rule) => rule.id === matchedRuleId && namesType(rule, tool)),
		);
	};

	return placeFewestRules(
		'project',
		project.rules,
		changes,
		resolvers,
		verdictOf,
		({ type, access }) => (access === 'allow' || access === 'deny') && !deniedByInstance.has(type),
		setApartByInstance,
	);
}

/**
 * Removes the `name` rules for each type and places a `name` rule only when `verdictOf` does not
 * then give the requested access. Changes that are not verdict changes get their rule as asked.
 * `inherit` requests the access that the type gets without its `name` rules. A tool node that
 * `setApart` names keeps its access when a rule for its base node changes.
 */
function placeFewestRules(
	scope: 'instance' | 'project',
	rules: readonly PolicyRule[],
	changes: readonly TypeAccessChange[],
	resolvers: PlacementResolvers,
	verdictOf: (rules: readonly PolicyRule[], typeName: string) => Verdict,
	isVerdictChange: (change: TypeAccessChange) => boolean,
	setApart: (tool: string) => boolean,
): PolicyRule[] {
	const requestedAccess = new Map(changes.map(({ type, access }) => [type, access]));
	let working = [...rules];

	/** Gives each tool node that `setApart` names and that `next` moves a `name` rule with its access. */
	const keepingSetApartToolNodes = (next: PolicyRule[], typeName: string) => {
		const kept = [...next];
		for (const tool of toolNodesFollowing(typeName)) {
			if (!setApart(tool) || requestedAccess.has(tool)) continue;
			const { action } = verdictOf(working, tool);
			if (verdictOf(kept, tool).action === action) continue;
			const index = decidingIndexOf(kept, tool, resolvers);
			kept.splice(index === -1 ? kept.length : index, 0, {
				id: resolvers.newRuleId(),
				action,
				selector: { kind: 'name', value: tool },
			});
		}
		return kept;
	};

	for (const change of basesFirst(changes, resolvers.policedType)) {
		const { type: typeName, access } = change;
		if (access !== 'inherit' && !isVerdictChange(change)) {
			working = keepingSetApartToolNodes(
				withNameRule(working, typeName, access, resolvers),
				typeName,
			);
			continue;
		}

		const withoutRules = withoutNameRules(working, typeName, resolvers.policedType);
		// `inherit` gives the type the access of the remaining rules, and keeps its tool nodes with it.
		const target = access === 'inherit' ? verdictOf(withoutRules, typeName).action : access;
		// A tool node with its own change to another access in this request does not follow its base.
		const keepsFollowing = (tool: string) => {
			const own = requestedAccess.get(tool);
			return own === undefined || own === 'inherit' || own === target;
		};
		const reached = [
			typeName,
			...toolNodesDecidedWith(working, typeName, verdictOf, setApart).filter(keepsFollowing),
		].every((name) => verdictOf(withoutRules, name).action === target);
		working = keepingSetApartToolNodes(
			reached ? withoutRules : withNameRule(working, typeName, target, resolvers),
			typeName,
		);
	}

	for (const change of changes.filter(isVerdictChange)) {
		if (verdictOf(working, change.type).action !== change.access) {
			throw new UnexpectedError(
				`The ${scope} rules do not give "${change.type}" "${change.access}"`,
			);
		}
	}

	return working;
}

const decidingIndexOf = (
	rules: readonly PolicyRule[],
	typeName: string,
	resolvers: PlacementResolvers,
) => firstMatchIndex(rules, resolvers.policedType(typeName), resolvers.resolvePackage);

/**
 * The tool nodes in `TOOL_NODE_BASE_TYPES` that follow `typeName` now: the same rule or default
 * action decides both, or a `name` rule for `typeName` decides the tool node. They can be in
 * another package, so a package rule can decide them once the `name` rules for `typeName` are
 * gone. At project scope the composed verdict decides. A tool node that `setApart` names does
 * not follow.
 */
function toolNodesDecidedWith(
	rules: readonly PolicyRule[],
	typeName: string,
	verdictOf: (rules: readonly PolicyRule[], typeName: string) => Verdict,
	setApart: (tool: string) => boolean,
): string[] {
	const decider = verdictOf(rules, typeName);

	return toolNodesFollowing(typeName).filter((tool) => {
		if (setApart(tool)) return false;
		const verdict = verdictOf(rules, tool);
		const decidedByTypeRule =
			verdict.scope !== 'instance' &&
			rules.some((rule) => rule.id === verdict.matchedRuleId && namesType(rule, typeName));
		return (
			decidedByTypeRule ||
			(verdict.matchedRuleId === decider.matchedRuleId && verdict.scope === decider.scope)
		);
	});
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
 *
 * The new rule also matches the tool nodes in `TOOL_NODE_BASE_TYPES` that follow the type. A
 * tool node that its own `name` rule decides after that position keeps it: the rule moves just
 * before the new rule. No rule between the two positions matches that tool node, and the moved
 * rule matches nothing else, so no other verdict changes.
 */
function withNameRule(
	rules: readonly PolicyRule[],
	typeName: string,
	access: PolicyAction,
	resolvers: PlacementResolvers,
): PolicyRule[] {
	const decidingIndex = decidingIndexOf(rules, typeName, resolvers);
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
	const ownToolRules = toolNodesFollowing(typeName).flatMap((tool) => {
		const toolIndex = decidingIndexOf(rules, tool, resolvers);
		return toolIndex > insertAt && namesType(rules[toolIndex], tool) ? [rules[toolIndex]] : [];
	});
	const working = rules.filter((rule) => !ownToolRules.includes(rule));
	working.splice(insertAt, 0, ...ownToolRules, placed);
	const placedAt = insertAt + ownToolRules.length;

	return working.filter((rule, index) => index === placedAt || !namesType(rule, typeName));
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
