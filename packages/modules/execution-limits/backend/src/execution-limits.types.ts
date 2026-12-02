import type { ExecutionLimitPeriodUnit, ExecutionLimitSettings } from '@n8n/api-types';

import type { ExecutionLimitPolicyAssignment } from './execution-limit-policy-assignment.entity';
import type {
	ExecutionLimitPolicyScope,
	ExecutionLimitPolicyScopeAssignment,
} from './execution-limit-policy-scope-assignment.entity';
import type { ExecutionLimitPolicy } from './execution-limit-policy.entity';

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
	/** The period of the instance limit. */
	periodUnit: ExecutionLimitPeriodUnit;
	instanceMaxExecutions: number | null;
	projectMaxExecutions: number | null;
	/** The period of the project limit, or `null` when the project has no policy. */
	projectPeriodUnit: ExecutionLimitPeriodUnit | null;
	/** The policy that sets the project limit. A policy with no name is the project's own limits. */
	projectPolicy: Pick<Policy, 'id' | 'name'> | null;
};

// The audited columns of each table. `settings` is `features.executionLimits`.
type AuditedEntities = {
	settings: Pick<
		ExecutionLimitSettings,
		'periodUnit' | 'instanceMaxExecutions' | 'defaultProjectMaxExecutions'
	>;
	execution_limit_policy: Pick<ExecutionLimitPolicy, 'name' | 'periodUnit' | 'maxExecutions'>;
	execution_limit_policy_assignment: Pick<ExecutionLimitPolicyAssignment, 'policyId'>;
	execution_limit_policy_scope_assignment: Pick<ExecutionLimitPolicyScopeAssignment, 'scope'>;
};

export type ExecutionLimitEntity = keyof AuditedEntities;

/** A change to one column of one row. `null` is no value, or a row that does not exist. */
export type ExecutionLimitChange = {
	[E in ExecutionLimitEntity]: {
		[F in keyof AuditedEntities[E]]: {
			entity: E;
			field: F;
			projectId: string | null;
			/** The policy that the row is about. `null` for `settings`. */
			policyId: string | null;
			oldValue: AuditedEntities[E][F] | null;
			newValue: AuditedEntities[E][F] | null;
		};
	}[keyof AuditedEntities[E]];
}[ExecutionLimitEntity];

export type RecordedExecutionLimitChange = ExecutionLimitChange & {
	updatedBy: string | null;
	loginId?: string;
};
