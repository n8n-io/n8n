import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';

import {
	diffProjectAssignments,
	diffScopeAssignment,
	diffSharedPolicy,
	isAboveInstanceLimit,
	isSamePolicy,
	isStricterPolicy,
	resolveProjectPolicies,
	toPolicyValues,
} from '../execution-limit-rules';
import type {
	PolicyAssignmentRow,
	PolicyLimitsRow,
} from '../execution-limit-assignment.repository';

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

describe('diffSharedPolicy', () => {
	const free = { name: 'Free', periodUnit: 'month' as const, maxExecutions: 10 as number | null };
	const paid = { name: 'Paid', periodUnit: 'week' as const, maxExecutions: null };
	const target = { projectId: null, scope: null };

	it('returns created with the values after', () => {
		expect(diffSharedPolicy('p1', null, free)).toEqual([
			{ action: 'created', policyId: 'p1', ...target, before: null, after: free },
		]);
	});

	it('returns updated with the values before and after', () => {
		expect(diffSharedPolicy('p1', free, paid)).toEqual([
			{ action: 'updated', policyId: 'p1', ...target, before: free, after: paid },
		]);
	});

	it('returns nothing for the same values', () => {
		expect(diffSharedPolicy('p1', free, { ...free })).toEqual([]);
	});

	it('returns updated with the description before and after when only the description changes', () => {
		const before = { ...free, description: 'Old text' };
		const after = { ...free, description: 'New text' };

		expect(diffSharedPolicy('p1', before, after)).toEqual([
			{ action: 'updated', policyId: 'p1', ...target, before, after },
		]);
	});

	it('returns deleted with the values before', () => {
		expect(diffSharedPolicy('p1', free, null)).toEqual([
			{ action: 'deleted', policyId: 'p1', ...target, before: free, after: null },
		]);
	});
});

describe('diffProjectAssignments', () => {
	const row = (
		projectId: string,
		policyId: string,
		name: string | null,
		maxExecutions: number | null,
	): PolicyAssignmentRow => ({ projectId, policyId, name, periodUnit: 'month', maxExecutions });
	const values = (name: string | null, maxExecutions: number | null) => ({
		name,
		periodUnit: 'month' as const,
		maxExecutions,
	});
	const entry = (
		action: 'assigned' | 'unassigned' | 'created' | 'updated' | 'deleted',
		projectId: string,
		policyId: string,
		before: ReturnType<typeof values> | null,
		after: ReturnType<typeof values> | null,
	) => ({ action, policyId, projectId, scope: null, before, after });

	it('returns assigned for a policy on a project with no policy', () => {
		const after = [row('p1', 'b', 'B', 20)];

		expect(diffProjectAssignments([], after)).toEqual([
			entry('assigned', 'p1', 'b', null, values('B', 20)),
		]);
	});

	it('returns unassigned and then assigned when a project gets another policy', () => {
		const before = [row('p1', 'a', 'A', 10)];
		const after = [row('p1', 'b', 'B', 20)];

		expect(diffProjectAssignments(before, after)).toEqual([
			entry('unassigned', 'p1', 'a', values('A', 10), null),
			entry('assigned', 'p1', 'b', null, values('B', 20)),
		]);
	});

	it('returns deleted and then assigned when a policy replaces project-specific limits', () => {
		const before = [row('p1', 'own', null, 5)];
		const after = [row('p1', 'b', 'B', 20)];

		expect(diffProjectAssignments(before, after)).toEqual([
			entry('deleted', 'p1', 'own', values(null, 5), null),
			entry('assigned', 'p1', 'b', null, values('B', 20)),
		]);
	});

	it('returns created with the project for the first project-specific limits', () => {
		const after = [row('p1', 'own', null, 5)];

		expect(diffProjectAssignments([], after)).toEqual([
			entry('created', 'p1', 'own', null, values(null, 5)),
		]);
	});

	it('returns unassigned and then created when project-specific limits replace a policy', () => {
		const before = [row('p1', 'a', 'A', 10)];
		const after = [row('p1', 'own', null, 5)];

		expect(diffProjectAssignments(before, after)).toEqual([
			entry('unassigned', 'p1', 'a', values('A', 10), null),
			entry('created', 'p1', 'own', null, values(null, 5)),
		]);
	});

	it('returns updated for changed project-specific limits', () => {
		const before = [row('p1', 'own', null, 5)];
		const after = [row('p1', 'own', null, 8)];

		expect(diffProjectAssignments(before, after)).toEqual([
			entry('updated', 'p1', 'own', values(null, 5), values(null, 8)),
		]);
	});

	it('returns nothing for the same project-specific limits and for a policy that stays', () => {
		const rows = [row('p1', 'own', null, 5), row('p1', 'b', 'B', 20)];

		expect(
			diffProjectAssignments(
				rows,
				rows.map((item) => ({ ...item })),
			),
		).toEqual([]);
	});

	it.each([
		['before', 'a', 'z'],
		['after', 'z', 'a'],
	])(
		'returns deleted before unassigned for a project with both when the policy id of A sorts %s',
		(_, namedId, ownId) => {
			const before = [row('p1', namedId, 'A', 10), row('p1', ownId, null, 5)];

			expect(diffProjectAssignments(before, [])).toEqual([
				entry('deleted', 'p1', ownId, values(null, 5), null),
				entry('unassigned', 'p1', namedId, values('A', 10), null),
			]);
		},
	);

	it('returns the entries of each project in project id order', () => {
		const before = [row('p2', 'a', 'A', 10), row('p1', 'a', 'A', 10)];
		const after = [row('p2', 'b', 'B', 20), row('p1', 'b', 'B', 20)];

		expect(diffProjectAssignments(before, after)).toEqual([
			entry('unassigned', 'p1', 'a', values('A', 10), null),
			entry('assigned', 'p1', 'b', null, values('B', 20)),
			entry('unassigned', 'p2', 'a', values('A', 10), null),
			entry('assigned', 'p2', 'b', null, values('B', 20)),
		]);
	});
});

