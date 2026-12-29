import type { TypeAccessChange } from '@n8n/api-types';
import { CODE_TOOL_LANGCHAIN_NODE_TYPE } from 'n8n-workflow';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { NodeTypes } from '@/node-types';

import { NODE_TYPES_KIND } from '../constants';
import { policedTypeFor } from '../package-resolver';
import { applyAccessChanges, applyProjectAccessChanges } from '../policy-access-changes';
import {
	evaluateComposedType,
	evaluateRules,
	nodeTypePackageResolver,
	type PolicedType,
	type ScopePolicy,
} from '../policy-evaluator';
import type { PolicyAction, PolicyRule } from '../policy-rule.types';
import { lintRulesForShadowing } from '../policy-shadow-lint';

const SLACK = 'n8n-nodes-base.slack';
const NOTION = 'n8n-nodes-base.notion';
const GMAIL = 'n8n-nodes-base.gmail';
const GMAIL_TOOL = 'n8n-nodes-base.gmailTool';
const GMAIL_HITL_TOOL = 'n8n-nodes-base.gmailHitlTool';
const CODE = 'n8n-nodes-base.code';
const COMMUNITY = 'n8n-nodes-community.thing';

/** Stands in for `NodeTypes.resolveBaseName`: `gmailTool` and `gmailHitlTool` are variants of `gmail`. */
const nodeTypes = {
	resolveBaseName: (name: string) =>
		name === GMAIL_TOOL || name === GMAIL_HITL_TOOL
			? { baseName: GMAIL, isSyntheticTool: true }
			: { baseName: name, isSyntheticTool: false },
} as unknown as NodeTypes;
const nodePolicedType = policedTypeFor(NODE_TYPES_KIND, nodeTypes, {} as LoadNodesAndCredentials);

/** `googleOAuth2Api` and `googleSheetsOAuth2Api` are built on `oAuth2Api`. */
const credentialAncestors: Record<string, string[]> = {
	googleOAuth2Api: ['oAuth2Api'],
	googleSheetsOAuth2Api: ['googleOAuth2Api', 'oAuth2Api'],
};
const credentialPolicedType = (name: string): PolicedType => ({
	name,
	baseName: name,
	ancestors: credentialAncestors[name] ?? [],
});
const credentialPackageResolver = () => null;

const nodeResolvers = () => {
	let next = 0;
	return {
		resolvePackage: nodeTypePackageResolver,
		policedType: nodePolicedType,
		newRuleId: () => `new-${++next}`,
	};
};

const credentialResolvers = () => ({
	...nodeResolvers(),
	resolvePackage: credentialPackageResolver,
	policedType: credentialPolicedType,
});

const rule = (id: string, action: PolicyAction, selector: PolicyRule['selector']): PolicyRule => ({
	id,
	action,
	selector,
});

/** An instance policy document; the default action decides a type that no rule matches. */
const instanceOf = (rules: readonly PolicyRule[], defaultAction: PolicyAction = 'allow') => ({
	rules,
	defaultAction,
});

const accessOf = (
	rules: readonly PolicyRule[],
	typeName: string,
	defaultAction: PolicyAction = 'allow',
	policedType = nodePolicedType,
	resolvePackage = nodeTypePackageResolver,
) => evaluateRules(rules, defaultAction, policedType(typeName), resolvePackage).action;

/** Every type named by a rule, plus extra types: these are the ones whose verdict can move. */
const typesToCompare = (rules: readonly PolicyRule[], extra: readonly string[]) => [
	...new Set([
		...rules.filter((r) => r.selector.kind === 'name').map((r) => r.selector.value),
		...extra,
	]),
];

function expectOnlyChangedTypesMoved(
	before: readonly PolicyRule[],
	after: readonly PolicyRule[],
	changes: readonly TypeAccessChange[],
	extra: readonly string[],
	defaultAction: PolicyAction = 'allow',
) {
	const changed = new Set(changes.map((change) => change.type));
	const decidingRuleId = (typeName: string) =>
		evaluateRules(before, defaultAction, nodePolicedType(typeName), nodeTypePackageResolver)
			.matchedRuleId;
	// A variant that the rule of its base decided follows the base by design.
	const followsChangedBase = (typeName: string) => {
		const { baseName } = nodePolicedType(typeName);
		return (
			baseName !== typeName &&
			changed.has(baseName) &&
			decidingRuleId(typeName) === decidingRuleId(baseName)
		);
	};

	for (const typeName of typesToCompare(before, extra)) {
		if (changed.has(typeName) || followsChangedBase(typeName)) continue;
		expect({ typeName, access: accessOf(after, typeName, defaultAction) }).toEqual({
			typeName,
			access: accessOf(before, typeName, defaultAction),
		});
	}
}

