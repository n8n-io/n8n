<<<<<<< HEAD
=======
import {
	POLICY_VIOLATION_MANAGED_BY,
	type PolicyViolationManagedBy,
	type ProjectType,
} from '@n8n/api-types';
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
import type {
	EnforcementPoint,
	PolicedWorkflow,
	PolicyCheckFailure,
	PolicyDecision,
	PolicyViolation,
	PolicyVersionRef,
} from '@n8n/decorators';

import type { UserLike } from '@/types/user-like.types';
import type {
	PolicyActor,
	PolicyContext,
	PolicySystemReason,
} from '@/policy/policy-enforcement-backend';

/** Every context, as one union — a generic `PolicyContext<Point>` narrows against none. */
type AnyPolicyContext = PolicyContext<EnforcementPoint>;

type OptionalAuditedKey = 'subject' | 'subjectType' | 'scope' | 'matchedRuleId';

/**
 * The violation as the audit line records it. Every key is present, `null` when the check left
 * it out, so a SIEM can map fixed fields. No `message`: free text saying what the fields say.
 */
type AuditedViolation = Pick<PolicyViolation, 'checkId' | 'kind'> & {
	[Key in OptionalAuditedKey]-?: Exclude<PolicyViolation[Key], undefined> | null;
} & {
	/** Never `null`: a violation without the field comes from an admin policy. */
	managedBy: PolicyViolationManagedBy;
};

/**
 * One decision-audit line.
 *
 * A `type`, not an `interface`: an interface has no implicit index signature, so it would not
 * assign to the logger's `LogMetadata`.
 */
export type PolicyDecisionAudit = {
	point: EnforcementPoint;

	/** `violation` — a check objected. `checkFailure` — a check did not answer, so nothing said yes. */
	outcome: 'violation' | 'checkFailure';

	durationMs: number;

	/** Every check consulted at this point, whether it answered or not. */
	checkIds: string[];

	/** On a `checkFailure` these two hold what the checks that *did* answer said. */
	violations: AuditedViolation[];

	policyVersions?: PolicyVersionRef[];

	/** `checkFailure` only. Ties this line to the per-check error lines holding the real errors. */
	correlationIds?: string[];

	/** `null` for a create, which has no id yet — read `workflowName` instead. */
	workflowId?: string | null;
	workflowName?: string;
	/** Same rule as `workflowId`: `null` for a create. */
	agentId?: string | null;
	agentName?: string;
	/** `null` for a credential create, which has no id yet — read `credentialType` instead. */
	credentialId?: string | null;
	credentialType?: string;
	consumerNodeType?: string;
	projectId: string | null;
};

const auditedViolation = (violation: PolicyViolation): AuditedViolation => ({
	checkId: violation.checkId,
	kind: violation.kind,
	subject: violation.subject ?? null,
	subjectType: violation.subjectType ?? null,
	scope: violation.scope ?? null,
	managedBy: violation.managedBy ?? POLICY_VIOLATION_MANAGED_BY.admin,
	matchedRuleId: violation.matchedRuleId ?? null,
});

/**
 * The id of the row that was policed, or `null` when there is none yet.
 *
 * A save with no stored row is a create, and any id on its payload is the client's claim rather
 * than a committed row — the seal discards it for the same reason. `workflowName` is what
 * identifies a create.
 */
const policedWorkflowId = (context: {
	workflow: PolicedWorkflow;
	storedWorkflow?: PolicedWorkflow | null;
}) => ('storedWorkflow' in context ? (context.storedWorkflow?.id ?? null) : context.workflow.id);

/** What was policed, read off the context. */
function targetOf(context: AnyPolicyContext) {
	// Same rule as a workflow save: a create has no committed id, whatever the payload claims.
	if ('storedCredential' in context) {
		return {
			credentialId: context.storedCredential?.id ?? null,
			credentialType: context.credential.type,
			projectId: context.projectId,
		};
	}

	if ('credentialId' in context) {
		return {
			credentialId: context.credentialId,
			credentialType: context.credentialType,
			consumerNodeType: context.consumer?.nodeType,
			projectId: context.projectId,
		};
	}

	if ('credential' in context && 'targetProjectId' in context) {
		return {
			credentialId: context.credential.id,
			credentialType: context.credential.type,
			projectId: context.targetProjectId,
		};
	}

	// A credential save or transfer returned above, so this is a credential import.
	if ('credential' in context) {
		return {
			credentialId: context.credential.id,
			credentialType: context.credential.type,
			projectId: context.projectId,
		};
	}

	const projectId = 'targetProjectId' in context ? context.targetProjectId : context.projectId;

	if (context.workflow.artifactKind === 'agent') {
		return { agentId: policedWorkflowId(context), agentName: context.workflow.name, projectId };
	}

	return {
		workflowId: policedWorkflowId(context),
		workflowName: context.workflow.name,
		projectId,
	};
}

export type DecisionAuditInput = {
	point: EnforcementPoint;
	context: AnyPolicyContext;
	/** Built from the checks that answered, so a partial run stays diagnosable. */
	decision: PolicyDecision;
	durationMs: number;
	checkIds: string[];
	/** Non-empty when a check did not answer, which blocks whatever the others said. */
	failures?: PolicyCheckFailure[];
};

export function decisionAudit({
	point,
	context,
	decision,
	durationMs,
	checkIds,
	failures = [],
}: DecisionAuditInput): PolicyDecisionAudit {
	return {
		point,
		outcome: failures.length > 0 ? 'checkFailure' : 'violation',
		durationMs,
		checkIds,
		violations: decision.violations.map(auditedViolation),
		policyVersions: decision.policyVersions,
		...(failures.length > 0 && {
			correlationIds: failures.map((failure) => failure.correlationId),
		}),
		...targetOf(context),
	};
}

/**
 * The actor as the log streaming event records it. `user` is always the accountable human, or
 * `null` when there is none, and stays a field of its own so the relay can redact it.
 */
export type AuditedActor =
	| { actorType: 'user'; user: UserLike }
	| { actorType: 'system'; user: null; systemReason: PolicySystemReason; executionId?: string };

export function auditedActor(actor: PolicyActor): AuditedActor {
	if (actor.kind === 'user') return { actorType: 'user', user: actor.user };

	return {
		actorType: 'system',
		user: null,
		systemReason: actor.reason,
		...(actor.executionId !== undefined && { executionId: actor.executionId }),
	};
}
