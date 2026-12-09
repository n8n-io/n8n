import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';

import type {
	PolicyAssignmentRow,
	PolicyLimitsRow,
	ScopeAssignmentRow,
} from './execution-limit-assignment.repository';
import type { ExecutionLimitPolicyScope } from './execution-limit-policy-scope-assignment.entity';
import type {
	ExecutionLimitAuditAction,
	ExecutionLimitAuditEntry,
	ExecutionLimitChange,
	ExecutionLimitPolicyValues,
	ExecutionLimits,
	ProjectLimits,
} from './execution-limits.types';

/** What an instance has until an admin saves an instance limit for the first time. */
export const DEFAULT_INSTANCE_LIMITS: ExecutionLimits = {
	periodUnit: 'month',
	maxExecutions: null,
};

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

export function diffInstanceLimits(
	before: ExecutionLimits,
	after: ExecutionLimits,
): ExecutionLimitChange[] {
	const fields = [
		{ field: 'periodUnit', oldValue: before.periodUnit, newValue: after.periodUnit },
		{
			field: 'instanceMaxExecutions',
			oldValue: before.maxExecutions,
			newValue: after.maxExecutions,
		},
	] as const;

	return fields
		.filter(({ oldValue, newValue }) => oldValue !== newValue)
		.map((change) => ({ projectId: null, ...change }));
}

/** True when the name, the period and the maximum stay the same. */
export function isSamePolicy(
	a: ExecutionLimitPolicyValues,
	b: ExecutionLimitPolicyValues,
): boolean {
	return a.name === b.name && a.periodUnit === b.periodUnit && a.maxExecutions === b.maxExecutions;
}

/** The values that the audit keeps. A row also has ids that must not reach the audit JSON. */
export function toPolicyValues({
	name,
	periodUnit,
	maxExecutions,
}: ExecutionLimitPolicyValues): ExecutionLimitPolicyValues {
	return { name, periodUnit, maxExecutions };
}

type AuditTarget = Pick<ExecutionLimitAuditEntry, 'projectId' | 'scope'>;

/** A policy that its target owns: created, changed or deleted with the target. */
function diffOwnedPolicy(
	target: AuditTarget,
	policyId: string,
	before: ExecutionLimitPolicyValues | null,
	after: ExecutionLimitPolicyValues | null,
): ExecutionLimitAuditEntry[] {
	if (before && after) {
		if (isSamePolicy(before, after)) return [];

		return [
			{
				action: 'updated',
				policyId,
				...target,
				before: toPolicyValues(before),
				after: toPolicyValues(after),
			},
		];
	}
	if (after) {
		return [{ action: 'created', policyId, ...target, before: null, after: toPolicyValues(after) }];
	}
	if (before) {
		return [
			{ action: 'deleted', policyId, ...target, before: toPolicyValues(before), after: null },
		];
	}

	return [];
}

/** A policy that a project or a scope has, but does not own: assigned or unassigned. */
function diffNamedPolicy(
	target: AuditTarget,
	policyId: string,
	before: ExecutionLimitPolicyValues | null,
	after: ExecutionLimitPolicyValues | null,
): ExecutionLimitAuditEntry[] {
	if (!before && after) {
		return [
			{ action: 'assigned', policyId, ...target, before: null, after: toPolicyValues(after) },
		];
	}
	if (before && !after) {
		return [
			{ action: 'unassigned', policyId, ...target, before: toPolicyValues(before), after: null },
		];
	}

	return [];
}

const AUDIT_ACTION_ORDER: ExecutionLimitAuditAction[] = [
	'deleted',
	'unassigned',
	'updated',
	'created',
	'assigned',
];

function compareIds(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

// The order depends on the action and the id, so it does not change with the row order of a read.
function compareEntries(a: ExecutionLimitAuditEntry, b: ExecutionLimitAuditEntry): number {
	return (
		AUDIT_ACTION_ORDER.indexOf(a.action) - AUDIT_ACTION_ORDER.indexOf(b.action) ||
		compareIds(a.policyId, b.policyId)
	);
}

type PolicyOfTarget = ExecutionLimitPolicyValues & { policyId: string };

function diffPoliciesOfTarget(
	target: AuditTarget,
	before: PolicyOfTarget[],
	after: PolicyOfTarget[],
): ExecutionLimitAuditEntry[] {
	const beforeById = new Map(before.map((policy) => [policy.policyId, policy]));
	const afterById = new Map(after.map((policy) => [policy.policyId, policy]));
	const policyIds = new Set([...beforeById.keys(), ...afterById.keys()]);

	return [...policyIds]
		.flatMap((policyId) => {
			const was = beforeById.get(policyId) ?? null;
			const now = afterById.get(policyId) ?? null;
			const diff = (was ?? now)?.name === null ? diffOwnedPolicy : diffNamedPolicy;

			return diff(target, policyId, was, now);
		})
		.sort(compareEntries);
}

function groupByProject(rows: PolicyAssignmentRow[]): Map<string, PolicyAssignmentRow[]> {
	const byProject = new Map<string, PolicyAssignmentRow[]>();
	for (const row of rows)
		byProject.set(row.projectId, [...(byProject.get(row.projectId) ?? []), row]);

	return byProject;
}

export function diffProjectAssignments(
	before: PolicyAssignmentRow[],
	after: PolicyAssignmentRow[],
): ExecutionLimitAuditEntry[] {
	const beforeByProject = groupByProject(before);
	const afterByProject = groupByProject(after);
	const projectIds = [...new Set([...beforeByProject.keys(), ...afterByProject.keys()])].sort(
		compareIds,
	);

	return projectIds.flatMap((projectId) =>
		diffPoliciesOfTarget(
			{ projectId, scope: null },
			beforeByProject.get(projectId) ?? [],
			afterByProject.get(projectId) ?? [],
		),
	);
}

export function diffScopeAssignment(
	scope: ExecutionLimitPolicyScope,
	before: ScopeAssignmentRow | null,
	after: ScopeAssignmentRow | null,
): ExecutionLimitAuditEntry[] {
	return diffPoliciesOfTarget(
		{ projectId: null, scope },
		before ? [before] : [],
		after ? [after] : [],
	);
}

export function diffSharedPolicy(
	policyId: string,
	before: ExecutionLimitPolicyValues | null,
	after: ExecutionLimitPolicyValues | null,
): ExecutionLimitAuditEntry[] {
	return diffOwnedPolicy({ projectId: null, scope: null }, policyId, before, after);
}

const PERIOD_DAYS: Record<ExecutionLimitPeriodUnit, number> = {
	day: 1,
	week: 7,
	month: 30,
};

export function toProjectLimits(row: PolicyLimitsRow): ProjectLimits {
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
