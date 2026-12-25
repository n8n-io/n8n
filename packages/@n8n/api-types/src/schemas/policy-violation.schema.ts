import { z } from 'zod';

/** The `kind` values n8n emits today. The schema stays open to others. */
export const POLICY_VIOLATION_KIND = {
	nodeTypeUnavailable: 'node-type-unavailable',
	credentialTypeUnavailable: 'credential-type-unavailable',
	nodeTypeDeprecated: 'node-type-deprecated',
	executionLimit: 'execution-limit',
} as const;

/** The `checkId` of a refused deprecated node version that can move to a supported version. */
export const DEPRECATED_NODE_VERSION_CHECK_ID = 'deprecated-node-version';

/** Who sets the policy behind a violation. */
export const POLICY_VIOLATION_MANAGED_BY = {
	/** n8n itself, for example a hardening rule or a deprecation. */
	n8n: 'n8n',
	/** An admin of this instance or project. */
	admin: 'admin',
} as const;

export type PolicyViolationManagedBy =
	(typeof POLICY_VIOLATION_MANAGED_BY)[keyof typeof POLICY_VIOLATION_MANAGED_BY];

/** The `subjectType` values n8n emits today. The schema stays open to others. */
export const POLICY_VIOLATION_SUBJECT_TYPE = {
	nodeType: 'nodeType',
	credentialType: 'credentialType',
} as const;

/**
 * One reason something was blocked by a policy check.
 *
 * The same shape is used by the UI, API errors, import reports and the audit log.
 * `kind`, `subjectType` and `scope` are plain strings rather than enums, so later policy
 * features can add values without breaking existing readers — which also means readers
 * must cope with values they don't recognise.
 */
export const policyViolationSchema = z.object({
	/** e.g. `'node-type-unavailable'`. Don't assume you know every value. */
	kind: z.string(),

	/** Id of the check that objected. */
	checkId: z.string(),

	/** Readable on its own. Don't parse details out of it — use the fields below. */
	message: z.string(),

	/** What was blocked: a node type name, a credential type name, … */
	subject: z.string().optional(),

	/** What kind of name `subject` is — node and credential type names can look alike. */
	subjectType: z.string().optional(),

	/** Which level objected. Usually `'instance'` or `'project'`, but treat it as open. */
	scope: z.string().optional(),

	/**
	 * Who sets the policy: n8n itself or an admin. Absent means `'admin'`. Use it to tell an n8n
	 * policy from an admin policy, because both can have the same `scope`.
	 */
	managedBy: z
		.enum([POLICY_VIOLATION_MANAGED_BY.n8n, POLICY_VIOLATION_MANAGED_BY.admin])
		.optional(),

	/** The rule that decided, if a rule did rather than a fallback default. */
	matchedRuleId: z.string().optional(),

	/**
	 * The project whose policy was evaluated, also when `scope` is `'instance'`. For a
	 * sub-workflow this is the sub-workflow's project, not the caller's.
	 */
	projectId: z.string().optional(),

	/** The project can lift this block with its own allow rule. Absent means it cannot. */
	optInAvailable: z.boolean().optional(),

	/** The maximum that was reached, for a violation about a count. */
	limit: z.number().optional(),

	/** The count when the check ran. It can be above `limit`, because counts arrive late. */
	usage: z.number().optional(),

	/** ISO 8601 time when the count starts again from zero. */
	resetsAt: z.string().optional(),

	/** Id of the policy that set `limit`. Absent when no policy did, as for the instance limit. */
	policyId: z.string().optional(),

	/**
	 * Name of the policy in `policyId`. Present when `policyId` is present. `null` when the
	 * limit is the own limit of the project, which has no name.
	 */
	policyName: z.string().nullable().optional(),
});

export type PolicyViolation = z.infer<typeof policyViolationSchema>;
