import type {
	ExecutionLimitPeriodUnit,
	ExecutionLimitPolicyAssignableScope,
	ResolvedProjectLimit,
} from '@n8n/api-types';
import type { PublicApiCaller } from '@n8n/backend-services';

import type { ExecutionLimitPolicyScope } from './execution-limit-policy-scope-assignment.entity';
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

/** The scopes that a write can assign a policy to. */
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

/** The audit keeps the field names of the settings row that held the instance limit. */
export type ExecutionLimitField = 'periodUnit' | 'instanceMaxExecutions' | 'projectMaxExecutions';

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

export type ExecutionLimitAuditAction =
	| 'created'
	| 'updated'
	| 'deleted'
	| 'assigned'
	| 'unassigned';

/** What the audit keeps of a policy. A `null` name means the limits of one project or of the instance. */
export type ExecutionLimitPolicyValues = ExecutionLimits & { name: string | null };

/** One action on a policy, for one project or one scope, with the values before and after. */
export type ExecutionLimitAuditEntry = {
	policyId: string;
	projectId: string | null;
	scope: ExecutionLimitPolicyScope | null;
} & (
	| { action: 'created' | 'assigned'; before: null; after: ExecutionLimitPolicyValues }
	| {
			action: 'updated';
			before: ExecutionLimitPolicyValues;
			after: ExecutionLimitPolicyValues;
	  }
	| { action: 'deleted' | 'unassigned'; before: ExecutionLimitPolicyValues; after: null }
);

export type RecordedExecutionLimitAuditEntry = ExecutionLimitAuditEntry & {
	updatedBy: string | null;
	loginId?: string;
};

export type LimitWriteActor = { userId: string; loginId?: string; publicApi: PublicApiCaller };

export type SystemWriteOrigin = { userId: string | null; loginId?: string };

export type LimitPolicySaved = {
	kind: 'policySaved';
	action: 'created' | 'updated' | 'duplicated' | 'deleted';
	policyScope: 'shared' | 'project' | 'instance';
	policyId: string | null;
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
	projectCount: number | null;
};

export type LimitAssignmentsUpdated = {
	kind: 'assignmentsUpdated';
	action: 'assigned' | 'unassigned';
	target: 'projects' | Exclude<ExecutionLimitPolicyScope, 'instance'>;
	policyId: string;
	projectCount: number | null;
};

export type LimitWriteReport = LimitPolicySaved | LimitAssignmentsUpdated;

type ReportedBy = Pick<LimitWriteActor, 'userId' | 'publicApi'>;

export type ExecutionLimitPolicySavedEvent = Omit<LimitPolicySaved, 'kind'> & ReportedBy;

export type ExecutionLimitAssignmentsUpdatedEvent = Omit<LimitAssignmentsUpdated, 'kind'> &
	ReportedBy;
