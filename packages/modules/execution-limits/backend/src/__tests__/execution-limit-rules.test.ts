import {
	findDuplicateProjectIds,
	diffProjectLimits,
	findProjectLimitsAboveInstanceLimit,
	diffLimitSettings,
	diffPolicy,
	diffProjectAssignments,
	diffScopeAssignments,
	isAboveInstanceLimit,
	isDefaultProjectLimitAboveInstanceLimit,
	isLowerLimit,
	resolveProjectPolicies,
} from '../execution-limit-rules';
import type { ProjectPolicy } from '../execution-limits.types';

describe('findDuplicateProjectIds', () => {
	it('returns each project that occurs more than one time, one time', () => {
		const limits = [
			{ projectId: 'a', maxExecutions: 1 },
			{ projectId: 'b', maxExecutions: 2 },
			{ projectId: 'a', maxExecutions: 3 },
			{ projectId: 'a', maxExecutions: 4 },
		];

		expect(findDuplicateProjectIds(limits)).toEqual(['a']);
	});

	it('returns nothing when each project occurs one time', () => {
		const limits = [
			{ projectId: 'a', maxExecutions: 1 },
			{ projectId: 'b', maxExecutions: 1 },
		];

		expect(findDuplicateProjectIds(limits)).toEqual([]);
	});
});

describe('findProjectLimitsAboveInstanceLimit', () => {
	const limits = [
		{ projectId: 'below', maxExecutions: 99 },
		{ projectId: 'equal', maxExecutions: 100 },
		{ projectId: 'above', maxExecutions: 101 },
	];

	it('returns only the projects with a limit higher than the instance limit', () => {
		expect(findProjectLimitsAboveInstanceLimit(limits, 100)).toEqual(['above']);
	});

	it('returns nothing when the instance has no limit', () => {
		expect(findProjectLimitsAboveInstanceLimit(limits, null)).toEqual([]);
	});
});

describe('isDefaultProjectLimitAboveInstanceLimit', () => {
	it.each([
		[100, 101, true],
		[100, 100, false],
		[null, 101, false],
		[100, null, false],
	])(
		'with instance limit %s and default %s returns %s',
		(instanceMaxExecutions, defaultProjectMaxExecutions, expected) => {
			const settings = {
				periodUnit: 'month' as const,
				instanceMaxExecutions,
				defaultProjectMaxExecutions,
			};

			expect(isDefaultProjectLimitAboveInstanceLimit(settings)).toBe(expected);
		},
	);
});

describe('isAboveInstanceLimit', () => {
	it.each([
		[101, 100, true],
		[100, 100, false],
		[null, 100, false],
		[101, null, false],
	])(
		'with maximum %s and instance limit %s returns %s',
		(maxExecutions, instanceLimit, expected) => {
			expect(isAboveInstanceLimit(maxExecutions, instanceLimit)).toBe(expected);
		},
	);
});

describe('diffLimitSettings', () => {
	const before = {
		periodUnit: 'month' as const,
		instanceMaxExecutions: 100,
		defaultProjectMaxExecutions: null,
	};
	const change = (field: string, oldValue: unknown, newValue: unknown) => ({
		entity: 'settings',
		field,
		projectId: null,
		policyId: null,
		oldValue,
		newValue,
	});

	it('returns one change for each setting with a new value', () => {
		const after = { ...before, periodUnit: 'week' as const, instanceMaxExecutions: null };

		expect(diffLimitSettings(before, after)).toEqual([
			change('periodUnit', 'month', 'week'),
			change('instanceMaxExecutions', 100, null),
		]);
	});

	it('returns nothing when no setting has a new value', () => {
		expect(diffLimitSettings(before, { ...before })).toEqual([]);
	});
});

describe('diffProjectLimits', () => {
	const change = (projectId: string, oldValue: number | null, newValue: number | null) => ({
		entity: 'project_execution_limit',
		field: 'projectMaxExecutions',
		projectId,
		policyId: null,
		oldValue,
		newValue,
	});

	it('returns the set, changed and removed limits and leaves out the equal ones', () => {
		const before = [
			{ projectId: 'changed', maxExecutions: 10 },
			{ projectId: 'equal', maxExecutions: 10 },
			{ projectId: 'removed', maxExecutions: 10 },
		];
		const after = [
			{ projectId: 'set', maxExecutions: 20 },
			{ projectId: 'changed', maxExecutions: 20 },
			{ projectId: 'equal', maxExecutions: 10 },
		];

		expect(diffProjectLimits(before, after)).toEqual([
			change('set', null, 20),
			change('changed', 10, 20),
			change('removed', 10, null),
		]);
	});
});

