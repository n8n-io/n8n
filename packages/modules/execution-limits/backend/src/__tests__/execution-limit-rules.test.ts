import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';

import type { ExecutionLimitChange } from '../execution-limits.types';
import {
	diffLimitSettings,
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
