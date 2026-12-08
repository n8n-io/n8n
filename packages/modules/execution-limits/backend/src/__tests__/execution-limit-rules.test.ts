import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';

import type { ExecutionLimitPolicyScope } from '../execution-limit-policy-scope-assignment.entity';
import type { ExecutionLimitChange } from '../execution-limits.types';
import {
	diffLimitSettings,
	diffPolicy,
	diffProjectAssignments,
	diffScopeAssignment,
	instanceLimitsFrom,
	isAboveInstanceLimit,
	isSamePolicy,
	isStricterPolicy,
	resolveProjectPolicies,
} from '../execution-limit-rules';
import type { PolicyAssignmentRow } from '../execution-limit-assignment.repository';

describe('instanceLimitsFrom', () => {
	it('reads the period and the maximum of the instance from the settings', () => {
		expect(
			instanceLimitsFrom({
				periodUnit: 'week',
				instanceMaxExecutions: 100,
			}),
		).toEqual({ periodUnit: 'week', maxExecutions: 100 });
	});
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
			const instance = { periodUnit: instancePeriodUnit, maxExecutions: instanceMaxExecutions };

			expect(isAboveInstanceLimit({ periodUnit, maxExecutions }, instance)).toBe(expected);
		},
	);
});

describe('diffLimitSettings', () => {
	const before = {
		periodUnit: 'month' as const,
		instanceMaxExecutions: 100,
	};

	it('returns one change for each setting with a new value', () => {
		const after = { ...before, periodUnit: 'week' as const, instanceMaxExecutions: null };

		expect(diffLimitSettings(before, after)).toEqual([
			{
				entity: 'settings',
				projectId: null,
				policyId: null,
				field: 'periodUnit',
				oldValue: 'month',
				newValue: 'week',
			},
			{
				entity: 'settings',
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

	// The typecheck is the test: the line below must not compile.
	it('does not type a field on a table that has no such column', () => {
		// @ts-expect-error A policy has no scope column.
		const change: ExecutionLimitChange = {
			entity: 'execution_limit_policy',
			projectId: null,
			policyId: 'policy-1',
			field: 'scope',
			oldValue: null,
			newValue: null,
		};

		expect(change.entity).toBe('execution_limit_policy');
	});
});

const policyChange = (
	policyId: string,
	field: 'name' | 'periodUnit' | 'maxExecutions',
	oldValue: string | number | null,
	newValue: string | number | null,
) => ({
	entity: 'execution_limit_policy',
	projectId: null,
	policyId,
	field,
	oldValue,
	newValue,
});

const assignmentChange = (
	projectId: string,
	policyId: string,
	oldValue: string | null,
	newValue: string | null,
) => ({
	entity: 'execution_limit_policy_assignment',
	projectId,
	policyId,
	field: 'policyId',
	oldValue,
	newValue,
});

describe('diffPolicy', () => {
	const free = { name: 'Free', periodUnit: 'month' as const, maxExecutions: 10 as number | null };

	it('returns a row for the name, the period and the maximum of a new policy', () => {
		expect(diffPolicy('p1', null, free)).toEqual([
			policyChange('p1', 'name', null, 'Free'),
			policyChange('p1', 'periodUnit', null, 'month'),
			policyChange('p1', 'maxExecutions', null, 10),
		]);
	});

	it('returns no row for the maximum of a new policy that has none', () => {
		expect(diffPolicy('p1', null, { ...free, maxExecutions: null })).toEqual([
			policyChange('p1', 'name', null, 'Free'),
			policyChange('p1', 'periodUnit', null, 'month'),
		]);
	});

	it('returns no row for the name of a new policy that has none', () => {
		expect(diffPolicy('p1', null, { ...free, name: null })).toEqual([
			policyChange('p1', 'periodUnit', null, 'month'),
			policyChange('p1', 'maxExecutions', null, 10),
		]);
	});

	it('returns one row for the one column that changed', () => {
		expect(diffPolicy('p1', free, { ...free, maxExecutions: 20 })).toEqual([
			policyChange('p1', 'maxExecutions', 10, 20),
		]);
	});

	it('returns a row for a maximum that is removed', () => {
		expect(diffPolicy('p1', free, { ...free, maxExecutions: null })).toEqual([
			policyChange('p1', 'maxExecutions', 10, null),
		]);
	});

	it('returns nothing when no column changed', () => {
		expect(diffPolicy('p1', free, { ...free })).toEqual([]);
	});

	it('returns a row for each column of a deleted policy, with no new value', () => {
		expect(diffPolicy('p1', free, null)).toEqual([
			policyChange('p1', 'name', 'Free', null),
			policyChange('p1', 'periodUnit', 'month', null),
			policyChange('p1', 'maxExecutions', 10, null),
		]);
	});
});

describe('diffProjectAssignments', () => {
	const row = (
		projectId: string,
		policyId: string,
		name: string | null,
		periodUnit: ExecutionLimitPeriodUnit = 'month',
		maxExecutions: number | null = 10,
	): PolicyAssignmentRow => ({ projectId, policyId, name, periodUnit, maxExecutions });
	const shared = (projectId: string, policyId: string) => row(projectId, policyId, policyId);
	const own = (
		projectId: string,
		policyId: string,
		periodUnit: ExecutionLimitPeriodUnit = 'week',
		maxExecutions: number | null = 5,
	) => row(projectId, policyId, null, periodUnit, maxExecutions);

	it('returns an added row for a project that gets its first policy', () => {
		expect(diffProjectAssignments([], [shared('proj', 'A')])).toEqual([
			assignmentChange('proj', 'A', null, 'A'),
		]);
	});

	it('returns the removed policy, then the added policy', () => {
		expect(diffProjectAssignments([shared('proj', 'A')], [shared('proj', 'B')])).toEqual([
			assignmentChange('proj', 'A', 'A', null),
			assignmentChange('proj', 'B', null, 'B'),
		]);
	});

	it('returns the columns of the own limits that go away, between the removal and the addition', () => {
		expect(diffProjectAssignments([own('proj', 'X')], [shared('proj', 'A')])).toEqual([
			assignmentChange('proj', 'X', 'X', null),
			policyChange('X', 'periodUnit', 'week', null),
			policyChange('X', 'maxExecutions', 5, null),
			assignmentChange('proj', 'A', null, 'A'),
		]);
	});

	it('returns the columns of new own limits, between the removal and the addition', () => {
		expect(diffProjectAssignments([shared('proj', 'A')], [own('proj', 'X')])).toEqual([
			assignmentChange('proj', 'A', 'A', null),
			policyChange('X', 'periodUnit', null, 'week'),
			policyChange('X', 'maxExecutions', null, 5),
			assignmentChange('proj', 'X', null, 'X'),
		]);
	});

	it('returns only the changed columns of own limits that change in place', () => {
		expect(diffProjectAssignments([own('proj', 'X')], [own('proj', 'X', 'week', 10)])).toEqual([
			policyChange('X', 'maxExecutions', 5, 10),
		]);
	});

	it('returns a removed row for each project that loses the policy', () => {
		const before = [shared('p1', 'A'), shared('p2', 'A'), shared('p3', 'B')];
		const after = [shared('p3', 'B')];

		expect(diffProjectAssignments(before, after)).toEqual([
			assignmentChange('p1', 'A', 'A', null),
			assignmentChange('p2', 'A', 'A', null),
		]);
	});

	it('returns nothing for two equal lists', () => {
		const rows = [shared('p1', 'A'), own('p2', 'X')];

		expect(diffProjectAssignments(rows, [...rows])).toEqual([]);
	});

	it('returns nothing for two empty lists', () => {
		expect(diffProjectAssignments([], [])).toEqual([]);
	});
});

describe('diffScopeAssignment', () => {
	const scopeChange = (
		policyId: string,
		oldValue: ExecutionLimitPolicyScope | null,
		newValue: ExecutionLimitPolicyScope | null,
	) => ({
		entity: 'execution_limit_policy_scope_assignment',
		projectId: null,
		policyId,
		field: 'scope',
		oldValue,
		newValue,
	});

	it('returns an added row for a scope that gets a policy', () => {
		expect(diffScopeAssignment('newProjects', null, 'A')).toEqual([
			scopeChange('A', null, 'newProjects'),
		]);
	});

	it('returns the removed policy, then the added policy', () => {
		expect(diffScopeAssignment('newProjects', 'A', 'B')).toEqual([
			scopeChange('A', 'newProjects', null),
			scopeChange('B', null, 'newProjects'),
		]);
	});

	it('returns a removed row for a scope that loses its policy', () => {
		expect(diffScopeAssignment('newProjects', 'A', null)).toEqual([
			scopeChange('A', 'newProjects', null),
		]);
	});

	it.each([
		['the same policy', 'A', 'A'],
		['no policy', null, null],
	])('returns nothing for %s before and after', (_, before, after) => {
		expect(diffScopeAssignment('newProjects', before, after)).toEqual([]);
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

describe('resolveProjectPolicies', () => {
	const row = (
		projectId: string,
		policyId: string,
		maxExecutions: number | null,
		periodUnit: ExecutionLimitPeriodUnit = 'month',
	): PolicyAssignmentRow => ({
		projectId,
		policyId,
		name: policyId,
		periodUnit,
		maxExecutions,
	});

	it('returns nothing for no rows', () => {
		expect(resolveProjectPolicies([])).toEqual({
			byProject: new Map(),
			projectsWithMultiplePolicies: [],
		});
	});

	it('keeps the lowest daily rate of each project, in any row order', () => {
		const rows = [
			row('a', 'mid', 50),
			row('a', 'low', 5),
			row('a', 'high', 500),
			row('b', 'only', 10),
		];

		const { byProject, projectsWithMultiplePolicies } = resolveProjectPolicies(rows);

		expect(byProject.get('a')).toEqual(rows[1]);
		expect(byProject.get('b')).toEqual(rows[3]);
		expect(projectsWithMultiplePolicies).toEqual(['a']);
	});

	it('compares policies across different period units by daily rate', () => {
		const rows = [row('a', 'daily', 50, 'day'), row('a', 'monthly', 1000, 'month')];

		expect(resolveProjectPolicies(rows).byProject.get('a')).toEqual(rows[1]);
	});

	it('keeps the lowest policy id between two policies with the same rate and period', () => {
		const rows = [row('a', 'p2', 5), row('a', 'p1', 5)];

		expect(resolveProjectPolicies(rows).byProject.get('a')).toEqual(rows[1]);
	});

	it('prefers any maximum to a policy with no maximum', () => {
		const rows = [row('a', 'p1', null), row('a', 'p2', 500)];

		expect(resolveProjectPolicies(rows).byProject.get('a')).toEqual(rows[1]);
	});
});

describe('isStricterPolicy', () => {
	const policy = (
		policyId: string,
		maxExecutions: number | null,
		periodUnit: ExecutionLimitPeriodUnit = 'month',
	) => ({ policyId, periodUnit, maxExecutions });

	it.each([
		['a smaller maximum in the same period', 5, 'month', 10, 'month', true],
		['a larger maximum in the same period', 10, 'month', 5, 'month', false],
		['a maximum against no maximum', 5, 'month', null, 'month', true],
		['no maximum against a maximum', null, 'month', 5, 'month', false],
		['a lower daily rate across periods (1000/month vs 50/day)', 1000, 'month', 50, 'day', true],
		['a higher daily rate across periods (50/day vs 1000/month)', 50, 'day', 1000, 'month', false],
		['a longer period on equal maximums (100/month vs 100/day)', 100, 'month', 100, 'day', true],
		['a shorter period on equal daily rates (10/day vs 70/week)', 10, 'day', 70, 'week', true],
		['a longer period on equal daily rates (70/week vs 10/day)', 70, 'week', 10, 'day', false],
	] as const)('returns %s', (_, aMax, aUnit, bMax, bUnit, expected) => {
		expect(isStricterPolicy(policy('a', aMax, aUnit), policy('b', bMax, bUnit))).toBe(expected);
	});

	it('uses the lowest policy id when both maximums are equal in the same period or empty', () => {
		expect(isStricterPolicy(policy('a', null), policy('b', null))).toBe(true);
		expect(isStricterPolicy(policy('b', 5), policy('a', 5))).toBe(false);
	});
});
