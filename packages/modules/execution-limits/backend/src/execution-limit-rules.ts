import type { ExecutionLimitSettings } from '@n8n/api-types';

import type { ExecutionLimitPolicyScope } from './execution-limit-policy-scope-assignment.entity';
import type {
	ExecutionLimitChange,
	PolicyContent,
	ProjectLimit,
	ProjectPolicy,
} from './execution-limits.types';

/** The project ids that occur more than one time in `limits`. */
export function findDuplicateProjectIds(limits: ProjectLimit[]): string[] {
	const seen = new Set<string>();
	const duplicates = new Set<string>();

	for (const { projectId } of limits) {
		if (seen.has(projectId)) duplicates.add(projectId);
		seen.add(projectId);
	}

	return [...duplicates];
}

/**
 * The project ids with a limit higher than the instance limit. A project limit equal to the
 * instance limit is allowed. With no instance limit, no project limit is too high.
 */
export function findProjectLimitsAboveInstanceLimit(
	limits: ProjectLimit[],
	instanceMaxExecutions: number | null,
): string[] {
	if (instanceMaxExecutions === null) return [];

	return limits
		.filter(({ maxExecutions }) => maxExecutions > instanceMaxExecutions)
		.map(({ projectId }) => projectId);
}

/** A default limit for new projects equal to the instance limit is allowed. */
export function isDefaultProjectLimitAboveInstanceLimit({
	instanceMaxExecutions,
	defaultProjectMaxExecutions,
}: ExecutionLimitSettings): boolean {
	return (
		instanceMaxExecutions !== null &&
		defaultProjectMaxExecutions !== null &&
		defaultProjectMaxExecutions > instanceMaxExecutions
	);
}

/** A maximum equal to the instance limit is allowed. No maximum is never above it. */
export function isAboveInstanceLimit(
	maxExecutions: number | null,
	instanceMaxExecutions: number | null,
): boolean {
	return (
		instanceMaxExecutions !== null &&
		maxExecutions !== null &&
		maxExecutions > instanceMaxExecutions
	);
}

const isChange = ({ oldValue, newValue }: ExecutionLimitChange) => oldValue !== newValue;

export function diffLimitSettings(
	before: ExecutionLimitSettings,
	after: ExecutionLimitSettings,
): ExecutionLimitChange[] {
	const row = { entity: 'settings', projectId: null, policyId: null } as const;
	const changes: ExecutionLimitChange[] = [
		{ ...row, field: 'periodUnit', oldValue: before.periodUnit, newValue: after.periodUnit },
		{
			...row,
			field: 'instanceMaxExecutions',
			oldValue: before.instanceMaxExecutions,
			newValue: after.instanceMaxExecutions,
		},
		{
			...row,
			field: 'defaultProjectMaxExecutions',
			oldValue: before.defaultProjectMaxExecutions,
			newValue: after.defaultProjectMaxExecutions,
		},
	];

	return changes.filter(isChange);
}

export function diffProjectLimits(
	before: ProjectLimit[],
	after: ProjectLimit[],
): ExecutionLimitChange[] {
	const oldValues = new Map(
		before.map(({ projectId, maxExecutions }) => [projectId, maxExecutions]),
	);
	const newValues = new Map(
		after.map(({ projectId, maxExecutions }) => [projectId, maxExecutions]),
	);

	return [...new Set([...newValues.keys(), ...oldValues.keys()])]
		.map(
			(projectId): ExecutionLimitChange => ({
				entity: 'project_execution_limit',
				field: 'projectMaxExecutions',
				projectId,
				policyId: null,
				oldValue: oldValues.get(projectId) ?? null,
				newValue: newValues.get(projectId) ?? null,
			}),
		)
		.filter(isChange);
}

