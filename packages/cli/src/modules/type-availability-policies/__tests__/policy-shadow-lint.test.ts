import {
	CODE_NODE_TYPE,
	CODE_TOOL_LANGCHAIN_NODE_TYPE,
	EXECUTE_WORKFLOW_NODE_TYPE,
} from 'n8n-workflow';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { NodeTypes } from '@/node-types';

import { NODE_TYPES_KIND } from '../constants';
import { policedTypeFor } from '../package-resolver';
import { lintRulesForShadowing } from '../policy-shadow-lint';
import type { PolicyRule } from '../policy-rule.types';

type RuleOverrides = Partial<PolicyRule> & Pick<PolicyRule, 'id' | 'selector'>;

const rule = (overrides: RuleOverrides): PolicyRule => ({
	action: 'allow',
	...overrides,
});

/** Stands in for `NodeTypes.resolveBaseName`: `gmailTool` is a synthetic variant of `gmail`. */
const nodeTypes = {
	resolveBaseName: (name: string) =>
		name === 'n8n-nodes-base.gmailTool'
			? { baseName: 'n8n-nodes-base.gmail', isSyntheticTool: true }
			: { baseName: name, isSyntheticTool: false },
} as unknown as NodeTypes;
const policedType = policedTypeFor(NODE_TYPES_KIND, nodeTypes, {} as LoadNodesAndCredentials);

