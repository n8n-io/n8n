import type { ExecutionLimitPeriodUnit, ExecutionLimitSettings } from '@n8n/api-types';

import type { PolicyAssignmentRow } from './execution-limit-assignment.repository';
import type { ExecutionLimitPolicyScope } from './execution-limit-policy-scope-assignment.entity';
import type {
	ExecutionLimitChange,
	ExecutionLimits,
	PolicyValues,
	ProjectLimits,
	SharedPolicyInput,
} from './execution-limits.types';

/** The instance limit will move out of the settings, so read it from the settings only here. */
export function instanceLimitsFrom(settings: ExecutionLimitSettings): ExecutionLimits {
	return { periodUnit: settings.periodUnit, maxExecutions: settings.instanceMaxExecutions };
}

/**
 * True when the maximum is above the instance limit and each policy period fits in one
 * instance period: the same period, or a day. Other periods are not compared, so a weekly
 * policy that a monthly instance limit makes unreachable is accepted.
 */
export function isAboveInstanceLimit(
	{ periodUnit, maxExecutions }: ExecutionLimits,
	instance: ExecutionLimits,
): boolean {
	const fitsInInstancePeriod = periodUnit === instance.periodUnit || periodUnit === 'day';

	return (
		fitsInInstancePeriod &&
		instance.maxExecutions !== null &&
		maxExecutions !== null &&
		maxExecutions > instance.maxExecutions
	);
}

/** The audit keeps no row for a column that has the same value before and after. */
function onlyChanged(changes: ExecutionLimitChange[]): ExecutionLimitChange[] {
	return changes.filter(({ oldValue, newValue }) => oldValue !== newValue);
}

export function diffLimitSettings(
	before: ExecutionLimitSettings,
	after: ExecutionLimitSettings,
): ExecutionLimitChange[] {
	return onlyChanged([
		{
			entity: 'settings',
			projectId: null,
			policyId: null,
			field: 'periodUnit',
			oldValue: before.periodUnit,
			newValue: after.periodUnit,
		},
		{
			entity: 'settings',
			projectId: null,
			policyId: null,
			field: 'instanceMaxExecutions',
			oldValue: before.instanceMaxExecutions,
			newValue: after.instanceMaxExecutions,
		},
	]);
}

/** A `null` policy does not exist: the policy is new or deleted. */
export function diffPolicy(
	policyId: string,
	before: PolicyValues | null,
	after: PolicyValues | null,
): ExecutionLimitChange[] {
	return onlyChanged([
		{
			entity: 'execution_limit_policy',
			projectId: null,
			policyId,
			field: 'name',
			oldValue: before?.name ?? null,
			newValue: after?.name ?? null,
		},
		{
			entity: 'execution_limit_policy',
			projectId: null,
			policyId,
			field: 'periodUnit',
			oldValue: before?.periodUnit ?? null,
			newValue: after?.periodUnit ?? null,
		},
		{
			entity: 'execution_limit_policy',
			projectId: null,
			policyId,
			field: 'maxExecutions',
			oldValue: before?.maxExecutions ?? null,
			newValue: after?.maxExecutions ?? null,
		},
	]);
}

function policyValuesById(rows: PolicyAssignmentRow[]): Map<string, PolicyValues> {
	return new Map(
		rows.map(({ policyId, name, periodUnit, maxExecutions }) => [
			policyId,
			{ name, periodUnit, maxExecutions },
		]),
	);
}

function projectAssignmentChange(
	{ projectId, policyId }: PolicyAssignmentRow,
	oldValue: string | null,
	newValue: string | null,
): ExecutionLimitChange {
	return {
		entity: 'execution_limit_policy_assignment',
		projectId,
		policyId,
		field: 'policyId',
		oldValue,
		newValue,
	};
}

/**
 * The rows for a write that changes the policies of projects: the removed policies, the columns
 * of the project-specific policies that go away or change, then the added policies. A named
 * policy has no column rows here, because only a policy write changes it.
 */
