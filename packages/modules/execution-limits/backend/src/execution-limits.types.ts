import type { ExecutionLimitPeriodUnit, ExecutionLimitSettings } from '@n8n/api-types';

import type { ExecutionLimitPolicyScope } from './execution-limit-policy-scope-assignment.entity';

/** The execution limit of one project, as stored. */
export type ProjectLimit = {
	projectId: string;
	maxExecutions: number;
};

/** The limits of a shared policy or of one project. A `null` maximum means no limit. */
export type ExecutionLimits = {
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
};

/** What an admin sets on a shared policy. */
export type SharedPolicyInput = ExecutionLimits & { name: string };

/** A named policy that an admin can give to many projects. */
export type SharedPolicy = SharedPolicyInput & { id: string };

/** The scope that a write can assign a policy to. */
export type AssignablePolicyScope = Extract<ExecutionLimitPolicyScope, 'newProjects'>;

/**
 * The limits that apply to an execution of one project. A `null` maximum means that
 * scope has no limit. Each scope is compared with its own usage, so a project limit
 * above the instance limit is returned as it is.
 */
export type ApplicableLimits = {
	/** The period of the instance limit. */
	periodUnit: ExecutionLimitPeriodUnit;
	instanceMaxExecutions: number | null;
	projectMaxExecutions: number | null;
	/** The period of the project limit, or `null` when the project has no policy. */
	projectPeriodUnit: ExecutionLimitPeriodUnit | null;
	/** The policy that sets the project limit. No name means the project-specific limits. */
	projectPolicy: { id: string; name: string | null } | null;
};

export type ExecutionLimitField = keyof Pick<
	ExecutionLimitSettings,
	'periodUnit' | 'instanceMaxExecutions' | 'defaultProjectMaxExecutions'
>;

export type ExecutionLimitChange = {
	projectId: string | null;
	field: ExecutionLimitField;
	oldValue: ExecutionLimitPeriodUnit | number | null;
	newValue: ExecutionLimitPeriodUnit | number | null;
};

export type RecordedExecutionLimitChange = ExecutionLimitChange & {
	updatedBy: string | null;
	loginId?: string;
};
