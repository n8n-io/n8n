import type { PolicyRule, ProjectTypeAccess } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { accessOptionsOf, isLockedByInstance, projectChangeOf, setByOf } from './typeAccessSetBy';
import { OPT_IN_ACCESS_OPTIONS, PROJECT_ACCESS_OPTIONS } from '../policy-access/accessOptions';

const type = (
	access: ProjectTypeAccess['access'],
	scope: ProjectTypeAccess['scope'],
	{
		instanceAccess = access === 'deny' && scope === 'instance' ? 'deny' : 'allow',
		optInAvailable = false,
		matchedRuleId = null,
	}: Partial<Pick<ProjectTypeAccess, 'instanceAccess' | 'optInAvailable' | 'matchedRuleId'>> = {},
): ProjectTypeAccess => ({
	name: 'slackApi',
	access,
	scope,
	matchedRuleId,
	optInAvailable,
	instanceAccess,
	blockedAllow: false,
});

// A type that the instance leaves to projects, as the server reports it in each state.
const restrictedByDefault = type('deny', 'instance', {
	instanceAccess: 'delegate',
	optInAvailable: true,
	matchedRuleId: 'delegate-slack',
});
const allowedByProject = (matchedRuleId: string) =>
	type('allow', 'project', { instanceAccess: 'delegate', matchedRuleId });
const restrictedByProject = type('deny', 'project', {
	instanceAccess: 'delegate',
	optInAvailable: true,
	matchedRuleId: 'deny-slack',
});

const nameRule: PolicyRule = {
	id: 'allow-slack',
	action: 'allow',
	selector: { kind: 'name', value: 'slackApi' },
};
const packageRule: PolicyRule = {
	id: 'allow-base',
	action: 'allow',
	selector: { kind: 'package', value: 'n8n-nodes-base' },
};

describe('isLockedByInstance', () => {
	it.each([
		['an instance restriction', type('deny', 'instance'), true],
		['a type that the instance leaves to projects', restrictedByDefault, false],
		['a project restriction', type('deny', 'project'), false],
		['an allowed type', type('allow', 'instance'), false],
		['a type that the project allows', type('allow', 'project'), false],
	])('is %s: %s', (_label, access, locked) => {
		expect(isLockedByInstance(access)).toBe(locked);
	});
});

describe('accessOptionsOf', () => {
	it.each([
		['an allowed type', type('allow', 'instance'), PROJECT_ACCESS_OPTIONS],
		['a type restricted by default', restrictedByDefault, OPT_IN_ACCESS_OPTIONS],
		[
			'a delegated type that the project allows',
			allowedByProject('allow-slack'),
			OPT_IN_ACCESS_OPTIONS,
		],
		['a delegated type that a project rule restricts', restrictedByProject, PROJECT_ACCESS_OPTIONS],
	])('offers %s its options', (_label, access, options) => {
		expect(accessOptionsOf(access)).toBe(options);
	});
});