export function diffProjectAssignments(
	before: PolicyAssignmentRow[],
	after: PolicyAssignmentRow[],
): ExecutionLimitChange[] {
	const pairOf = ({ projectId, policyId }: PolicyAssignmentRow) => `${projectId}/${policyId}`;
	const beforePairs = new Set(before.map(pairOf));
	const afterPairs = new Set(after.map(pairOf));
	const beforePolicies = policyValuesById(before);
	const afterPolicies = policyValuesById(after);

	return [
		...before
			.filter((row) => !afterPairs.has(pairOf(row)))
			.map((row) => projectAssignmentChange(row, row.policyId, null)),
		...[...beforePolicies]
			.filter(([id, { name }]) => name === null && !afterPolicies.has(id))
			.flatMap(([id, values]) => diffPolicy(id, values, null)),
		...[...afterPolicies]
			.filter(([, { name }]) => name === null)
			.flatMap(([id, values]) => diffPolicy(id, beforePolicies.get(id) ?? null, values)),
		...after
			.filter((row) => !beforePairs.has(pairOf(row)))
			.map((row) => projectAssignmentChange(row, null, row.policyId)),
	];
}

function scopeAssignmentChange(
	policyId: string,
	oldValue: ExecutionLimitPolicyScope | null,
	newValue: ExecutionLimitPolicyScope | null,
): ExecutionLimitChange {
	return {
		entity: 'execution_limit_policy_scope_assignment',
		projectId: null,
		policyId,
		field: 'scope',
		oldValue,
		newValue,
	};
}

/** The scope holds one policy, so a new policy is a removal of the old one and an addition. */
export function diffScopeAssignment(
	scope: ExecutionLimitPolicyScope,
	before: string | null,
	after: string | null,
): ExecutionLimitChange[] {
	if (before === after) return [];

	const changes: ExecutionLimitChange[] = [];
	if (before !== null) changes.push(scopeAssignmentChange(before, scope, null));
	if (after !== null) changes.push(scopeAssignmentChange(after, null, scope));

	return changes;
}

/** True when the name, the period and the maximum stay the same. */
export function isSamePolicy(a: SharedPolicyInput, b: SharedPolicyInput): boolean {
	return a.name === b.name && a.periodUnit === b.periodUnit && a.maxExecutions === b.maxExecutions;
}

const PERIOD_DAYS: Record<ExecutionLimitPeriodUnit, number> = {
	day: 1,
	week: 7,
	month: 30,
};

export function toProjectLimits(row: PolicyAssignmentRow): ProjectLimits {
	const { policyId, name, periodUnit, maxExecutions } = row;
	return { periodUnit, maxExecutions, policy: { id: policyId, name } };
}

/**
 * The policy that applies to each project: the lowest daily rate when a project has several.
 * Between two policies with the same rate, the shorter period wins, then the lowest policy id.
 */
export function resolveProjectPolicies(rows: PolicyAssignmentRow[]): {
	byProject: Map<string, PolicyAssignmentRow>;
	projectsWithMultiplePolicies: string[];
} {
	const byProject = new Map<string, PolicyAssignmentRow>();
	const projectsWithMultiple = new Set<string>();

	for (const row of rows) {
		const current = byProject.get(row.projectId);
		if (current) projectsWithMultiple.add(row.projectId);
		if (!current || isStricterPolicy(row, current)) byProject.set(row.projectId, row);
	}

	return { byProject, projectsWithMultiplePolicies: [...projectsWithMultiple] };
}

/**
 * True when policy `a` sets a lower daily rate than `b` (with a month counted as 30 days).
 * A `null` maximum is no limit, so any number is lower. Between two equal rates, the shorter
 * period wins, then the lowest policy id.
 */
export function isStricterPolicy(
	a: { policyId: string; periodUnit: ExecutionLimitPeriodUnit; maxExecutions: number | null },
	b: { policyId: string; periodUnit: ExecutionLimitPeriodUnit; maxExecutions: number | null },
): boolean {
	if (a.maxExecutions === null && b.maxExecutions === null) return a.policyId < b.policyId;
	if (a.maxExecutions === null) return false;
	if (b.maxExecutions === null) return true;

	const aScaled = a.maxExecutions * PERIOD_DAYS[b.periodUnit];
	const bScaled = b.maxExecutions * PERIOD_DAYS[a.periodUnit];
	if (aScaled !== bScaled) return aScaled < bScaled;

	if (a.periodUnit !== b.periodUnit) return PERIOD_DAYS[a.periodUnit] < PERIOD_DAYS[b.periodUnit];
	return a.policyId < b.policyId;
}
