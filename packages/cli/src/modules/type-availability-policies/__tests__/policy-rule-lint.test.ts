import { evaluateRules } from '../policy-evaluator';
import {
	countWarningsByKind,
	lintPolicyRules,
	lintRulesForInstanceBlock,
	lintRulesForMissingTypes,
} from '../policy-rule-lint';
import type { PolicyRule, PolicySelector } from '../policy-rule.types';

type RuleOverrides = Partial<PolicyRule> & Pick<PolicyRule, 'id' | 'selector'>;

const rule = (overrides: RuleOverrides): PolicyRule => ({
	action: 'allow',
	...overrides,
});

describe('lintRulesForMissingTypes', () => {
	it('returns no warnings when every rule is installed', () => {
		const rules = [
			rule({ id: 'a', selector: { kind: 'name', value: 'typeA' } }),
			rule({ id: 'b', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
		];

		expect(lintRulesForMissingTypes(rules, () => true)).toEqual([]);
	});

	it('flags each rule whose selector is not installed, carrying its id', () => {
		const rules = [
			rule({ id: 'installed', selector: { kind: 'name', value: 'typeA' } }),
			rule({ id: 'missing-one', selector: { kind: 'name', value: 'typeB' } }),
			rule({ id: 'missing-two', selector: { kind: 'package', value: 'n8n-nodes-missing' } }),
		];
		const isLoaded = (selector: PolicySelector) => selector.value === 'typeA';

		expect(lintRulesForMissingTypes(rules, isLoaded)).toEqual([
			{ kind: 'notLoaded', ruleId: 'missing-one' },
			{ kind: 'notLoaded', ruleId: 'missing-two' },
		]);
	});

	it('returns no warnings for an empty rule list', () => {
		expect(lintRulesForMissingTypes([], () => false)).toEqual([]);
	});
});

describe('lintPolicyRules', () => {
	const policedType = (name: string) => ({ name, baseName: name });
	const resolvePackage = () => null;

	it('returns no warnings when every rule is installed and none are shadowed', () => {
		const rules = [
			rule({ id: 'a', selector: { kind: 'name', value: 'typeA' } }),
			rule({ id: 'b', selector: { kind: 'name', value: 'typeB' } }),
		];

		expect(lintPolicyRules(rules, { resolvePackage, policedType, isLoaded: () => true })).toEqual(
			[],
		);
	});

	it('flags not-installed rules that are not shadowed, in rule order', () => {
		const rules = [
			rule({ id: 'a', selector: { kind: 'name', value: 'typeA' } }),
			rule({ id: 'b', selector: { kind: 'name', value: 'typeB' } }),
		];
		const isLoaded = (selector: PolicySelector) => selector.value !== 'typeB';

		expect(lintPolicyRules(rules, { resolvePackage, policedType, isLoaded })).toEqual([
			{ kind: 'notLoaded', ruleId: 'b' },
		]);
	});

	it('merges shadow and not-installed warnings, sorted by rule position rather than warning kind', () => {
		const rules = [
			rule({ id: 'a', selector: { kind: 'name', value: 'typeA' } }),
			rule({ id: 'b', selector: { kind: 'name', value: 'typeB' } }),
			// identical selector to `a`, so shadowed by it
			rule({ id: 'c', selector: { kind: 'name', value: 'typeA' } }),
		];
		const isLoaded = (selector: PolicySelector) => selector.value !== 'typeB';

		expect(lintPolicyRules(rules, { resolvePackage, policedType, isLoaded })).toEqual([
			{ kind: 'notLoaded', ruleId: 'b' },
			{ kind: 'shadowed', ruleId: 'c', shadowedByRuleId: 'a' },
		]);
	});

	it('lists the shadowed warning before the notLoaded warning for the same rule', () => {
		const ruleX = rule({ id: 'x', selector: { kind: 'name', value: 'typeX' } });
		// identical selector to `ruleX`, so shadowed by it, and separately stubbed as not installed
		const ruleY = rule({ id: 'y', selector: { kind: 'name', value: 'typeX' } });
		const notLoadedSelectors = new Set<PolicySelector>([ruleY.selector]);
		const isLoaded = (selector: PolicySelector) => !notLoadedSelectors.has(selector);

		expect(lintPolicyRules([ruleX, ruleY], { resolvePackage, policedType, isLoaded })).toEqual([
			{ kind: 'shadowed', ruleId: 'y', shadowedByRuleId: 'x' },
			{ kind: 'notLoaded', ruleId: 'y' },
		]);
	});

	it('returns no warnings for an empty rule list', () => {
		expect(lintPolicyRules([], { resolvePackage, policedType, isLoaded: () => true })).toEqual([]);
	});
});

describe('lintRulesForInstanceBlock', () => {
	const byName = (name: string) => ({ name, baseName: name.replace(/Tool$/, '') });
	const packageOf = (name: string) => name.split('.')[0] ?? null;
	const typeNames = ['pkg.code', 'pkg.gmail', 'pkg.slack', 'other.http'];
	const instanceDenying =
		(instanceRules: PolicyRule[], defaultAction: 'allow' | 'deny' | 'delegate' = 'allow') =>
		(type: { name: string; baseName: string }) =>
			evaluateRules(instanceRules, defaultAction, type, packageOf).action === 'deny';

	const lint = (
		rules: PolicyRule[],
		isDeniedByInstance: (type: { name: string; baseName: string }) => boolean,
		names: readonly string[] = typeNames,
		policedType = byName,
	) =>
		lintRulesForInstanceBlock(rules, isDeniedByInstance, {
			resolvePackage: packageOf,
			policedType,
			typeNames: names,
		});

	it('warns for an allow rule when the instance denies its type by rule', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.code' } })];
		const instance = [
			rule({ id: 'i', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying(instance))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
	});

	it('warns when the instance denies the type by its default action', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.code' } })];

		expect(lint(rules, instanceDenying([], 'deny'))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
	});

	it('does not warn when the instance delegates or allows the type', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.code' } })];
		const delegating = [
			rule({ id: 'i', action: 'delegate', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying(delegating, 'allow'))).toEqual([]);
		expect(lint(rules, instanceDenying([], 'delegate'))).toEqual([]);
		expect(lint(rules, instanceDenying([], 'allow'))).toEqual([]);
	});

	it('warns when the instance delegates by default but denies the type by rule', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.code' } })];
		const instance = [
			rule({ id: 'i', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying(instance, 'delegate'))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
	});

	it('keeps the counts of rules that share an id apart, as rules of two documents can', () => {
		const rules = [
			rule({ id: 'dup', selector: { kind: 'name', value: 'pkg.code' } }),
			rule({ id: 'dup', selector: { kind: 'name', value: 'other.http' } }),
		];
		const instance = [
			rule({ id: 'i', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying(instance))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'dup' },
		]);
	});

	it('does not warn for a package allow that the instance cuts only in part', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'package', value: 'pkg' } })];
		const instance = [
			rule({ id: 'i', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying(instance))).toEqual([]);
	});

	it('warns for a package allow that the instance denies in full', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'package', value: 'pkg' } })];
		const instance = [
			rule({ id: 'i', action: 'deny', selector: { kind: 'package', value: 'pkg' } }),
		];

		expect(lint(rules, instanceDenying(instance))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
	});

	it('warns for a tool variant that is not a known type when the instance denies its base node', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.gmailTool' } })];
		const instance = [
			rule({ id: 'i', action: 'deny', selector: { kind: 'name', value: 'pkg.gmail' } }),
		];

		expect(lint(rules, instanceDenying(instance))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
	});

	describe('types that only the instance names', () => {
		const lintWithInstanceNames = (rules: PolicyRule[], instance: PolicyRule[]) =>
			lintRulesForInstanceBlock(rules, instanceDenying(instance), {
				resolvePackage: packageOf,
				policedType: byName,
				typeNames,
				instanceTypeNames: instance.flatMap(({ selector }) =>
					selector.kind === 'name' ? [selector.value] : [],
				),
			});

		it('does not warn for an allow of a base node when the instance delegates its tool variant', () => {
			const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.gmail' } })];
			const instance = [
				rule({
					id: 'i-tool',
					action: 'delegate',
					selector: { kind: 'name', value: 'pkg.gmailTool' },
				}),
				rule({ id: 'i-base', action: 'deny', selector: { kind: 'name', value: 'pkg.gmail' } }),
			];

			expect(lintWithInstanceNames(rules, instance)).toEqual([]);
		});

		it('warns for an allow of a base node when the instance denies its tool variant too', () => {
			const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.gmail' } })];
			const instance = [
				rule({ id: 'i-tool', action: 'deny', selector: { kind: 'name', value: 'pkg.gmailTool' } }),
				rule({ id: 'i-base', action: 'deny', selector: { kind: 'name', value: 'pkg.gmail' } }),
			];

			expect(lintWithInstanceNames(rules, instance)).toEqual([
				{ kind: 'blockedByInstance', ruleId: 'p' },
			]);
		});

		it('does not warn for a package allow on the evidence of one denied type that is not loaded', () => {
			const rules = [rule({ id: 'p', selector: { kind: 'package', value: 'gone' } })];
			const instance = [
				rule({ id: 'i', action: 'deny', selector: { kind: 'name', value: 'gone.thing' } }),
			];

			expect(lintWithInstanceNames(rules, instance)).toEqual([]);
		});
	});

	it('does not warn for a project deny rule', () => {
		const rules = [
			rule({ id: 'p', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying([], 'deny'))).toEqual([]);
	});

	it('does not warn for an allow rule that an earlier deny shadows', () => {
		const rules = [
			rule({ id: 'd', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
			rule({ id: 'a', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying([], 'deny'))).toEqual([]);
	});

	it('does not warn for a package allow that matches no known type', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'package', value: 'missing' } })];

		expect(lint(rules, instanceDenying([], 'deny'))).toEqual([]);
	});

	it('warns for a name allow on a type that is not loaded when the instance denies by default', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'gone.thing' } })];

		expect(lint(rules, instanceDenying([], 'deny'))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
	});

	it('follows the instance rule order', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: 'pkg.code' } })];
		const denyFirst = [
			rule({ id: 'i1', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
			rule({ id: 'i2', action: 'allow', selector: { kind: 'name', value: 'pkg.code' } }),
		];

		expect(lint(rules, instanceDenying(denyFirst))).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
		expect(lint(rules, instanceDenying([...denyFirst].reverse()))).toEqual([]);
	});

	describe('credential families', () => {
		const family = (name: string) => ({
			name,
			baseName: name,
			ancestors: name === 'childApi' ? ['parentApi'] : [],
		});
		const names = ['parentApi', 'childApi'];
		const rules = [rule({ id: 'p', selector: { kind: 'extends', value: 'parentApi' } })];

		it('warns when the instance denies the whole family', () => {
			const instance = [
				rule({ id: 'i', action: 'deny', selector: { kind: 'extends', value: 'parentApi' } }),
			];

			expect(lint(rules, instanceDenying(instance), names, family)).toEqual([
				{ kind: 'blockedByInstance', ruleId: 'p' },
			]);
		});

		it('does not warn when the instance denies only the parent', () => {
			const instance = [
				rule({ id: 'i', action: 'deny', selector: { kind: 'name', value: 'parentApi' } }),
			];

			expect(lint(rules, instanceDenying(instance), names, family)).toEqual([]);
		});
	});

	it('treats a rule value of __proto__ as a plain name', () => {
		const rules = [rule({ id: 'p', selector: { kind: 'name', value: '__proto__' } })];

		expect(lint(rules, instanceDenying([], 'deny'), ['constructor'])).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'p' },
		]);
	});

	it('makes no instance check when the rules hold only deny rules', () => {
		const rules = [
			rule({ id: 'p', action: 'deny', selector: { kind: 'name', value: 'pkg.code' } }),
		];
		const isDeniedByInstance = vi.fn(() => true);
		const policedType = vi.fn(byName);

		expect(lint(rules, isDeniedByInstance, typeNames, policedType)).toEqual([]);
		expect(isDeniedByInstance).not.toHaveBeenCalled();
		expect(policedType).not.toHaveBeenCalled();
	});

	it('looks each type up once, even when a name repeats', () => {
		const rules = [
			rule({ id: 'p', selector: { kind: 'name', value: 'pkg.code' } }),
			rule({ id: 'q', selector: { kind: 'name', value: 'pkg.code' } }),
		];
		const policedType = vi.fn(byName);

		lint(rules, () => false, typeNames, policedType);

		expect(policedType.mock.calls.filter(([name]) => name === 'pkg.code')).toHaveLength(1);
	});
});