describe('diffPolicy', () => {
	const free = { name: 'Free', periodUnit: 'month' as const, maxExecutions: 10 as number | null };
	const change = (field: string, oldValue: unknown, newValue: unknown) => ({
		entity: 'execution_limit_policy',
		field,
		projectId: null,
		policyId: 'p1',
		oldValue,
		newValue,
	});

	it('returns one change for each column of a policy that is created', () => {
		expect(diffPolicy('p1', null, free)).toEqual([
			change('name', null, 'Free'),
			change('periodUnit', null, 'month'),
			change('maxExecutions', null, 10),
		]);
	});

	it('returns one change for each column of a policy that is deleted', () => {
		expect(diffPolicy('p1', free, null)).toEqual([
			change('name', 'Free', null),
			change('periodUnit', 'month', null),
			change('maxExecutions', 10, null),
		]);
	});

	it.each([
		['a new name', { ...free, name: 'Paid' }, change('name', 'Free', 'Paid')],
		[
			'a new period',
			{ ...free, periodUnit: 'week' as const },
			change('periodUnit', 'month', 'week'),
		],
		['a new maximum', { ...free, maxExecutions: 20 }, change('maxExecutions', 10, 20)],
		['no maximum', { ...free, maxExecutions: null }, change('maxExecutions', 10, null)],
	])('returns only the changed column for %s', (_, after, expected) => {
		expect(diffPolicy('p1', free, after)).toEqual([expected]);
	});

	it('returns nothing when the name, the period and the maximum stay the same', () => {
		expect(diffPolicy('p1', free, { ...free })).toEqual([]);
	});

	it('leaves out an empty column of a policy that is created', () => {
		const own = { name: null, periodUnit: 'month' as const, maxExecutions: null };

		expect(diffPolicy('p1', null, own)).toEqual([change('periodUnit', null, 'month')]);
	});
});

describe('diffProjectAssignments', () => {
	const row = (projectId: string, policyId: string, maxExecutions = 1): ProjectPolicy => ({
		projectId,
		policyId,
		name: policyId,
		periodUnit: 'month',
		maxExecutions,
	});
	const change = (projectId: string, policyId: string, kind: 'removed' | 'added') => ({
		entity: 'execution_limit_policy_assignment',
		field: 'policyId',
		projectId,
		policyId,
		oldValue: kind === 'removed' ? policyId : null,
		newValue: kind === 'added' ? policyId : null,
	});

	it('returns a removal for the old policy and an addition for the new one', () => {
		expect(diffProjectAssignments([row('a', 'A')], [row('a', 'B')])).toEqual([
			change('a', 'A', 'removed'),
			change('a', 'B', 'added'),
		]);
	});

	it('returns one change for each assignment that the write removes or adds', () => {
		const before = [row('a', 'own'), row('a', 'other'), row('b', 'kept')];
		const after = [row('b', 'kept'), row('c', 'new')];

		expect(diffProjectAssignments(before, after)).toEqual([
			change('a', 'own', 'removed'),
			change('a', 'other', 'removed'),
			change('c', 'new', 'added'),
		]);
	});

	it('returns nothing when the assignments stay the same', () => {
		expect(diffProjectAssignments([row('a', 'A')], [row('a', 'A', 5)])).toEqual([]);
	});
});

describe('diffScopeAssignments', () => {
	const change = (policyId: string, kind: 'removed' | 'added') => ({
		entity: 'execution_limit_policy_scope_assignment',
		field: 'scope',
		projectId: null,
		policyId,
		oldValue: kind === 'removed' ? 'newProjects' : null,
		newValue: kind === 'added' ? 'newProjects' : null,
	});

	it.each([
		[[], ['p1'], [change('p1', 'added')]],
		[['p1'], ['p2'], [change('p1', 'removed'), change('p2', 'added')]],
		[['p1', 'p2'], [], [change('p1', 'removed'), change('p2', 'removed')]],
		[['p1'], ['p1'], []],
	])('from %j to %j returns the removals, then the additions', (before, after, expected) => {
		expect(diffScopeAssignments('newProjects', before, after)).toEqual(expected);
	});
});

describe('resolveProjectPolicies', () => {
	const row = (
		projectId: string,
		policyId: string,
		maxExecutions: number | null,
	): ProjectPolicy => ({
		projectId,
		policyId,
		name: policyId,
		periodUnit: 'month',
		maxExecutions,
	});

	it('returns nothing for no rows', () => {
		expect(resolveProjectPolicies([])).toEqual({
			byProject: new Map(),
			projectsWithSeveralPolicies: [],
		});
	});

	it('keeps the lowest maximum of each project, in any row order', () => {
		const rows = [
			row('a', 'mid', 50),
			row('a', 'low', 5),
			row('a', 'high', 500),
			row('b', 'only', 10),
		];

		const { byProject, projectsWithSeveralPolicies } = resolveProjectPolicies(rows);

		expect(byProject.get('a')).toEqual(rows[1]);
		expect(byProject.get('b')).toEqual(rows[3]);
		expect(projectsWithSeveralPolicies).toEqual(['a']);
	});

	it('keeps the lowest policy id between two policies with the same maximum', () => {
		const rows = [row('a', 'p2', 5), row('a', 'p1', 5)];

		expect(resolveProjectPolicies(rows).byProject.get('a')).toEqual(rows[1]);
	});

	it('prefers any maximum to a policy with no maximum', () => {
		const rows = [row('a', 'p1', null), row('a', 'p2', 500)];

		expect(resolveProjectPolicies(rows).byProject.get('a')).toEqual(rows[1]);
	});
});

describe('isLowerLimit', () => {
	it.each([
		['a smaller maximum', 5, 10, true],
		['a larger maximum', 10, 5, false],
		['a maximum against no maximum', 5, null, true],
		['no maximum against a maximum', null, 5, false],
	] as const)('returns %s', (_, a, b, expected) => {
		expect(
			isLowerLimit({ policyId: 'a', maxExecutions: a }, { policyId: 'b', maxExecutions: b }),
		).toBe(expected);
	});

	it('uses the lowest policy id when both maximums are equal or empty', () => {
		expect(
			isLowerLimit({ policyId: 'a', maxExecutions: null }, { policyId: 'b', maxExecutions: null }),
		).toBe(true);
		expect(
			isLowerLimit({ policyId: 'b', maxExecutions: 5 }, { policyId: 'a', maxExecutions: 5 }),
		).toBe(false);
	});
});
