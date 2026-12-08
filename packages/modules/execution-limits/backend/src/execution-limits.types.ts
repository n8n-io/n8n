import type {
	ExecutionLimitPeriodUnit,
	ExecutionLimitPolicyAssignableScope,
	ExecutionLimitSettings,
	ResolvedProjectLimit,
} from '@n8n/api-types';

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

export type ExecutionLimitField =
	| keyof Pick<
			ExecutionLimitSettings,
			'periodUnit' | 'instanceMaxExecutions' | 'defaultProjectMaxExecutions'
	  >
	| 'projectMaxExecutions';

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

/**
 * The public API client behind a write, or `false` for the editor's REST API. The same values
 * as `PublicApiCaller` in cli, which a module cannot import.
 */
export type LimitWritePublicApi = 'editor_ui' | 'n8n_node' | 'n8n_cli' | 'other' | false;

/** The user who made a write, and the API they called. */
export type LimitWriteActor = { userId: string; loginId?: string; publicApi: LimitWritePublicApi };

/** Who caused a write that a system action makes, such as a project delete. */
export type SystemWriteOrigin = { userId: string | null; loginId?: string };

/** A policy save. `policyId` is null for the own limits of a project and the instance limit. */
export type LimitPolicySaved = {
	kind: 'policySaved';
	action: 'created' | 'updated' | 'duplicated' | 'deleted';
	policyScope: 'shared' | 'project' | 'instance';
	policyId: string | null;
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
	projectCount: number | null;
};

/** A change of the projects or the scope that use a policy. `projectCount` is null for a scope. */
export type LimitAssignmentsUpdated = {
	kind: 'assignmentsUpdated';
	action: 'assigned' | 'unassigned';
	target: 'projects' | Exclude<ExecutionLimitPolicyScope, 'instance'>;
	policyId: string;
	projectCount: number | null;
};

/** What a write tells telemetry after it commits. */
export type LimitWriteReport = LimitPolicySaved | LimitAssignmentsUpdated;

type ReportedBy = Pick<LimitWriteActor, 'userId' | 'publicApi'>;

export type ExecutionLimitPolicySavedEvent = Omit<LimitPolicySaved, 'kind'> & ReportedBy;

export type ExecutionLimitAssignmentsUpdatedEvent = Omit<LimitAssignmentsUpdated, 'kind'> &
	ReportedBy;
