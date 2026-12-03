import {
	executionLimitSettingsSchema,
	type ExecutionLimitPeriodUnit,
	type ExecutionLimitSettings,
} from '@n8n/api-types';

import type { PolicyAssignmentRow } from './execution-limit-assignment.repository';
import type {
	ExecutionLimitChange,
	ExecutionLimits,
	ProjectLimit,
	SharedPolicyInput,
} from './execution-limits.types';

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
export function isSamePolicy(a: SharedPolicyInput, b: SharedPolicyInput): boolean {
	return a.name === b.name && a.periodUnit === b.periodUnit && a.maxExecutions === b.maxExecutions;
}

const PERIOD_DAYS: Record<ExecutionLimitPeriodUnit, number> = {
	day: 1,
	week: 7,
	month: 30,
};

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
