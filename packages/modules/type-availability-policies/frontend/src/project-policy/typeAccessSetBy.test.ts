import type { ProjectTypeAccess } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { isLockedByInstance, setByOf } from './typeAccessSetBy';

const type = (
	access: ProjectTypeAccess['access'],
	scope: ProjectTypeAccess['scope'],
	optInAvailable = false,
): ProjectTypeAccess => ({
	name: 'slackApi',
	access,
	scope,
	matchedRuleId: null,
	optInAvailable,
	blockedAllow: false,
});

describe('isLockedByInstance', () => {
	it.each([
		['an instance restriction', type('deny', 'instance'), true],
		[
			'an instance restriction that leaves opt-in open, as opt-in is not part of V1',
			type('deny', 'instance', true),
			true,
		],
		['a project restriction', type('deny', 'project'), false],
		['a project restriction that leaves opt-in open', type('deny', 'project', true), false],
		['an allowed type', type('allow', 'instance'), false],
		['a type that the project allows', type('allow', 'project'), false],
	])('is %s: %s', (_label, access, locked) => {
		expect(isLockedByInstance(access)).toBe(locked);
	});
});

describe('setByOf', () => {
	it.each([
		[type('allow', 'instance'), 'instance'],
		[type('deny', 'project'), 'project'],
		[type('allow', 'project'), 'project'],
		[type('deny', 'instance'), 'lockedByInstance'],
	] as const)('reads the server answer %o as %s', (access, setBy) => {
		expect(setByOf(access)).toBe(setBy);
	});

	it('shows a pick that the server has not confirmed as set by the project when it restricts', () => {
		expect(setByOf(type('allow', 'instance'), 'deny')).toBe('project');
	});

	it('shows a pick that allows again as set by the instance', () => {
		expect(setByOf(type('deny', 'project'), 'allow')).toBe('instance');
	});
});
