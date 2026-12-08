import type {
	ExecutionLimitPeriodUnit,
	ExecutionLimitPolicyAssignableScope,
	ExecutionLimitSettings,
	ResolvedProjectLimit,
} from '@n8n/api-types';

import type { ExecutionLimitPolicyAssignment } from './execution-limit-policy-assignment.entity';
import type {
	ExecutionLimitPolicyScope,
	ExecutionLimitPolicyScopeAssignment,
} from './execution-limit-policy-scope-assignment.entity';
import type { ExecutionLimitPolicy } from './execution-limit-policy.entity';
import type { ExecutionUsage } from './execution-usage';

/** The limits of a shared policy or of one project. A `null` maximum means no limit. */
export type ExecutionLimits = {
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
};

/** The limits of one project, with the policy that sets them. */
export type ProjectLimits = ResolvedProjectLimit;

/** The policy that sets a project limit. A `null` name means the own limits of the project. */
export type LimitPolicyRef = ResolvedProjectLimit['policy'];

/** The usage of one team project that has a policy, with the limits of that policy. */
export type ProjectUsageWithPolicy = {
	projectId: string;
	usage: ExecutionUsage;
	limits: ProjectLimits;
};

/**
 * The usage of one team project. A project with no policy has no period to count over, so
 * its usage and its limits are `null`.
 */
export type ProjectUsage =
	| ProjectUsageWithPolicy
	| { projectId: string; usage: null; limits: null };

/** What an admin sets on a shared policy. */
export type SharedPolicyInput = ExecutionLimits & { name: string };

/** A named policy that an admin can give to many projects. */
export type SharedPolicy = SharedPolicyInput & { id: string };

export type SharedPolicyWithProjectCount = SharedPolicy & { projectCount: number };

export type ProjectOfPolicy = { id: string; name: string };

export type PageRequest = { offset: number; limit: number };

/** One page of items, and the number of items on all pages. */
export type Page<T> = { items: T[]; count: number };

/** The scope that a write can assign a policy to. The public API param schema lists them. */
export type AssignablePolicyScope = Extract<
	ExecutionLimitPolicyScope,
	ExecutionLimitPolicyAssignableScope
>;

/**
 * The limits that apply to a run of one project. `null` when that scope has no maximum.
 * Each scope is compared with its own usage, so a project limit above the instance limit
 * is returned as it is.
 */
export type ApplicableLimits = {
	instance: ExecutionLimits | null;
	project: ProjectLimits | null;
};

type AuditedColumns = {
	settings: Pick<ExecutionLimitSettings, 'periodUnit' | 'instanceMaxExecutions'>;
	execution_limit_policy: Pick<ExecutionLimitPolicy, 'name' | 'periodUnit' | 'maxExecutions'>;
	execution_limit_policy_assignment: Pick<ExecutionLimitPolicyAssignment, 'policyId'>;
	execution_limit_policy_scope_assignment: Pick<ExecutionLimitPolicyScopeAssignment, 'scope'>;
};

export type AuditedEntity = keyof AuditedColumns;

/** One changed column of one row. The entity and the field must be a table and a column of it. */
export type ExecutionLimitChange = {
	[E in AuditedEntity]: {
		[F in keyof AuditedColumns[E]]: {
			entity: E;
			field: F;
			projectId: E extends 'execution_limit_policy_assignment' ? string : null;
			policyId: E extends 'settings' ? null : string;
			oldValue: AuditedColumns[E][F] | null;
			newValue: AuditedColumns[E][F] | null;
		};
	}[keyof AuditedColumns[E]];
}[AuditedEntity];

/** Rows from before policies. The table keeps them, and no write adds them. */
export type LegacyExecutionLimitChange =
	| { entity: 'settings'; field: 'defaultProjectMaxExecutions' }
	| { entity: 'project_execution_limit'; field: 'projectMaxExecutions' };

/** The values of a policy that an audit row compares. A `null` name is a project's own limits. */
export type PolicyValues = ExecutionLimits & { name: string | null };

export type RecordedExecutionLimitChange = ExecutionLimitChange & {
	updatedBy: string | null;
	loginId?: string;
};
