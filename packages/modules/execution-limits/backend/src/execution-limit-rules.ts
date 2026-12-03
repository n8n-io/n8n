import { executionLimitSettingsSchema, type ExecutionLimitSettings } from '@n8n/api-types';

import type {
	ExecutionLimitChange,
	PolicyContent,
	PolicyLimits,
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

/**
 * True when the maximum is above the instance limit and each policy period fits in one
 * instance period: the same period, or a day. Other periods are not compared, so a weekly
 * policy that a monthly instance limit makes unreachable is accepted.
 */
export function isAboveInstanceLimit(
	{ periodUnit, maxExecutions }: PolicyLimits,
	{ periodUnit: instancePeriodUnit, instanceMaxExecutions }: ExecutionLimitSettings,
): boolean {
	const fitsInInstancePeriod = periodUnit === instancePeriodUnit || periodUnit === 'day';

	return (
		fitsInInstancePeriod &&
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
				field: 'projectMaxExecutions',
				oldValue: oldValues.get(projectId) ?? null,
				newValue: newValues.get(projectId) ?? null,
			}),
		)
		.filter(({ oldValue, newValue }) => oldValue !== newValue);
}

/** True when the name, the period and the maximum stay the same. */
export function isSamePolicy(a: PolicyContent, b: PolicyContent): boolean {
	return a.name === b.name && a.periodUnit === b.periodUnit && a.maxExecutions === b.maxExecutions;
}

/** The assignments in `before` that are not in `after`. */
export function findRemovedAssignments(
	before: ProjectPolicy[],
	after: ProjectPolicy[],
): ProjectPolicy[] {
	const assignmentKey = ({ projectId, policyId }: ProjectPolicy) => `${projectId}:${policyId}`;
	const kept = new Set(after.map(assignmentKey));

	return before.filter((row) => !kept.has(assignmentKey(row)));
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
	const projectsWithSeveral = new Set<string>();

	for (const row of rows) {
		const current = byProject.get(row.projectId);
		if (current) projectsWithSeveral.add(row.projectId);
		if (!current || isLowerLimit(row, current)) byProject.set(row.projectId, row);
	}

	return { byProject, projectsWithSeveralPolicies: [...projectsWithSeveral] };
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
