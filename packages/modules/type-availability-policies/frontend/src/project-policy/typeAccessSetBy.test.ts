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
		expect(projectChangeOf(type('allow', 'instance'), picked, [])).toBe(change);
	});

	it('adds an allow rule to lift a type restricted by default', () => {
		expect(projectChangeOf(restrictedByDefault, 'allow', [])).toBe('allow');
	});

	it('removes the allow rule that names the type to restrict it by default again', () => {
		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', [nameRule])).toBe('inherit');
	});

	it('restricts by name a type that a broader project rule allows', () => {
		expect(projectChangeOf(allowedByProject('allow-base'), 'deny', [packageRule])).toBe('deny');
	});

	it('restricts by name a type that the project also allows through a broader rule', () => {
		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', [nameRule, packageRule])).toBe(
			'deny',
		);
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

		expect(projectChangeOf(tool, 'deny', rules)).toBe('deny');
	});

	it('removes the allow rule that names the type when the other rules cannot match it', () => {
		const otherRules: PolicyRule[] = [
			nameRule,
			{ id: 'allow-github', action: 'allow', selector: { kind: 'name', value: 'githubApi' } },
			{ ...packageRule, id: 'deny-base', action: 'deny' },
		];

		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', otherRules)).toBe('inherit');
	});

	it.each([
		['the rules did not load', undefined],
		['the rule that allows it is gone', []],
	])('restricts by name a type allowed by a project rule when %s', (_label, rules) => {
		expect(projectChangeOf(allowedByProject('allow-slack'), 'deny', rules)).toBe('deny');
	});

	it('removes the restriction of the project for a delegated type it restricts', () => {
		expect(projectChangeOf(restrictedByProject, 'deny', [])).toBe('inherit');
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