describe('applyAccessChanges', () => {
	it('denies two node types under a default allow and leaves the others alone', () => {
		const changes: TypeAccessChange[] = [
			{ type: SLACK, access: 'deny' },
			{ type: NOTION, access: 'deny' },
		];

		const after = applyAccessChanges(instanceOf([]), changes, nodeResolvers());

		expect(accessOf(after, SLACK)).toBe('deny');
		expect(accessOf(after, NOTION)).toBe('deny');
		expect(accessOf(after, CODE)).toBe('allow');
		expect(lintRulesForShadowing(after, nodeTypePackageResolver, nodePolicedType)).toEqual([]);
	});

	it('allows one node type of a denied package and keeps the rest of the package denied', () => {
		const before = [rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' })];
		const changes: TypeAccessChange[] = [{ type: SLACK, access: 'allow' }];

		const after = applyAccessChanges(instanceOf(before), changes, nodeResolvers());

		expect(accessOf(after, SLACK)).toBe('allow');
		expect(accessOf(after, CODE)).toBe('deny');
		expect(accessOf(after, COMMUNITY)).toBe('allow');
		expect(lintRulesForShadowing(after, nodeTypePackageResolver, nodePolicedType)).toEqual([]);
	});

	it('allows one credential type under an extends deny and keeps its siblings denied', () => {
		const before = [rule('deny-oauth2', 'deny', { kind: 'extends', value: 'oAuth2Api' })];
		const changes: TypeAccessChange[] = [{ type: 'googleSheetsOAuth2Api', access: 'allow' }];

		const after = applyAccessChanges(instanceOf(before), changes, credentialResolvers());

		const credentialAccess = (name: string) =>
			accessOf(after, name, 'allow', credentialPolicedType, credentialPackageResolver);
		expect(credentialAccess('googleSheetsOAuth2Api')).toBe('allow');
		expect(credentialAccess('googleOAuth2Api')).toBe('deny');
		expect(credentialAccess('oAuth2Api')).toBe('deny');
		expect(lintRulesForShadowing(after, credentialPackageResolver, credentialPolicedType)).toEqual(
			[],
		);
	});

	it('inherit removes every name rule for the type, so a package rule decides it', () => {
		const before = [
			rule('allow-slack', 'allow', { kind: 'name', value: SLACK }),
			rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' }),
			rule('deny-slack-again', 'deny', { kind: 'name', value: SLACK }),
		];

		const after = applyAccessChanges(
			instanceOf(before),
			[{ type: SLACK, access: 'inherit' }],
			nodeResolvers(),
		);

		expect(after.map((r) => r.id)).toEqual(['deny-base']);
		expect(accessOf(after, SLACK)).toBe('deny');
	});

	it('inherit keeps an extends rule that names the credential type', () => {
		const before = [rule('deny-oauth2', 'deny', { kind: 'extends', value: 'oAuth2Api' })];

		const after = applyAccessChanges(
			instanceOf(before),
			[{ type: 'oAuth2Api', access: 'inherit' }],
			credentialResolvers(),
		);

		expect(after).toEqual(before);
	});

	it('takes the place of a shadowed name rule instead of leaving it shadowed', () => {
		const before = [
			rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' }),
			rule('deny-slack', 'deny', { kind: 'name', value: SLACK }),
		];
		const changes: TypeAccessChange[] = [{ type: SLACK, access: 'deny' }];

		const after = applyAccessChanges(instanceOf(before), changes, nodeResolvers());

		expect(after.map((r) => r.id)).toEqual(['new-1', 'allow-base']);
		expect(accessOf(after, SLACK)).toBe('deny');
		expectOnlyChangedTypesMoved(before, after, changes, [CODE]);
	});

	it('keeps the rule id when the deciding rule already gives the requested access', () => {
		const before = [rule('deny-slack', 'deny', { kind: 'name', value: SLACK })];

		const after = applyAccessChanges(
			instanceOf(before),
			[{ type: SLACK, access: 'deny' }],
			nodeResolvers(),
		);

		expect(after).toEqual(before);
	});

	it('adds no rule when the default action already gives the requested access', () => {
		const after = applyAccessChanges(
			instanceOf([]),
			[{ type: SLACK, access: 'allow' }],
			nodeResolvers(),
		);

		expect(after).toEqual([]);
	});

	it('removes a name rule when a package rule gives the same access', () => {
		const before = [
			rule('allow-slack', 'allow', { kind: 'name', value: SLACK }),
			rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' }),
		];

		const after = applyAccessChanges(
			instanceOf(before, 'deny'),
			[{ type: SLACK, access: 'allow' }],
			nodeResolvers(),
		);

		expect(after.map((r) => r.id)).toEqual(['allow-base']);
		expect(accessOf(after, SLACK, 'deny')).toBe('allow');
	});

	it('adds no delegate rule when the default action delegates', () => {
		const after = applyAccessChanges(
			instanceOf([], 'delegate'),
			[{ type: SLACK, access: 'delegate' }],
			nodeResolvers(),
		);

		expect(after).toEqual([]);
	});

	it('leaves the rules as they are when the same change runs again', () => {
		const before = instanceOf([
			rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' }),
		]);
		const changes: TypeAccessChange[] = [
			{ type: SLACK, access: 'deny' },
			{ type: CODE, access: 'allow' },
		];

		const once = applyAccessChanges(before, changes, nodeResolvers());
		const twice = applyAccessChanges(instanceOf(once), changes, nodeResolvers());

		expect(twice).toEqual(once);
	});

	it('writes delegate as a name rule', () => {
		const after = applyAccessChanges(
			instanceOf([]),
			[{ type: SLACK, access: 'delegate' }],
			nodeResolvers(),
		);

		expect(accessOf(after, SLACK)).toBe('delegate');
	});

	describe('generated tool variants', () => {
		// The `gmailTool` rule never matches: the `gmail` rule before it matches the variant too.
		const withDeadVariantRule = [
			rule('deny-gmail', 'deny', { kind: 'name', value: GMAIL }),
			rule('allow-gmail-tool', 'allow', { kind: 'name', value: GMAIL_TOOL }),
			rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' }),
		];

		it.each<TypeAccessChange['access']>(['allow', 'deny', 'inherit'])(
			'%s on the base keeps a dead variant rule dead',
			(access) => {
				const changes: TypeAccessChange[] = [{ type: GMAIL, access }];

				const after = applyAccessChanges(instanceOf(withDeadVariantRule), changes, nodeResolvers());

				if (access !== 'inherit') expect(accessOf(after, GMAIL)).toBe(access);
				expect(accessOf(after, GMAIL_TOOL)).toBe(accessOf(after, GMAIL));
				expectOnlyChangedTypesMoved(withDeadVariantRule, after, changes, [CODE]);
			},
		);

		it('adds no rule for a variant that its base rule already decides', () => {
			const before = [rule('deny-gmail', 'deny', { kind: 'name', value: GMAIL })];

			const after = applyAccessChanges(
				instanceOf(before),
				[{ type: GMAIL_HITL_TOOL, access: 'deny' }],
				nodeResolvers(),
			);

			expect(after).toEqual(before);
		});

		it('places a variant rule before the base rule when the variant needs another access', () => {
			const before = [rule('deny-gmail', 'deny', { kind: 'name', value: GMAIL })];

			const after = applyAccessChanges(
				instanceOf(before),
				[{ type: GMAIL_TOOL, access: 'allow' }],
				nodeResolvers(),
			);

			expect(after.map((r) => r.id)).toEqual(['new-1', 'deny-gmail']);
			expect(accessOf(after, GMAIL_TOOL)).toBe('allow');
			expect(accessOf(after, GMAIL)).toBe('deny');
		});

		it('a variant that follows its base follows the new base rule', () => {
			const after = applyAccessChanges(
				instanceOf([]),
				[{ type: GMAIL, access: 'deny' }],
				nodeResolvers(),
			);

			expect(accessOf(after, GMAIL_TOOL)).toBe('deny');
		});

		it('a variant with its own deciding rule keeps it when the base changes', () => {
			const before = [
				rule('allow-gmail-tool', 'allow', { kind: 'name', value: GMAIL_TOOL }),
				rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' }),
			];
			const changes: TypeAccessChange[] = [{ type: GMAIL, access: 'deny' }];

			const after = applyAccessChanges(instanceOf(before), changes, nodeResolvers());

			expect(accessOf(after, GMAIL_TOOL)).toBe('allow');
			expect(accessOf(after, GMAIL)).toBe('deny');
		});

		it.each<TypeAccessChange['access']>(['inherit', 'deny'])(
			'%s on Code removes a dead Code Tool rule, so Code Tool follows Code',
			(access) => {
				// The Code Tool rule never matches: the Code rule before it matches Code Tool too.
				const before = [
					rule('deny-code', 'deny', { kind: 'name', value: CODE }),
					rule('allow-code-tool', 'allow', { kind: 'name', value: CODE_TOOL_LANGCHAIN_NODE_TYPE }),
				];

				const after = applyAccessChanges(
					instanceOf(before, 'deny'),
					[{ type: CODE, access }],
					nodeResolvers(),
				);

				expect(after.map((r) => r.id)).not.toContain('allow-code-tool');
				expect(accessOf(after, CODE_TOOL_LANGCHAIN_NODE_TYPE, 'deny')).toBe('deny');
			},
		);

		it.each<PolicyAction>(['allow', 'deny'])(
			'%s on Code keeps Code Tool with Code when a LangChain package rule is after the Code rule',
			(access) => {
				const other = access === 'allow' ? 'deny' : 'allow';
				// The Code rule decides Code Tool. Without it, the package rule decides Code Tool.
				const before = [
					rule('code', other, { kind: 'name', value: CODE }),
					rule('langchain', other, { kind: 'package', value: '@n8n/n8n-nodes-langchain' }),
				];

				const after = applyAccessChanges(
					instanceOf(before, access),
					[{ type: CODE, access }],
					nodeResolvers(),
				);

				expect(accessOf(after, CODE, access)).toBe(access);
				expect(accessOf(after, CODE_TOOL_LANGCHAIN_NODE_TYPE, access)).toBe(access);
			},
		);

		it.each<[PolicyAction, PolicyAction]>([
			['deny', 'allow'],
			['allow', 'deny'],
		])(
			'inherit on Code under a default %s keeps Code Tool with Code when a LangChain package rule (%s) is after the Code rule',
			(defaultAction, langchainAction) => {
				// The Code rule decides Code Tool. Without it, the package rule decides Code Tool.
				const before = [
					rule('deny-code', 'deny', { kind: 'name', value: CODE }),
					rule('langchain', langchainAction, {
						kind: 'package',
						value: '@n8n/n8n-nodes-langchain',
					}),
				];

				const after = applyAccessChanges(
					instanceOf(before, defaultAction),
					[{ type: CODE, access: 'inherit' }],
					nodeResolvers(),
				);

				expect(accessOf(after, CODE, defaultAction)).toBe(defaultAction);
				expect(accessOf(after, CODE_TOOL_LANGCHAIN_NODE_TYPE, defaultAction)).toBe(defaultAction);
			},
		);

		it.each<TypeAccessChange['access']>(['deny', 'inherit'])(
			'%s on Code keeps the Code rule that decides only Code Tool after a package rule for Code',
			(access) => {
				// The package rule decides Code. The Code rule decides only Code Tool.
				const before = [
					rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' }),
					rule('deny-code', 'deny', { kind: 'name', value: CODE }),
				];
				const changes: TypeAccessChange[] = [{ type: CODE, access }];

				const once = applyAccessChanges(instanceOf(before), changes, nodeResolvers());
				const twice = applyAccessChanges(instanceOf(once), changes, nodeResolvers());

				expect(accessOf(once, CODE)).toBe('deny');
				expect(accessOf(once, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
				expect(twice).toEqual(once);
			},
		);

		it('deny on Code also denies Code Tool, which a package rule for Code does not decide', () => {
			const before = [rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' })];

			const after = applyAccessChanges(
				instanceOf(before),
				[{ type: CODE, access: 'deny' }],
				nodeResolvers(),
			);

			expect(accessOf(after, CODE)).toBe('deny');
			expect(accessOf(after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
		});

		it('removes the Code rule when Code Tool has a deciding rule of its own', () => {
			const before = [
				rule('deny-code-tool', 'deny', { kind: 'name', value: CODE_TOOL_LANGCHAIN_NODE_TYPE }),
				rule('deny-code', 'deny', { kind: 'name', value: CODE }),
			];

			const after = applyAccessChanges(
				instanceOf(before),
				[{ type: CODE, access: 'allow' }],
				nodeResolvers(),
			);

			expect(after.map((r) => r.id)).toEqual(['deny-code-tool']);
		});

		it.each<PolicyAction>(['allow', 'deny'])(
			'%s on Code keeps the Code Tool rule that decides Code Tool after a package rule for Code',
			(access) => {
				const other = access === 'allow' ? 'deny' : 'allow';
				// The package rule decides Code. It does not match Code Tool, so the Code Tool rule decides it.
				const before = [
					rule('base', other, { kind: 'package', value: 'n8n-nodes-base' }),
					rule('code-tool', other, { kind: 'name', value: CODE_TOOL_LANGCHAIN_NODE_TYPE }),
				];
				const changes: TypeAccessChange[] = [{ type: CODE, access }];

				const after = applyAccessChanges(instanceOf(before), changes, nodeResolvers());

				expect(after.map((r) => r.id)).toEqual(['code-tool', 'new-1', 'base']);
				expect(accessOf(after, CODE)).toBe(access);
				expect(accessOf(after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe(other);
				expect(lintRulesForShadowing(after, nodeTypePackageResolver, nodePolicedType)).toEqual([]);
			},
		);

		describe('Code and Code Tool in one call', () => {
			// The Code rule decides Code Tool. Without it, the package rule decides Code Tool.
			const before = [
				rule('allow-code', 'allow', { kind: 'name', value: CODE }),
				rule('langchain', 'allow', { kind: 'package', value: '@n8n/n8n-nodes-langchain' }),
			];

			it.each([
				[
					[
						{ type: CODE, access: 'deny' },
						{ type: CODE_TOOL_LANGCHAIN_NODE_TYPE, access: 'allow' },
					],
				],
				[
					[
						{ type: CODE_TOOL_LANGCHAIN_NODE_TYPE, access: 'allow' },
						{ type: CODE, access: 'deny' },
					],
				],
			] satisfies Array<[TypeAccessChange[]]>)(
				'with different access place no rule that the package rule makes unnecessary (%j)',
				(changes) => {
					const once = applyAccessChanges(instanceOf(before, 'deny'), changes, nodeResolvers());
					const twice = applyAccessChanges(instanceOf(once, 'deny'), changes, nodeResolvers());

					expect(once.map((r) => r.id)).toEqual(['langchain']);
					expect(twice).toEqual(once);
				},
			);

			it('with the same access keep Code Tool with Code', () => {
				const denyCode = [
					rule('deny-code', 'deny', { kind: 'name', value: CODE }),
					...before.slice(1),
				];

				const after = applyAccessChanges(
					instanceOf(denyCode, 'deny'),
					[
						{ type: CODE, access: 'deny' },
						{ type: CODE_TOOL_LANGCHAIN_NODE_TYPE, access: 'deny' },
					],
					nodeResolvers(),
				);

				expect(after).toEqual(denyCode);
			});
		});

		it.each([
			[
				[
					{ type: GMAIL, access: 'deny' },
					{ type: GMAIL_TOOL, access: 'allow' },
				],
			],
			[
				[
					{ type: GMAIL_TOOL, access: 'allow' },
					{ type: GMAIL, access: 'deny' },
				],
			],
		] satisfies Array<[TypeAccessChange[]]>)(
			'base and variant in one call work in either order (%j)',
			(changes) => {
				const after = applyAccessChanges(instanceOf(withDeadVariantRule), changes, nodeResolvers());

				expect(accessOf(after, GMAIL)).toBe('deny');
				expect(accessOf(after, GMAIL_TOOL)).toBe('allow');
				expectOnlyChangedTypesMoved(withDeadVariantRule, after, changes, [CODE]);
			},
		);
	});

	it('never creates a shadowed rule and never moves an unchanged type', () => {
		const before = [
			rule('allow-slack', 'allow', { kind: 'name', value: SLACK }),
			rule('deny-community', 'deny', { kind: 'package', value: 'n8n-nodes-community' }),
			rule('deny-gmail', 'deny', { kind: 'name', value: GMAIL }),
			rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' }),
			rule('allow-notion', 'allow', { kind: 'name', value: NOTION }),
		];
		const changes: TypeAccessChange[] = [
			{ type: COMMUNITY, access: 'allow' },
			{ type: CODE, access: 'allow' },
			{ type: SLACK, access: 'inherit' },
			{ type: NOTION, access: 'deny' },
		];

		const after = applyAccessChanges(instanceOf(before), changes, nodeResolvers());

		expect(accessOf(after, COMMUNITY)).toBe('allow');
		expect(accessOf(after, CODE)).toBe('allow');
		expect(accessOf(after, SLACK)).toBe('deny');
		expect(accessOf(after, NOTION)).toBe('deny');
		expectOnlyChangedTypesMoved(before, after, changes, [GMAIL_TOOL, 'n8n-nodes-community.other']);

		const createdIds = new Set(after.map((r) => r.id).filter((id) => id.startsWith('new-')));
		const shadowedCreated = lintRulesForShadowing(
			after,
			nodeTypePackageResolver,
			nodePolicedType,
		).filter((warning) => createdIds.has(warning.ruleId));
		expect(shadowedCreated).toEqual([]);
	});
});

describe('applyProjectAccessChanges', () => {
	const scopeOf = (rules: PolicyRule[], defaultAction: PolicyAction = 'allow'): ScopePolicy => ({
		attachments: [{ policyId: 'instance', rules, priority: 0, isFloor: false }],
		defaultAction,
	});
	const projectOf = (rules: PolicyRule[], defaultAction: 'allow' | 'deny' = 'allow') => ({
		rules,
		defaultAction,
	});

	const composedOf = (
		instance: ScopePolicy,
		rules: readonly PolicyRule[],
		typeName: string,
		policedType = nodePolicedType,
		resolvePackage = nodeTypePackageResolver,
	) =>
		evaluateComposedType(instance, scopeOf([...rules]), policedType(typeName), resolvePackage)
			.action;

	const delegateSlack = scopeOf([
		rule('delegate-slack', 'delegate', { kind: 'name', value: SLACK }),
	]);

	describe('a delegated type that a name rule and a package rule allow', () => {
		const before = [
			rule('allow-slack', 'allow', { kind: 'name', value: SLACK }),
			rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' }),
		];

		it('deny places a name rule before the package rule', () => {
			const after = applyProjectAccessChanges(
				projectOf(before),
				delegateSlack,
				[{ type: SLACK, access: 'deny' }],
				nodeResolvers(),
			);

			expect(after).toEqual([
				rule('new-1', 'deny', { kind: 'name', value: SLACK }),
				rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' }),
			]);
			expect(composedOf(delegateSlack, after, SLACK)).toBe('deny');
			expect(composedOf(delegateSlack, after, CODE)).toBe('allow');
		});

		it('allow removes the name rule, because the package rule allows the type', () => {
			const after = applyProjectAccessChanges(
				projectOf(before),
				delegateSlack,
				[{ type: SLACK, access: 'allow' }],
				nodeResolvers(),
			);

			expect(after.map((r) => r.id)).toEqual(['allow-base']);
			expect(composedOf(delegateSlack, after, SLACK)).toBe('allow');
		});
	});

	it('deny of a delegated type that only the default allows adds no rule', () => {
		const after = applyProjectAccessChanges(
			projectOf([rule('allow-slack', 'allow', { kind: 'name', value: SLACK })]),
			delegateSlack,
			[{ type: SLACK, access: 'deny' }],
			nodeResolvers(),
		);

		expect(after).toEqual([]);
		expect(composedOf(delegateSlack, after, SLACK)).toBe('deny');
	});

	it('allow of a delegated type adds an allow rule', () => {
		const after = applyProjectAccessChanges(
			projectOf([]),
			delegateSlack,
			[{ type: SLACK, access: 'allow' }],
			nodeResolvers(),
		);

		expect(after).toEqual([rule('new-1', 'allow', { kind: 'name', value: SLACK })]);
	});

	it('allow lifts a project package deny with a name rule before it', () => {
		const before = [rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' })];
		const instance = scopeOf([]);

		const after = applyProjectAccessChanges(
			projectOf(before),
			instance,
			[{ type: SLACK, access: 'allow' }],
			nodeResolvers(),
		);

		expect(after.map((r) => r.id)).toEqual(['new-1', 'deny-base']);
		expect(composedOf(instance, after, SLACK)).toBe('allow');
		expect(composedOf(instance, after, CODE)).toBe('deny');
	});

	it('allow under an instance allow removes the project allow rule', () => {
		const after = applyProjectAccessChanges(
			projectOf([rule('allow-slack', 'allow', { kind: 'name', value: SLACK })]),
			scopeOf([]),
			[{ type: SLACK, access: 'allow' }],
			nodeResolvers(),
		);

		expect(after).toEqual([]);
	});

	it('inherit removes the name rules for the type and keeps the package and extends rules', () => {
		const before = [
			rule('deny-slack', 'deny', { kind: 'name', value: SLACK }),
			rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' }),
			rule('deny-oauth', 'deny', { kind: 'extends', value: 'oAuth2Api' }),
		];

		const after = applyProjectAccessChanges(
			projectOf(before),
			delegateSlack,
			[{ type: SLACK, access: 'inherit' }],
			nodeResolvers(),
		);

		expect(after.map((r) => r.id)).toEqual(['allow-base', 'deny-oauth']);
		expect(composedOf(delegateSlack, after, SLACK)).toBe('allow');
	});

	describe('a project whose default action is deny', () => {
		it('allow of a type that the instance allows adds an allow rule', () => {
			const after = applyProjectAccessChanges(
				projectOf([], 'deny'),
				scopeOf([]),
				[{ type: SLACK, access: 'allow' }],
				nodeResolvers(),
			);

			expect(after).toEqual([rule('new-1', 'allow', { kind: 'name', value: SLACK })]);
		});

		it('deny of a type that the instance allows adds no rule', () => {
			const after = applyProjectAccessChanges(
				projectOf([rule('allow-slack', 'allow', { kind: 'name', value: SLACK })], 'deny'),
				scopeOf([]),
				[{ type: SLACK, access: 'deny' }],
				nodeResolvers(),
			);

			expect(after).toEqual([]);
		});
	});

	it('leaves the rules as they are when the same change runs again', () => {
		const resolvers = nodeResolvers();
		const project = projectOf([
			rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' }),
		]);
		const changes: TypeAccessChange[] = [{ type: SLACK, access: 'allow' }];

		const once = applyProjectAccessChanges(project, scopeOf([]), changes, resolvers);
		const twice = applyProjectAccessChanges(projectOf(once), scopeOf([]), changes, resolvers);

		expect(twice).toEqual(once);
	});

	it('places the requested rule when the instance denies the type', () => {
		const instance = scopeOf([rule('deny-slack', 'deny', { kind: 'name', value: SLACK })]);

		const after = applyProjectAccessChanges(
			projectOf([]),
			instance,
			[{ type: SLACK, access: 'allow' }],
			nodeResolvers(),
		);

		expect(after).toEqual([rule('new-1', 'allow', { kind: 'name', value: SLACK })]);
		expect(composedOf(instance, after, SLACK)).toBe('deny');
	});

	describe('generated tool variants', () => {
		const delegateGmail = scopeOf([
			rule('delegate-gmail', 'delegate', { kind: 'name', value: GMAIL }),
		]);
		const allowGmail = [rule('allow-gmail', 'allow', { kind: 'name', value: GMAIL })];

		it.each([GMAIL_TOOL, GMAIL_HITL_TOOL])(
			'deny of %s places a variant rule before the base rule that allows it',
			(variant) => {
				const after = applyProjectAccessChanges(
					projectOf(allowGmail),
					delegateGmail,
					[{ type: variant, access: 'deny' }],
					nodeResolvers(),
				);

				expect(after).toEqual([
					rule('new-1', 'deny', { kind: 'name', value: variant }),
					...allowGmail,
				]);
				expect(composedOf(delegateGmail, after, variant)).toBe('deny');
				expect(composedOf(delegateGmail, after, GMAIL)).toBe('allow');
			},
		);

		it.each([GMAIL_TOOL, GMAIL_HITL_TOOL])(
			'allow of %s adds no rule when the base rule allows it',
			(variant) => {
				const after = applyProjectAccessChanges(
					projectOf(allowGmail),
					delegateGmail,
					[{ type: variant, access: 'allow' }],
					nodeResolvers(),
				);

				expect(after).toEqual(allowGmail);
			},
		);

		it.each([
			[
				[
					{ type: GMAIL_TOOL, access: 'allow' },
					{ type: GMAIL, access: 'deny' },
				],
			],
			[
				[
					{ type: GMAIL, access: 'deny' },
					{ type: GMAIL_TOOL, access: 'allow' },
				],
			],
		] satisfies Array<[TypeAccessChange[]]>)(
			'decides the variant after its base in either order (%j)',
			(changes) => {
				const after = applyProjectAccessChanges(
					projectOf(allowGmail),
					delegateGmail,
					changes,
					nodeResolvers(),
				);

				expect(composedOf(delegateGmail, after, GMAIL)).toBe('deny');
				expect(composedOf(delegateGmail, after, GMAIL_TOOL)).toBe('allow');
				expect(composedOf(delegateGmail, after, GMAIL_HITL_TOOL)).toBe('deny');
			},
		);

		it('deny of Code also denies Code Tool when a LangChain package rule is after the Code rule', () => {
			const delegateCode = scopeOf([
				rule('delegate-code', 'delegate', { kind: 'name', value: CODE }),
			]);
			const before = [
				rule('allow-code', 'allow', { kind: 'name', value: CODE }),
				rule('allow-langchain', 'allow', { kind: 'package', value: '@n8n/n8n-nodes-langchain' }),
			];

			const after = applyProjectAccessChanges(
				projectOf(before, 'deny'),
				delegateCode,
				[{ type: CODE, access: 'deny' }],
				nodeResolvers(),
			);

			expect(composedOf(delegateCode, after, CODE)).toBe('deny');
			expect(composedOf(delegateCode, after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
		});

		it.each<[PolicyAction, PolicyAction, PolicyAction]>([
			['allow', 'delegate', 'allow'],
			['deny', 'allow', 'delegate'],
		])(
			'%s of Code adds no rule when an instance rule decides Code Tool apart from Code (Code Tool: %s, Code: %s)',
			(access, codeToolAction, codeAction) => {
				// No project rule matches either type, but the instance decides each with its own rule.
				const instance = scopeOf([
					rule('code-tool', codeToolAction, { kind: 'name', value: CODE_TOOL_LANGCHAIN_NODE_TYPE }),
					rule('code', codeAction, { kind: 'name', value: CODE }),
				]);
				const codeToolBefore = composedOf(instance, [], CODE_TOOL_LANGCHAIN_NODE_TYPE);

				const after = applyProjectAccessChanges(
					projectOf([]),
					instance,
					[{ type: CODE, access }],
					nodeResolvers(),
				);

				expect(after).toEqual([]);
				expect(composedOf(instance, after, CODE)).toBe(access);
				expect(composedOf(instance, after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe(codeToolBefore);
			},
		);

		describe('a Code Tool that the instance delegates with its own rule', () => {
			const instance = scopeOf([
				rule('delegate-code-tool', 'delegate', {
					kind: 'name',
					value: CODE_TOOL_LANGCHAIN_NODE_TYPE,
				}),
				rule('allow-code', 'allow', { kind: 'name', value: CODE }),
			]);

			it.each<TypeAccessChange['access']>(['allow', 'inherit'])(
				'%s of Code removes the project Code rule and keeps Code Tool restricted',
				(access) => {
					const before = [rule('deny-code', 'deny', { kind: 'name', value: CODE })];

					const after = applyProjectAccessChanges(
						projectOf(before),
						instance,
						[{ type: CODE, access }],
						nodeResolvers(),
					);

					expect(after).toEqual([]);
					expect(composedOf(instance, after, CODE)).toBe('allow');
					expect(composedOf(instance, after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
				},
			);

			it('allow of Code keeps Code Tool restricted when the project needs a Code rule', () => {
				const before = [rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' })];

				const after = applyProjectAccessChanges(
					projectOf(before),
					instance,
					[{ type: CODE, access: 'allow' }],
					nodeResolvers(),
				);

				expect(composedOf(instance, after, CODE)).toBe('allow');
				expect(composedOf(instance, after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
			});

			it('allow of Code that the instance restricts keeps Code Tool restricted', () => {
				const restrictive = scopeOf(
					[
						rule('delegate-code-tool', 'delegate', {
							kind: 'name',
							value: CODE_TOOL_LANGCHAIN_NODE_TYPE,
						}),
					],
					'deny',
				);
				const changes: TypeAccessChange[] = [{ type: CODE, access: 'allow' }];

				const once = applyProjectAccessChanges(
					projectOf([]),
					restrictive,
					changes,
					nodeResolvers(),
				);
				const twice = applyProjectAccessChanges(
					projectOf(once),
					restrictive,
					changes,
					nodeResolvers(),
				);

				expect(once.map((r) => r.selector.value)).toContain(CODE);
				expect(composedOf(restrictive, once, CODE)).toBe('deny');
				expect(composedOf(restrictive, once, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
				expect(twice).toEqual(once);
			});
		});

		describe('a Code Tool that the instance delegates with a LangChain package rule', () => {
			const instance = scopeOf([
				rule('delegate-langchain', 'delegate', {
					kind: 'package',
					value: '@n8n/n8n-nodes-langchain',
				}),
				rule('allow-code', 'allow', { kind: 'name', value: CODE }),
			]);
			// The package rule decides Code. The Code rule decides only Code Tool.
			const before = [
				rule('allow-base', 'allow', { kind: 'package', value: 'n8n-nodes-base' }),
				rule('deny-code', 'deny', { kind: 'name', value: CODE }),
			];

			it.each<TypeAccessChange['access']>(['allow', 'inherit'])(
				'%s of Code keeps Code Tool restricted',
				(access) => {
					const changes: TypeAccessChange[] = [{ type: CODE, access }];

					const once = applyProjectAccessChanges(
						projectOf(before),
						instance,
						changes,
						nodeResolvers(),
					);
					const twice = applyProjectAccessChanges(
						projectOf(once),
						instance,
						changes,
						nodeResolvers(),
					);

					expect(composedOf(instance, once, CODE)).toBe('allow');
					expect(composedOf(instance, once, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
					expect(twice).toEqual(once);
				},
			);
		});

		it('allow of Code keeps Code Tool restricted when two instance documents delegate them with the same rule id', () => {
			// Rule ids are unique only in one document, so the two `r1` rules are different rules.
			const instance: ScopePolicy = {
				attachments: [
					{
						policyId: 'first',
						rules: [rule('r1', 'delegate', { kind: 'name', value: CODE_TOOL_LANGCHAIN_NODE_TYPE })],
						priority: 0,
						isFloor: false,
					},
					{
						policyId: 'second',
						rules: [rule('r1', 'delegate', { kind: 'name', value: CODE })],
						priority: 1,
						isFloor: false,
					},
				],
				defaultAction: 'allow',
			};
			const changes: TypeAccessChange[] = [{ type: CODE, access: 'allow' }];

			const once = applyProjectAccessChanges(projectOf([]), instance, changes, nodeResolvers());
			const twice = applyProjectAccessChanges(projectOf(once), instance, changes, nodeResolvers());

			expect(composedOf(instance, once, CODE)).toBe('allow');
			expect(composedOf(instance, once, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
			expect(twice).toEqual(once);
		});

		it('allow of Code also allows a Code Tool that the instance allows with its own rule', () => {
			// Only a delegation sets a tool node apart: an instance allow leaves the project to decide.
			const instance = scopeOf([
				rule('allow-code-tool', 'allow', { kind: 'name', value: CODE_TOOL_LANGCHAIN_NODE_TYPE }),
				rule('allow-code', 'allow', { kind: 'name', value: CODE }),
			]);

			const after = applyProjectAccessChanges(
				projectOf([rule('deny-code', 'deny', { kind: 'name', value: CODE })]),
				instance,
				[{ type: CODE, access: 'allow' }],
				nodeResolvers(),
			);

			expect(after).toEqual([]);
			expect(composedOf(instance, after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('allow');
		});

		it('inherit of Code keeps the project Code rule that decides only Code Tool', () => {
			const instance = scopeOf([]);
			const before = [
				rule('deny-base', 'deny', { kind: 'package', value: 'n8n-nodes-base' }),
				rule('deny-code', 'deny', { kind: 'name', value: CODE }),
			];

			const after = applyProjectAccessChanges(
				projectOf(before),
				instance,
				[{ type: CODE, access: 'inherit' }],
				nodeResolvers(),
			);

			expect(composedOf(instance, after, CODE)).toBe('deny');
			expect(composedOf(instance, after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('deny');
		});

		it('inherit of Code keeps Code Tool with Code when a LangChain package rule is after the Code rule', () => {
			const instance = scopeOf([]);
			// The Code rule decides Code Tool. Without it, the package rule decides Code Tool.
			const before = [
				rule('allow-code', 'allow', { kind: 'name', value: CODE }),
				rule('deny-langchain', 'deny', { kind: 'package', value: '@n8n/n8n-nodes-langchain' }),
			];

			const after = applyProjectAccessChanges(
				projectOf(before),
				instance,
				[{ type: CODE, access: 'inherit' }],
				nodeResolvers(),
			);

			expect(composedOf(instance, after, CODE)).toBe('allow');
			expect(composedOf(instance, after, CODE_TOOL_LANGCHAIN_NODE_TYPE)).toBe('allow');
		});
	});

	describe('credential extends rules', () => {
		const instance = scopeOf([
			rule('delegate-oauth2', 'delegate', { kind: 'extends', value: 'oAuth2Api' }),
		]);
		const before = [rule('allow-google', 'allow', { kind: 'extends', value: 'googleOAuth2Api' })];
		const credentialComposed = (rules: readonly PolicyRule[], name: string) =>
			composedOf(instance, rules, name, credentialPolicedType, credentialPackageResolver);

		it('allow adds no rule when an extends rule of the project allows the type', () => {
			const after = applyProjectAccessChanges(
				projectOf(before),
				instance,
				[{ type: 'googleSheetsOAuth2Api', access: 'allow' }],
				credentialResolvers(),
			);

			expect(after).toEqual(before);
		});

		it('allow adds a name rule for a type that the extends rule does not cover', () => {
			const after = applyProjectAccessChanges(
				projectOf(before),
				instance,
				[{ type: 'oAuth2Api', access: 'allow' }],
				credentialResolvers(),
			);

			expect(after).toEqual([
				...before,
				rule('new-1', 'allow', { kind: 'name', value: 'oAuth2Api' }),
			]);
			expect(credentialComposed(after, 'oAuth2Api')).toBe('allow');
		});

		it('deny places a name rule before the extends rule and keeps the siblings allowed', () => {
			const after = applyProjectAccessChanges(
				projectOf(before),
				instance,
				[{ type: 'googleSheetsOAuth2Api', access: 'deny' }],
				credentialResolvers(),
			);

			expect(after.map((r) => r.id)).toEqual(['new-1', 'allow-google']);
			expect(credentialComposed(after, 'googleSheetsOAuth2Api')).toBe('deny');
			expect(credentialComposed(after, 'googleOAuth2Api')).toBe('allow');
		});
	});
});