describe('lintPolicyRules with an instance verdict', () => {
	it('merges shadowed, notLoaded and blockedByInstance warnings in rule order', () => {
		const rules = [
			rule({ id: 'a', selector: { kind: 'name', value: 'typeA' } }),
			rule({ id: 'b', selector: { kind: 'name', value: 'typeA' } }),
			rule({ id: 'c', selector: { kind: 'name', value: 'typeC' } }),
		];

		expect(
			lintPolicyRules(rules, {
				resolvePackage: () => null,
				policedType: (name) => ({ name, baseName: name }),
				isLoaded: (selector) => selector.value !== 'typeC',
				instance: { isDenied: (type) => type.name === 'typeA', typeNames: ['typeA'] },
			}),
		).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'a' },
			{ kind: 'shadowed', ruleId: 'b', shadowedByRuleId: 'a' },
			{ kind: 'notLoaded', ruleId: 'c' },
		]);
	});
});

describe('countWarningsByKind', () => {
	it('counts the warnings of each kind apart', () => {
		expect(
			countWarningsByKind([
				{ kind: 'shadowed', ruleId: 'b', shadowedByRuleId: 'a' },
				{ kind: 'notLoaded', ruleId: 'c' },
				{ kind: 'notLoaded', ruleId: 'd' },
				{ kind: 'blockedByInstance', ruleId: 'e' },
			]),
		).toEqual({
			shadowWarningCount: 1,
			notLoadedWarningCount: 2,
			blockedByInstanceWarningCount: 1,
		});
	});

	it('reports zero for each kind when there are no warnings', () => {
		expect(countWarningsByKind([])).toEqual({
			shadowWarningCount: 0,
			notLoadedWarningCount: 0,
			blockedByInstanceWarningCount: 0,
		});
	});
});
