import type { ProjectTypeAccess } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { accessOptionsOf, isLockedByInstance, setByOf } from './typeAccessSetBy';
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
		['a type the instance allows', 'deny', 'project', type('allow', 'instance')],
		['a type the instance allows', 'allow', 'instance', type('allow', 'instance')],
		['a delegated type', 'allow', 'project', restrictedByDefault],
		['a delegated type', 'deny', 'instance', allowedByProject('allow-slack')],
	] as const)(
		'shows a pick for %s that the server has not confirmed: %s as set by %s',
		(_label, picked, setBy, access) => {
			expect(setByOf(access, picked)).toBe(setBy);
		},
	);
});
