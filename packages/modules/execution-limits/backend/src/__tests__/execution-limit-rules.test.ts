import {
	findDuplicateProjectIds,
	diffProjectLimits,
	findProjectLimitsAboveInstanceLimit,
	diffLimitSettings,
	diffNewProjectsPolicy,
	diffPolicy,
	diffProjectPolicies,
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

	it('returns one change for each setting with a new value', () => {
		const after = { ...before, periodUnit: 'week' as const, instanceMaxExecutions: null };

		expect(diffLimitSettings(before, after)).toEqual([
			{ projectId: null, policyId: null, field: 'periodUnit', oldValue: 'month', newValue: 'week' },
			{
				projectId: null,
				policyId: null,
				field: 'instanceMaxExecutions',
				oldValue: 100,
				newValue: null,
			},
		]);
	});

	it('returns nothing when no setting has a new value', () => {
		expect(diffLimitSettings(before, { ...before })).toEqual([]);
	});
});

describe('diffProjectLimits', () => {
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
			{
				projectId: 'set',
				policyId: null,
				field: 'projectMaxExecutions',
				oldValue: null,
				newValue: 20,
			},
			{
				projectId: 'changed',
				policyId: null,
				field: 'projectMaxExecutions',
				oldValue: 10,
				newValue: 20,
			},
			{
				projectId: 'removed',
				policyId: null,
				field: 'projectMaxExecutions',
				oldValue: 10,
				newValue: null,
			},
		]);
	});
});

describe('diffPolicy', () => {
	const free = { name: 'Free', periodUnit: 'month' as const, maxExecutions: 10 as number | null };

	it('returns the new values for a policy that is created', () => {
		expect(diffPolicy('p1', null, free)).toEqual([
			{ projectId: null, policyId: 'p1', field: 'policy', oldValue: null, newValue: free },
		]);
	});

	it('returns the old values for a policy that is deleted', () => {
		expect(diffPolicy('p1', free, null)).toEqual([
			{ projectId: null, policyId: 'p1', field: 'policy', oldValue: free, newValue: null },
		]);
	});

	it.each([
		['a new name', { ...free, name: 'Paid' }],
		['a new period', { ...free, periodUnit: 'week' as const }],
		['a new maximum', { ...free, maxExecutions: 20 }],
		['no maximum', { ...free, maxExecutions: null }],
	])('returns one change for %s', (_, after) => {
		expect(diffPolicy('p1', free, after)).toEqual([
			{ projectId: null, policyId: 'p1', field: 'policy', oldValue: free, newValue: after },
		]);
	});

	it('returns nothing when the name, the period and the maximum stay the same', () => {
		expect(diffPolicy('p1', free, { ...free })).toEqual([]);
	});

	it('leaves other keys of the policy out of the values', () => {
		const withId = { id: 'p1', ...free };

		expect(diffPolicy('p1', null, withId)[0].newValue).toEqual(free);
	});

	it('records the own limits of a project with no name', () => {
		const own = { ...free, name: null };

		expect(diffPolicy('p1', null, own)[0].newValue).toEqual(own);
	});
});

describe('diffProjectPolicies', () => {
	const row = (projectId: string, policyId: string, maxExecutions = 1): ProjectPolicy => ({
		projectId,
		policyId,
		name: policyId,
		periodUnit: 'month',
		maxExecutions,
	});
	const change = (projectId: string, oldValue: string | null, newValue: string | null) => ({
		projectId,
		policyId: newValue ?? oldValue,
		field: 'projectPolicy',
		oldValue,
		newValue,
	});

	it('returns one change for each project that gets a policy, with the old policy id', () => {
		const before = [row('changed', 'old'), row('same', 'new')];
		const after = [row('set', 'new'), row('changed', 'new'), row('same', 'new')];

		expect(diffProjectPolicies(['set', 'changed', 'same'], before, after)).toEqual([
			change('set', null, 'new'),
			change('changed', 'old', 'new'),
		]);
	});

	it('names the removed policy on a removal and leaves out a project with no policy', () => {
		expect(diffProjectPolicies(['limited', 'free'], [row('limited', 'old')], [])).toEqual([
			change('limited', 'old', null),
		]);
	});

	it('returns one change for a project that occurs two times', () => {
		expect(diffProjectPolicies(['a', 'a'], [], [row('a', 'new')])).toHaveLength(1);
	});

	it('returns one more change for each other assignment that the project loses', () => {
		const before = [row('a', 'applied', 1), row('a', 'other', 5)];

		expect(diffProjectPolicies(['a'], before, [])).toEqual([
			change('a', 'applied', null),
			change('a', 'other', null),
		]);
	});

	it('records the other assignment when the applied policy stays', () => {
		const before = [row('a', 'applied', 1), row('a', 'other', 5)];

		expect(diffProjectPolicies(['a'], before, [row('a', 'applied', 1)])).toEqual([
			change('a', 'other', null),
		]);
	});

	it('leaves out an assignment that stays and is not the applied policy', () => {
		const before = [row('a', 'own', 1), row('a', 'named', 5), row('a', 'kept', 9)];
		const after = [row('a', 'named', 5), row('a', 'kept', 9)];

		expect(diffProjectPolicies(['a'], before, after)).toEqual([change('a', 'own', 'named')]);
	});
});

describe('diffNewProjectsPolicy', () => {
	it.each([
		[null, 'p1', 'p1'],
		['p1', 'p2', 'p2'],
		['p1', null, 'p1'],
	])('from %s to %s returns one change with policy id %s', (oldPolicyId, newPolicyId, policyId) => {
		expect(diffNewProjectsPolicy(oldPolicyId, newPolicyId)).toEqual([
			{
				projectId: null,
				policyId,
				field: 'newProjectsPolicy',
				oldValue: oldPolicyId,
				newValue: newPolicyId,
			},
		]);
	});

	it.each([[null], ['p1']])('returns nothing when the policy stays %s', (policyId) => {
		expect(diffNewProjectsPolicy(policyId, policyId)).toEqual([]);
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
