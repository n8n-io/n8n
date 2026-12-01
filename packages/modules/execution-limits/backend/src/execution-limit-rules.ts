import { executionLimitSettingsSchema, type ExecutionLimitSettings } from '@n8n/api-types';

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

export function diffLimitSettings(
	before: ExecutionLimitSettings,
	after: ExecutionLimitSettings,
): ExecutionLimitChange[] {
	return executionLimitSettingsSchema
		.keyof()
		.options.filter((field) => before[field] !== after[field])
		.map((field) => ({
			projectId: null,
			policyId: null,
			field,
			oldValue: before[field],
			newValue: after[field],
		}));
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
				projectId,
				policyId: null,
				field: 'projectMaxExecutions',
				oldValue: oldValues.get(projectId) ?? null,
				newValue: newValues.get(projectId) ?? null,
			}),
		)
		.filter(({ oldValue, newValue }) => oldValue !== newValue);
}

/** One change for the policy, or none when its name, period and maximum stay the same. */
export function diffPolicy(
	policyId: string,
	before: PolicyContent | null,
	after: PolicyContent | null,
): ExecutionLimitChange[] {
	if (
		before?.name === after?.name &&
		before?.periodUnit === after?.periodUnit &&
		before?.maxExecutions === after?.maxExecutions
	) {
		return [];
	}

	const values = (policy: PolicyContent | null): PolicyContent | null =>
		policy
			? { name: policy.name, periodUnit: policy.periodUnit, maxExecutions: policy.maxExecutions }
			: null;

	return [
		{
			projectId: null,
			policyId,
			field: 'policy',
			oldValue: values(before),
			newValue: values(after),
		},
	];
}

// The row names the new policy, or the old policy when the new value is none.
function policyChange(
	field: 'projectPolicy' | 'newProjectsPolicy',
	projectId: string | null,
	oldPolicyId: string | null,
	newPolicyId: string | null,
): ExecutionLimitChange[] {
	if (oldPolicyId === newPolicyId) return [];

	return [
		{
			projectId,
			policyId: newPolicyId ?? oldPolicyId,
			field,
			oldValue: oldPolicyId,
			newValue: newPolicyId,
		},
	];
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

/**
 * One change for each project whose applied policy changes, and one for each other assignment
 * that the write removes. `before` and `after` hold every assignment of the projects.
 */
export function diffProjectPolicies(
	projectIds: string[],
	before: ProjectPolicy[],
	after: ProjectPolicy[],
): ExecutionLimitChange[] {
	const appliedBefore = resolveProjectPolicies(before).byProject;
	const appliedAfter = resolveProjectPolicies(after).byProject;

	const appliedChanges = [...new Set(projectIds)].flatMap((projectId) =>
		policyChange(
			'projectPolicy',
			projectId,
			appliedBefore.get(projectId)?.policyId ?? null,
			appliedAfter.get(projectId)?.policyId ?? null,
		),
	);
	const otherRemovals = findRemovedAssignments(before, after)
		.filter(({ projectId, policyId }) => appliedBefore.get(projectId)?.policyId !== policyId)
		.flatMap(({ projectId, policyId }) => policyChange('projectPolicy', projectId, policyId, null));

	return [...appliedChanges, ...otherRemovals];
}

export function diffNewProjectsPolicy(
	oldPolicyId: string | null,
	newPolicyId: string | null,
): ExecutionLimitChange[] {
	return policyChange('newProjectsPolicy', null, oldPolicyId, newPolicyId);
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
