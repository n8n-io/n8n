import type { NodeTypeAvailabilityScope, TypeAccessChange } from '@n8n/api-types';
import { UnexpectedError } from '@n8n/errors';

import { toolNodesFollowing } from './package-resolver';
import {
	evaluateComposedType,
	evaluateRules,
	evaluateType,
	firstMatchIndex,
	orderedAttachments,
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
	// The instance rule that decides the type, or `undefined` for the default action. Rule ids are
	// unique only in one document, so this returns the rule itself and not its id.
	const instanceRuleOf = (typeName: string) => {
		const type = resolvers.policedType(typeName);
		for (const { rules } of orderedAttachments(instance.attachments)) {
			const rule = rules[firstMatchIndex(rules, type, resolvers.resolvePackage)];
			if (rule) return rule;
		}
		return undefined;
	};
	// The instance delegates the tool node with another rule than its base node, so a project rule
	// for the base node must not satisfy that delegation.
	const instanceSetsApart = (tool: string) => {
		const rule = instanceRuleOf(tool);
		const action = rule?.action ?? instance.defaultAction;
		return action === 'delegate' && rule !== instanceRuleOf(resolvers.policedType(tool).baseName);
	};

	return placeFewestRules(
		'project',
		project.rules,
		changes,
		resolvers,
		verdictOf,
		({ type, access }) => (access === 'allow' || access === 'deny') && !deniedByInstance.has(type),
		instanceSetsApart,
	);
}

/**
 * Removes the `name` rules for each type and places a `name` rule only when `verdictOf` does not
 * then give the requested access. Changes that are not verdict changes get their rule as asked.
 * `inherit` requests the access that the type gets without its `name` rules.
 *
 * Each tool node in `TOOL_NODE_BASE_TYPES` of a type is one of three kinds (see README):
 * - set apart: a `name` rule of its own decides it here, or the instance delegates it apart
 *   from the type (`instanceSetsApart`). It keeps its access.
 * - following: the rule that decides the type, or a `name` rule for the type, decides it. It gets
 *   the new access of the type.
 * - other: it gets the access that the new rules give it.
 * A tool node with its own change in the same call gets that change.
 */
function placeFewestRules(
	scope: 'instance' | 'project',
	rules: readonly PolicyRule[],
	changes: readonly TypeAccessChange[],
	resolvers: PlacementResolvers,
	verdictOf: (rules: readonly PolicyRule[], typeName: string) => Verdict,
	isVerdictChange: (change: TypeAccessChange) => boolean,
	instanceSetsApart: (tool: string) => boolean,
): PolicyRule[] {
	const requestedAccess = new Map(changes.map(({ type, access }) => [type, access]));
	let working = [...rules];

	for (const change of basesFirst(changes, resolvers.policedType)) {
		const { type: typeName, access } = change;
		const before = working;
		const isSetApart = (tool: string) =>
			instanceSetsApart(tool) || ownRuleOf(before, tool, resolvers) !== undefined;

		if (access !== 'inherit' && !isVerdictChange(change)) {
			working = withNameRule(working, typeName, access, resolvers);
		} else {
			const withoutRules = withoutNameRules(working, typeName, resolvers.policedType);
			const target = access === 'inherit' ? verdictOf(withoutRules, typeName).action : access;
			const keepsFollowing = (tool: string) => {
				const own = requestedAccess.get(tool);
				return !isSetApart(tool) && (own === undefined || own === 'inherit' || own === target);
			};
			const reached = [
				typeName,
				...toolNodesDecidedWith(before, typeName, verdictOf).filter(keepsFollowing),
			].every((name) => verdictOf(withoutRules, name).action === target);
			working = reached ? withoutRules : withNameRule(working, typeName, target, resolvers);
		}

		// A set-apart tool node keeps the rule that decides it: its own rule, or a new rule with its
		// access.
		for (const tool of toolNodesFollowing(typeName)) {
			if (requestedAccess.has(tool) || !isSetApart(tool)) continue;
			const own = ownRuleOf(before, tool, resolvers);
			const { action } = verdictOf(before, tool);
			if (own && ownRuleOf(working, tool, resolvers) !== own) {
				working = withRuleFirst(working, own, tool, resolvers);
			} else if (!own && verdictOf(working, tool).action !== action) {
				const rule = {
					id: resolvers.newRuleId(),
					action,
					selector: { kind: 'name' as const, value: tool },
				};
				working = withRuleFirst(working, rule, tool, resolvers);
			}
		}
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

/** The `name` rule for the tool node that decides it in `rules`, if one does. */
const ownRuleOf = (rules: readonly PolicyRule[], tool: string, resolvers: PlacementResolvers) => {
	const deciding =
		rules[firstMatchIndex(rules, resolvers.policedType(tool), resolvers.resolvePackage)];
	return deciding && namesType(deciding, tool) ? deciding : undefined;
};

/**
 * The tool nodes in `TOOL_NODE_BASE_TYPES` that follow `typeName` now: the same rule or default
 * action decides both, or a `name` rule for `typeName` decides the tool node. They can be in
 * another package, so a package rule can decide them once the `name` rules for `typeName` are
 * gone. At project scope the composed verdict decides.
 */
function toolNodesDecidedWith(
	rules: readonly PolicyRule[],
	typeName: string,
	verdictOf: (rules: readonly PolicyRule[], typeName: string) => Verdict,
): string[] {
	const decider = verdictOf(rules, typeName);

	return toolNodesFollowing(typeName).filter((tool) => {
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

/** Puts `rule` just before the rule that decides the tool node, so that `rule` decides it. */
function withRuleFirst(
	rules: readonly PolicyRule[],
	rule: PolicyRule,
	tool: string,
	resolvers: PlacementResolvers,
): PolicyRule[] {
	const working = rules.filter((other) => other !== rule);
	const index = firstMatchIndex(working, resolvers.policedType(tool), resolvers.resolvePackage);
	working.splice(index === -1 ? working.length : index, 0, rule);
	return working;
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