/** One change for each column that differs. A `null` policy does not exist. */
export function diffPolicy(
	policyId: string,
	before: PolicyContent | null,
	after: PolicyContent | null,
): ExecutionLimitChange[] {
	const row = { entity: 'execution_limit_policy', projectId: null, policyId } as const;
	const changes: ExecutionLimitChange[] = [
		{ ...row, field: 'name', oldValue: before?.name ?? null, newValue: after?.name ?? null },
		{
			...row,
			field: 'periodUnit',
			oldValue: before?.periodUnit ?? null,
			newValue: after?.periodUnit ?? null,
		},
		{
			...row,
			field: 'maxExecutions',
			oldValue: before?.maxExecutions ?? null,
			newValue: after?.maxExecutions ?? null,
		},
	];

	return changes.filter(isChange);
}

/** The assignments in `before` that are not in `after`. */
export function findRemovedAssignments(
	before: ProjectPolicy[],
	after: ProjectPolicy[],
): ProjectPolicy[] {
	const key = ({ projectId, policyId }: ProjectPolicy) => `${projectId}:${policyId}`;
	const kept = new Set(after.map(key));

	return before.filter((row) => !kept.has(key(row)));
}

export function projectAssignmentChange(
	projectId: string,
	policyId: string,
	change: 'removed' | 'added',
): ExecutionLimitChange {
	return {
		entity: 'execution_limit_policy_assignment',
		field: 'policyId',
		projectId,
		policyId,
		oldValue: change === 'removed' ? policyId : null,
		newValue: change === 'added' ? policyId : null,
	};
}

/** One change for each assignment that the write removes, then one for each that it adds. */
export function diffProjectAssignments(
	before: ProjectPolicy[],
	after: ProjectPolicy[],
): ExecutionLimitChange[] {
	return [
		...findRemovedAssignments(before, after).map(({ projectId, policyId }) =>
			projectAssignmentChange(projectId, policyId, 'removed'),
		),
		...findRemovedAssignments(after, before).map(({ projectId, policyId }) =>
			projectAssignmentChange(projectId, policyId, 'added'),
		),
	];
}

export function scopeAssignmentChange(
	scope: ExecutionLimitPolicyScope,
	policyId: string,
	change: 'removed' | 'added',
): ExecutionLimitChange {
	return {
		entity: 'execution_limit_policy_scope_assignment',
		field: 'scope',
		projectId: null,
		policyId,
		oldValue: change === 'removed' ? scope : null,
		newValue: change === 'added' ? scope : null,
	};
}

/** `before` and `after` hold the ids of the policies of the scope. */
export function diffScopeAssignments(
	scope: ExecutionLimitPolicyScope,
	before: string[],
	after: string[],
): ExecutionLimitChange[] {
	return [
		...before
			.filter((id) => !after.includes(id))
			.map((id) => scopeAssignmentChange(scope, id, 'removed')),
		...after
			.filter((id) => !before.includes(id))
			.map((id) => scopeAssignmentChange(scope, id, 'added')),
	];
}

/**
 * The policy that applies to each project: the lowest maximum when a project has several.
 * The lowest policy id wins between two policies with the same maximum.
 */
export function resolveProjectPolicies(rows: ProjectPolicy[]): {
	byProject: Map<string, ProjectPolicy>;
	projectsWithSeveralPolicies: string[];
} {
	const byProject = new Map<string, ProjectPolicy>();
	const several = new Set<string>();

	for (const row of rows) {
		const current = byProject.get(row.projectId);
		if (current) several.add(row.projectId);
		if (!current || isLowerLimit(row, current)) byProject.set(row.projectId, row);
	}

	return { byProject, projectsWithSeveralPolicies: [...several] };
}

/**
 * True when policy `a` sets a lower limit than `b`. A `null` maximum is no limit, so any
 * number is lower. The lowest policy id wins between two equal maximums.
 */
export function isLowerLimit(
	a: { policyId: string; maxExecutions: number | null },
	b: { policyId: string; maxExecutions: number | null },
): boolean {
	if (a.maxExecutions === b.maxExecutions) return a.policyId < b.policyId;
	if (a.maxExecutions === null) return false;
	if (b.maxExecutions === null) return true;
	return a.maxExecutions < b.maxExecutions;
}