describe('lintRulesForShadowing', () => {
	it('flags a later name rule shadowed by an earlier package rule for the same package', () => {
		const rules = [
			rule({ id: 'allow-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({
				id: 'deny-slack',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
			}),
		];

		expect(lintRulesForShadowing(rules)).toEqual([
			{ kind: 'shadowed', ruleId: 'deny-slack', shadowedByRuleId: 'allow-package' },
		]);
	});

	it.each([CODE_NODE_TYPE, EXECUTE_WORKFLOW_NODE_TYPE])(
		'does not flag a name rule for %s after a package rule that misses the tool node that follows it',
		(baseNode) => {
			// The tool node is in `@n8n/n8n-nodes-langchain`, so only the name rule decides it.
			const rules = [
				rule({ id: 'allow-base-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
				rule({ id: 'deny-base', action: 'deny', selector: { kind: 'name', value: baseNode } }),
			];

			expect(lintRulesForShadowing(rules, undefined, policedType)).toEqual([]);
		},
	);

	it('flags a name rule for a node after package rules that cover it and the tool node that follows it', () => {
		const rules = [
			rule({ id: 'allow-base-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({
				id: 'allow-langchain-package',
				selector: { kind: 'package', value: '@n8n/n8n-nodes-langchain' },
			}),
			rule({ id: 'deny-code', action: 'deny', selector: { kind: 'name', value: CODE_NODE_TYPE } }),
		];

		expect(lintRulesForShadowing(rules, undefined, policedType)).toEqual([
			{ kind: 'shadowed', ruleId: 'deny-code', shadowedByRuleId: 'allow-base-package' },
		]);
	});

	it.each([
		[
			'different packages',
			{ kind: 'package', value: 'n8n-nodes-base' } as const,
			{ kind: 'package', value: 'n8n-nodes-other' } as const,
		],
		[
			'different type names',
			{ kind: 'name', value: 'n8n-nodes-base.slack' } as const,
			{ kind: 'name', value: 'n8n-nodes-base.gmail' } as const,
		],
		[
			'a name rule followed by an unrelated package rule',
			{ kind: 'name', value: 'n8n-nodes-base.slack' } as const,
			{ kind: 'package', value: 'n8n-nodes-other' } as const,
		],
	])('does not flag disjoint selectors (%s)', (_description, earlierSelector, laterSelector) => {
		const rules = [
			rule({ id: 'earlier', selector: earlierSelector }),
			rule({ id: 'later', selector: laterSelector }),
		];

		expect(lintRulesForShadowing(rules)).toEqual([]);
	});

	it.each([
		['a synthetic tool variant', 'n8n-nodes-base.gmail', 'n8n-nodes-base.gmailTool'],
		['a tool node that follows a base node', CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE],
	])(
		'flags a name rule for %s placed after the rule for its base node',
		(_description, baseNode, toolNode) => {
			const rules = [
				rule({ id: 'allow-base', selector: { kind: 'name', value: baseNode } }),
				rule({ id: 'deny-tool', action: 'deny', selector: { kind: 'name', value: toolNode } }),
			];

			expect(lintRulesForShadowing(rules, undefined, policedType)).toEqual([
				{ kind: 'shadowed', ruleId: 'deny-tool', shadowedByRuleId: 'allow-base' },
			]);
		},
	);

	it('does not flag a base node rule placed after the rule for its synthetic tool variant', () => {
		// The base rule still matches the base node itself, which the variant rule never does.
		const rules = [
			rule({
				id: 'deny-gmail-tool',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.gmailTool' },
			}),
			rule({ id: 'allow-gmail', selector: { kind: 'name', value: 'n8n-nodes-base.gmail' } }),
		];

		expect(lintRulesForShadowing(rules, undefined, policedType)).toEqual([]);
	});

	it('does not flag a name rule followed by a package rule for its own package', () => {
		// A single type can never cover a whole package, so this direction never shadows.
		const rules = [
			rule({ id: 'earlier', selector: { kind: 'name', value: 'n8n-nodes-base.slack' } }),
			rule({ id: 'later', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
		];

		expect(lintRulesForShadowing(rules)).toEqual([]);
	});

	it('flags identical selectors as shadowing even when the actions differ', () => {
		const rules = [
			rule({
				id: 'allow-slack',
				action: 'allow',
				selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
			}),
			rule({
				id: 'deny-slack',
				action: 'deny',
				selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
			}),
		];

		expect(lintRulesForShadowing(rules)).toEqual([
			{ kind: 'shadowed', ruleId: 'deny-slack', shadowedByRuleId: 'allow-slack' },
		]);
	});

	it('reports the earliest shadowing rule when more than one earlier rule would match', () => {
		const rules = [
			rule({ id: 'first-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({ id: 'second-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({ id: 'later-name', selector: { kind: 'name', value: 'n8n-nodes-base.slack' } }),
		];

		expect(lintRulesForShadowing(rules)).toEqual([
			{ kind: 'shadowed', ruleId: 'second-package', shadowedByRuleId: 'first-package' },
			{ kind: 'shadowed', ruleId: 'later-name', shadowedByRuleId: 'first-package' },
		]);
	});

	it('flags a shadow via a custom resolver, for a type whose package is not part of its name', () => {
		// Stands in for the `credential-types` resolver: a credential type name (e.g.
		// `slackApi`) carries no package prefix, unlike a node type.
		const resolvePackage = (typeName: string) =>
			typeName === 'slackApi' ? 'n8n-nodes-base' : null;
		const rules = [
			rule({ id: 'allow-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({ id: 'deny-slack-api', action: 'deny', selector: { kind: 'name', value: 'slackApi' } }),
		];

		expect(lintRulesForShadowing(rules, resolvePackage)).toEqual([
			{ kind: 'shadowed', ruleId: 'deny-slack-api', shadowedByRuleId: 'allow-package' },
		]);
	});

	it('does not flag a name rule whose package the resolver cannot determine', () => {
		const resolvePackage = (typeName: string) =>
			typeName === 'slackApi' ? 'n8n-nodes-base' : null;
		const rules = [
			rule({ id: 'allow-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({ id: 'deny-other-api', action: 'deny', selector: { kind: 'name', value: 'otherApi' } }),
		];

		expect(lintRulesForShadowing(rules, resolvePackage)).toEqual([]);
	});

	it('picks the earlier of a name match and a package match, whichever ran first', () => {
		// A name selector shadowed by the same exact name earlier, and separately by an earlier
		// package rule for its package: whichever of the two occurred first should be reported.
		const nameFirst = [
			rule({ id: 'earlier-name', selector: { kind: 'name', value: 'n8n-nodes-base.slack' } }),
			rule({ id: 'later-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({ id: 'later-name', selector: { kind: 'name', value: 'n8n-nodes-base.slack' } }),
		];

		expect(lintRulesForShadowing(nameFirst)).toEqual([
			{ kind: 'shadowed', ruleId: 'later-name', shadowedByRuleId: 'earlier-name' },
		]);

		const packageFirst = [
			rule({ id: 'earlier-package', selector: { kind: 'package', value: 'n8n-nodes-base' } }),
			rule({ id: 'later-name-1', selector: { kind: 'name', value: 'n8n-nodes-base.slack' } }),
			rule({ id: 'later-name-2', selector: { kind: 'name', value: 'n8n-nodes-base.slack' } }),
		];

		expect(lintRulesForShadowing(packageFirst)).toEqual([
			{ kind: 'shadowed', ruleId: 'later-name-1', shadowedByRuleId: 'earlier-package' },
			{ kind: 'shadowed', ruleId: 'later-name-2', shadowedByRuleId: 'earlier-package' },
		]);
	});

	describe('extends selector', () => {
		/** `googleSheetsOAuth2Api` is built on `googleOAuth2Api`, which is built on `oAuth2Api`. */
		const credentialType = (name: string) => ({
			name,
			baseName: name,
			ancestors:
				{
					googleSheetsOAuth2Api: ['googleOAuth2Api', 'oAuth2Api'],
					googleOAuth2Api: ['oAuth2Api'],
				}[name] ?? [],
		});
		const lint = (rules: PolicyRule[]) => lintRulesForShadowing(rules, () => null, credentialType);
		const family = (id: string, value: string) =>
			rule({ id, selector: { kind: 'extends', value } });
		const name = (id: string, value: string) => rule({ id, selector: { kind: 'name', value } });

		it('flags a later name rule for a type built on an earlier family rule', () => {
			expect(
				lint([family('oauth2', 'oAuth2Api'), name('sheets', 'googleSheetsOAuth2Api')]),
			).toEqual([{ kind: 'shadowed', ruleId: 'sheets', shadowedByRuleId: 'oauth2' }]);
		});

		it('flags a later name rule for the family base itself', () => {
			expect(lint([family('oauth2', 'oAuth2Api'), name('generic', 'oAuth2Api')])).toEqual([
				{ kind: 'shadowed', ruleId: 'generic', shadowedByRuleId: 'oauth2' },
			]);
		});

		it('flags a later family rule nested inside an earlier one', () => {
			expect(lint([family('oauth2', 'oAuth2Api'), family('google', 'googleOAuth2Api')])).toEqual([
				{ kind: 'shadowed', ruleId: 'google', shadowedByRuleId: 'oauth2' },
			]);
		});

		it('does not flag a family rule after a name rule for its base, which matches one type only', () => {
			expect(lint([name('generic', 'oAuth2Api'), family('oauth2', 'oAuth2Api')])).toEqual([]);
		});

		it('does not flag a wider family rule after a narrower one', () => {
			expect(lint([family('google', 'googleOAuth2Api'), family('oauth2', 'oAuth2Api')])).toEqual(
				[],
			);
		});

		it('does not flag a derived-type allow placed before the family rule', () => {
			expect(
				lint([name('sheets', 'googleSheetsOAuth2Api'), family('oauth2', 'oAuth2Api')]),
			).toEqual([]);
		});
	});

	it('returns no warnings for an empty or single-rule list', () => {
		expect(lintRulesForShadowing([])).toEqual([]);
		expect(
			lintRulesForShadowing([
				rule({ id: 'only', selector: { kind: 'name', value: 'n8n-nodes-base.slack' } }),
			]),
		).toEqual([]);
	});
});