describe('diffScopeAssignment', () => {
	const row = (
		policyId: string,
		name: string | null,
		maxExecutions: number | null,
	): PolicyLimitsRow => ({ policyId, name, periodUnit: 'month', maxExecutions });
	const values = (name: string | null, maxExecutions: number | null) => ({
		name,
		periodUnit: 'month' as const,
		maxExecutions,
	});

	it('returns assigned with the scope and no project for a policy on an empty scope', () => {
		const after = row('b', 'B', 20);

		expect(diffScopeAssignment('newProjects', null, after)).toEqual([
			{
				action: 'assigned',
				policyId: 'b',
				projectId: null,
				scope: 'newProjects',
				before: null,
				after: values('B', 20),
			},
		]);
	});

	it('returns unassigned and then assigned when a scope gets another policy', () => {
		const before = row('a', 'A', 10);
		const after = row('b', 'B', 20);

		expect(diffScopeAssignment('personalProjects', before, after)).toEqual([
			{
				action: 'unassigned',
				policyId: 'a',
				projectId: null,
				scope: 'personalProjects',
				before: values('A', 10),
				after: null,
			},
			{
				action: 'assigned',
				policyId: 'b',
				projectId: null,
				scope: 'personalProjects',
				before: null,
				after: values('B', 20),
			},
		]);
	});

	it('returns unassigned for a scope that loses its policy', () => {
		const before = row('a', 'A', 10);

		expect(diffScopeAssignment('newProjects', before, null)).toEqual([
			{
				action: 'unassigned',
				policyId: 'a',
				projectId: null,
				scope: 'newProjects',
				before: values('A', 10),
				after: null,
			},
		]);
	});

	it('returns nothing when the scope keeps its policy', () => {
		const before = row('a', 'A', 10);

		expect(diffScopeAssignment('newProjects', before, { ...before })).toEqual([]);
	});

	it('returns created for the first limits of the instance', () => {
		const after = row('own', null, 100);

		expect(diffScopeAssignment('instance', null, after)).toEqual([
			{
				action: 'created',
				policyId: 'own',
				projectId: null,
				scope: 'instance',
				before: null,
				after: values(null, 100),
			},
		]);
	});

	it('returns updated for changed limits of the instance, and nothing for the same limits', () => {
		const before = row('own', null, 100);
		const after = row('own', null, 200);

		expect(diffScopeAssignment('instance', before, after)).toEqual([
			{
				action: 'updated',
				policyId: 'own',
				projectId: null,
				scope: 'instance',
				before: values(null, 100),
				after: values(null, 200),
			},
		]);
		expect(diffScopeAssignment('instance', before, { ...before })).toEqual([]);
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
		['a new description', { ...free, description: 'Plan A' }],
	])('returns false for %s', (_, other) => {
		expect(isSamePolicy(free, other)).toBe(false);
	});

	it('returns true for a missing description and a null description', () => {
		expect(isSamePolicy(free, { ...free, description: null })).toBe(true);
		expect(isSamePolicy({ ...free, description: null }, free)).toBe(true);
	});
});

describe('toPolicyValues', () => {
	const free = { name: 'Free', periodUnit: 'month' as const, maxExecutions: 10 as number | null };

	it('has no description key for a value with no description', () => {
		expect(toPolicyValues(free)).not.toHaveProperty('description');
	});

	it.each([['Plan A'], [null]])('keeps the description %s', (description) => {
		expect(toPolicyValues({ ...free, description })).toEqual({ ...free, description });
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