describe('projectChangeOf', () => {
	it.each([
		['allow', 'inherit'],
		['deny', 'deny'],
	] as const)('removes or adds a rule for a type the instance allows: %s', (picked, change) => {
		expect(projectChangeOf(type('allow', 'instance'), picked, 'credential', [])).toBe(change);
	});

	it('adds an allow rule to lift a type restricted by default', () => {
		expect(projectChangeOf(restrictedByDefault, 'allow', 'credential', [])).toBe('allow');
	});

	it('removes the allow rule that names the type to restrict it by default again', () => {
		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', 'credential', [nameRule])).toBe(
			'inherit',
		);
	});

	it('restricts by name a type that a broader project rule allows', () => {
		expect(
			projectChangeOf(allowedByProject('allow-base'), 'deny', 'credential', [packageRule]),
		).toBe('deny');
	});

	it('restricts by name a type that the project also allows through a broader rule', () => {
		expect(
			projectChangeOf(allowedByProject('allow-slack'), 'deny', 'credential', [
				nameRule,
				packageRule,
			]),
		).toBe('deny');
	});

	it('restricts by name a tool that the project also allows through its base node', () => {
		const tool = { ...allowedByProject('allow-gmail-tool'), name: 'n8n-nodes-base.gmailTool' };
		const rules: PolicyRule[] = [
			{
				id: 'allow-gmail-tool',
				action: 'allow',
				selector: { kind: 'name', value: 'n8n-nodes-base.gmailTool' },
			},
			{
				id: 'allow-gmail',
				action: 'allow',
				selector: { kind: 'name', value: 'n8n-nodes-base.gmail' },
			},
		];

		expect(projectChangeOf(tool, 'deny', 'node', rules)).toBe('deny');
	});

	it('removes the allow rule that names the type when the other rules cannot match it', () => {
		const otherRules: PolicyRule[] = [
			nameRule,
			{ id: 'allow-github', action: 'allow', selector: { kind: 'name', value: 'githubApi' } },
			{ ...packageRule, id: 'deny-base', action: 'deny' },
		];

		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', 'credential', otherRules)).toBe(
			'inherit',
		);
	});

	it.each([
		['restricts by name', 'n8n-nodes-base', 'deny'],
		['removes the rule that names it', '@n8n/n8n-nodes-langchain', 'inherit'],
	] as const)(
		'%s for a node type when a package rule of the project allows %s',
		(_label, pkg, change) => {
			const slack = { ...allowedByProject('allow-slack-node'), name: 'n8n-nodes-base.slack' };
			const rules: PolicyRule[] = [
				{
					id: 'allow-slack-node',
					action: 'allow',
					selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
				},
				{ ...packageRule, selector: { kind: 'package', value: pkg } },
			];

			expect(projectChangeOf(slack, 'deny', 'node', rules)).toBe(change);
		},
	);

	it.each([
		['a tool', 'n8n-nodes-base.gmailTool', 'n8n-nodes-base.gmail', 'deny'],
		['a human review tool', 'n8n-nodes-base.slackHitlTool', 'n8n-nodes-base.slack', 'deny'],
		['a tool', 'n8n-nodes-base.gmailTool', 'n8n-nodes-base.slack', 'inherit'],
		['a node', 'n8n-nodes-base.slack', 'n8n-nodes-base.slack', 'deny'],
	] as const)(
		'checks %s %s against another allow rule that names %s',
		(_label, name, otherName, change) => {
			const variant = { ...allowedByProject('allow-variant'), name };
			const rules: PolicyRule[] = [
				{ id: 'allow-variant', action: 'allow', selector: { kind: 'name', value: name } },
				{ id: 'allow-other', action: 'allow', selector: { kind: 'name', value: otherName } },
			];

			expect(projectChangeOf(variant, 'deny', 'node', rules)).toBe(change);
		},
	);

	it.each([
		['@n8n/n8n-nodes-langchain.agent', '@n8n/n8n-nodes-langchain', 'deny'],
		['n8n-nodes-base.gmailTool', 'n8n-nodes-base', 'deny'],
		['n8n-nodes-base.slack', 'n8n-nodes', 'inherit'],
	] as const)('checks node type %s against an allow rule for package %s', (name, pkg, change) => {
		const node = { ...allowedByProject('allow-node'), name };
		const rules: PolicyRule[] = [
			{ id: 'allow-node', action: 'allow', selector: { kind: 'name', value: name } },
			{ id: 'allow-package', action: 'allow', selector: { kind: 'package', value: pkg } },
		];

		expect(projectChangeOf(node, 'deny', 'node', rules)).toBe(change);
	});

	it('restricts by name a credential type when the project allows what it extends', () => {
		const rules: PolicyRule[] = [
			nameRule,
			{ id: 'allow-oauth', action: 'allow', selector: { kind: 'extends', value: 'oAuth2Api' } },
		];

		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', 'credential', rules)).toBe(
			'deny',
		);
	});

	it.each([
		['the rules did not load', undefined],
		['the rule that allows it is gone', []],
	])('restricts by name a type allowed by a project rule when %s', (_label, rules) => {
		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', 'credential', rules)).toBe(
			'deny',
		);
	});

	it('removes the restriction of the project for a delegated type it restricts', () => {
		expect(projectChangeOf(restrictedByProject, 'deny', 'credential', [])).toBe('inherit');
	});
});

describe('setByOf', () => {
	it.each([
		[type('allow', 'instance'), 'instance'],
		[type('deny', 'project'), 'project'],
		[type('allow', 'project'), 'project'],
		[type('deny', 'instance'), 'lockedByInstance'],
		[restrictedByDefault, 'instance'],
	] as const)('reads the server answer %o as %s', (access, setBy) => {
		expect(setByOf(access)).toBe(setBy);
	});

	it.each([
		['deny', 'project'],
		['allow', 'project'],
		['inherit', 'instance'],
	] as const)(
		'shows a %s change that the server has not confirmed as set by %s',
		(change, setBy) => {
			expect(setByOf(type('allow', 'instance'), change)).toBe(setBy);
		},
	);
});
