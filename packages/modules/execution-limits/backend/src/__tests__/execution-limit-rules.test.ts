import {
	findDuplicateProjectIds,
	diffProjectLimits,
	findProjectLimitsAboveInstanceLimit,
	diffLimitSettings,
	findRemovedAssignments,
	isAboveInstanceLimit,
	isDefaultProjectLimitAboveInstanceLimit,
	isLowerLimit,
	isSamePolicy,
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
		[101, 'month', 100, 'month', true],
		[100, 'month', 100, 'month', false],
		[null, 'month', 100, 'month', false],
		[101, 'month', null, 'month', false],
		[101, 'day', 100, 'week', true],
		[101, 'day', 100, 'month', true],
		[101, 'week', 100, 'month', false],
		[101, 'month', 100, 'day', false],
		[101, 'week', 100, 'day', false],
	] as const)(
		'with %s each %s and an instance limit of %s each %s returns %s',
		(maxExecutions, periodUnit, instanceMaxExecutions, instancePeriodUnit, expected) => {
			const settings = {
				periodUnit: instancePeriodUnit,
				instanceMaxExecutions,
				defaultProjectMaxExecutions: null,
			};

			expect(isAboveInstanceLimit({ periodUnit, maxExecutions }, settings)).toBe(expected);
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
			{ projectId: null, field: 'periodUnit', oldValue: 'month', newValue: 'week' },
			{ projectId: null, field: 'instanceMaxExecutions', oldValue: 100, newValue: null },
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
			{ projectId: 'set', field: 'projectMaxExecutions', oldValue: null, newValue: 20 },
			{ projectId: 'changed', field: 'projectMaxExecutions', oldValue: 10, newValue: 20 },
			{ projectId: 'removed', field: 'projectMaxExecutions', oldValue: 10, newValue: null },
		]);
	});
});

describe('isSamePolicy', () => {
	const free = { name: 'Free', periodUnit: 'month' as const, maxExecutions: 10 as number | null };

	it('returns true when the name, the period and the maximum stay the same', () => {
		expect(isSamePolicy(free, { ...free })).toBe(true);
	});

	it.each([
		['a new name', { ...free, name: 'Paid' }],
		['a new period', { ...free, periodUnit: 'week' as const }],
		['no maximum', { ...free, maxExecutions: null }],
	])('returns false for %s', (_, other) => {
		expect(isSamePolicy(free, other)).toBe(false);
	});
});

describe('findRemovedAssignments', () => {
	const row = (projectId: string, policyId: string, maxExecutions = 1): ProjectPolicy => ({
		projectId,
		policyId,
		name: policyId,
		periodUnit: 'month',
		maxExecutions,
	});

	it('returns the assignments that are not in after, also when their values changed', () => {
		const before = [row('a', 'own'), row('a', 'kept'), row('b', 'own')];
		const after = [row('a', 'kept', 5), row('b', 'new')];

		expect(findRemovedAssignments(before, after)).toEqual([row('a', 'own'), row('b', 'own')]);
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
