import type { TypeAccessChange } from '@n8n/api-types';
import { UnexpectedError } from '@n8n/errors';

import {
	evaluateComposedType,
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

/**
 * Gives each changed type the requested access and keeps the verdict of every other type. The
 * position is found before any rule is removed, so a dead tool-variant rule stays dead. The
 * module README ("Setting the access of a type") explains the placement.
 */
export function applyAccessChanges(
	rules: readonly PolicyRule[],
	changes: readonly TypeAccessChange[],
	resolvers: PlacementResolvers,
): PolicyRule[] {
	let working = [...rules];
	const placedRuleIds = new Map<string, string>();

	for (const { type: typeName, access } of changes) {
		if (access === 'inherit') {
			working = withoutNameRules(working, typeName, resolvers.policedType);
			continue;
		}

		const placed = withNameRule(working, typeName, access, resolvers);
		working = placed.rules;
		placedRuleIds.set(typeName, placed.ruleId);
	}

	assertChangesApplied(working, changes, placedRuleIds, resolvers);

	return working;
}

/** Places the fewest project rules that give each type the requested verdict (see README). */
export function applyProjectAccessChanges(
	project: { readonly rules: readonly PolicyRule[]; readonly defaultAction: PolicyAction },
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
	const isVerdictChange = ({ type, access }: TypeAccessChange) =>
		(access === 'allow' || access === 'deny') && !deniedByInstance.has(type);

	let working = [...project.rules];

	for (const change of basesFirst(changes, resolvers.policedType)) {
		const { type: typeName, access } = change;
		if (access !== 'inherit' && !isVerdictChange(change)) {
			working = withNameRule(working, typeName, access, resolvers).rules;
			continue;
		}

		const withoutRules = withoutNameRules(working, typeName, resolvers.policedType);
		const reached = access === 'inherit' || verdictOf(withoutRules, typeName).action === access;
		working = reached ? withoutRules : withNameRule(working, typeName, access, resolvers).rules;
	}

	for (const change of changes.filter(isVerdictChange)) {
		if (verdictOf(working, change.type).action !== change.access) {
			throw new UnexpectedError(
				`The project rules do not give "${change.type}" "${change.access}"`,
			);
		}
	}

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
 * and removes the other `name` rules for the type. Keeps the deciding rule when it already names
 * the type with the requested action, so a repeated change leaves the rules as they are.
 */
function withNameRule(
	rules: readonly PolicyRule[],
	typeName: string,
	access: PolicyAction,
	resolvers: PlacementResolvers,
): { rules: PolicyRule[]; ruleId: string } {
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

	return {
		rules: working.filter((rule, index) => index === insertAt || !namesType(rule, typeName)),
		ruleId: placed.id,
	};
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

/** The placement must make each placed rule decide its type. A miss is a bug in this file. */
function assertChangesApplied(
	rules: readonly PolicyRule[],
	changes: readonly TypeAccessChange[],
	placedRuleIds: ReadonlyMap<string, string>,
	resolvers: PlacementResolvers,
): void {
	for (const { type: typeName, access } of changes) {
		if (access === 'inherit') {
			if (rules.some((rule) => namesType(rule, typeName))) {
				throw new UnexpectedError(`A rule still names "${typeName}" after "inherit"`);
			}
			continue;
		}

		const deciding =
			rules[firstMatchIndex(rules, resolvers.policedType(typeName), resolvers.resolvePackage)];
		if (deciding?.id !== placedRuleIds.get(typeName)) {
			throw new UnexpectedError(`The rule placed for "${typeName}" does not decide it`);
		}
	}
}
