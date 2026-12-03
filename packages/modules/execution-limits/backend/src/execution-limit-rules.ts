import { executionLimitSettingsSchema, type ExecutionLimitSettings } from '@n8n/api-types';

import type { PolicyAssignmentRow, PolicyRowValues } from './execution-limit-policy.repository';
import type { ExecutionLimitChange, ExecutionLimits, ProjectLimit } from './execution-limits.types';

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
	{ periodUnit, maxExecutions }: ExecutionLimits,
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
export function isSamePolicy(a: PolicyRowValues, b: PolicyRowValues): boolean {
	return a.name === b.name && a.periodUnit === b.periodUnit && a.maxExecutions === b.maxExecutions;
}

/** The assignments in `before` that are not in `after`. */
export function findRemovedAssignments(
	before: PolicyAssignmentRow[],
	after: PolicyAssignmentRow[],
): PolicyAssignmentRow[] {
	const assignmentKey = ({ projectId, policyId }: PolicyAssignmentRow) =>
		`${projectId}:${policyId}`;
	const kept = new Set(after.map(assignmentKey));

	return before.filter((row) => !kept.has(assignmentKey(row)));
}
