import type { ExecutionLimitPeriodUnit, ExecutionLimitSettings } from '@n8n/api-types';

import type { ExecutionLimitPolicyScope } from './execution-limit-policy-scope-assignment.entity';

/** The execution limit of one project, as stored. */
export type ProjectLimit = {
	projectId: string;
	maxExecutions: number;
};

/** The limits of a policy. A `null` maximum means no execution limit. */
export type PolicyLimits = {
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
};

/** What an admin sets on a named policy. */
export type PolicyValues = PolicyLimits & { name: string };

/** A stored policy. A `null` name holds the own limits of the one project it is assigned to. */
export type Policy = PolicyLimits & { id: string; name: string | null };

/** The values of a stored policy, with no id. */
export type PolicyContent = Omit<Policy, 'id'>;

/** One policy of one project, as stored. A project can have several rows. */
export type ProjectPolicy = PolicyLimits & {
	projectId: string;
	policyId: string;
	name: string | null;
};

/** The scope that a write can assign a policy to. */
export type AssignablePolicyScope = Extract<ExecutionLimitPolicyScope, 'newProjects'>;

/**
 * The limits that apply to an execution of one project. A `null` maximum means that
 * scope has no limit. Each scope is compared with its own usage, so a project limit
 * above the instance limit is returned as it is.
 */
export type ApplicableLimits = {
	periodUnit: ExecutionLimitPeriodUnit;
	instanceMaxExecutions: number | null;
	projectMaxExecutions: number | null;
};

/**
 * `policy` is the values of a policy. `projectPolicy` and `newProjectsPolicy` are the policy
 * of a project or of the `newProjects` scope, as a policy id.
 */
export type ExecutionLimitField =
	| keyof Pick<
			ExecutionLimitSettings,
			'periodUnit' | 'instanceMaxExecutions' | 'defaultProjectMaxExecutions'
	  >
	| keyof Pick<ApplicableLimits, 'projectMaxExecutions'>
	| 'policy'
	| 'projectPolicy'
	| 'newProjectsPolicy';

/** A period unit or a policy id as a string, a maximum, or the values of a policy. */
export type ExecutionLimitChangeValue = string | number | PolicyContent;

export type ExecutionLimitChange = {
	projectId: string | null;
	/** The policy that changed, or the policy that was assigned or removed. */
	policyId: string | null;
	field: ExecutionLimitField;
	oldValue: ExecutionLimitChangeValue | null;
	newValue: ExecutionLimitChangeValue | null;
};

export type RecordedExecutionLimitChange = ExecutionLimitChange & {
	updatedBy: string | null;
	loginId?: string;
};
