import {
	POLICY_VIOLATION_KIND,
	POLICY_VIOLATION_MANAGED_BY,
	POLICY_VIOLATION_SUBJECT_TYPE,
	policyViolationSchema,
	type PolicyViolation,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { hasPolicyRefusalMarker } from 'n8n-workflow';

import { ASK_USER_TOOL_ID, DOMAIN_TOOL_IDS } from '../tool-ids';

const SUBJECT_LABELS = new Map<string, string>([
	[POLICY_VIOLATION_SUBJECT_TYPE.nodeType, 'Node type'],
	[POLICY_VIOLATION_SUBJECT_TYPE.credentialType, 'Credential type'],
]);

// `scope` is an open string. An unknown value gets no location rather than a wrong one.
const SCOPE_LOCATIONS = new Map<string, string>([
	['instance', 'policy set on this instance'],
	['project', 'policy set in this project'],
]);

const RESTRICTED_TYPE_GUIDANCE =
	'For a restricted node or credential type, tell the user that the type is restricted on this instance or in this project. ' +
	'Use the word "restricted", not "blocked", and do not mention rule ids or opt-in. ' +
	`Write this as the last text before you call ${ASK_USER_TOOL_ID}. ` +
	`Then ask with one ${ASK_USER_TOOL_ID} single-choice question for each type. Offer up to 3 allowed alternatives found by running ${DOMAIN_TOOL_IDS.SEARCH_NODES} through call_tool, or another credential type that the node supports. ` +
	'Do not add "Something else" and do not set `required`. Build with the answers. ' +
	`If the user skips the question, do not pick an alternative, even when the ${ASK_USER_TOOL_ID} result says to assume a default. ` +
	'Leave that step out, build the rest, and tell the user what is missing.';

const NO_QUIET_REPLACEMENT =
	'Do not use it, and do not use another node or credential type in its place without asking the user.';

export const RESTRICTED_NODE_TYPE_NEXT_STEP = `A policy restricts this node type. ${NO_QUIET_REPLACEMENT} ${RESTRICTED_TYPE_GUIDANCE}`;

// Every result that sets one of these steps also returns `violations`, one for each restricted type.
const restrictedTypes = (restricted: string) =>
	`A policy restricts ${restricted}. \`violations\` gives the reason for each type.`;

const restrictedTypesNextStep = (restricted: string) =>
	`${restrictedTypes(restricted)} If the task needs one of them: ${NO_QUIET_REPLACEMENT} ${RESTRICTED_TYPE_GUIDANCE}`;

const RESTRICTED_NODE_MATCHES = 'the node types in `restrictedMatches`';

export const RESTRICTED_MATCHES_NEXT_STEP = restrictedTypesNextStep(RESTRICTED_NODE_MATCHES);

export const RESTRICTED_CREDENTIAL_MATCHES_NEXT_STEP = restrictedTypesNextStep(
	'the credential types in `restrictedMatches`',
);

export const UNAVAILABLE_CREDENTIALS_NEXT_STEP = restrictedTypesNextStep(
	'the credential types of the credentials marked `unavailable`',
);

export const RESTRICTED_CREDENTIAL_TYPE_NEXT_STEP = restrictedTypesNextStep(
	'the credential type in `restrictedType`',
);

// The gateway list has no `restrictedMatches`: the violations name the restricted types.
export const RESTRICTED_GATEWAY_CREDENTIAL_TYPES_NEXT_STEP = restrictedTypesNextStep(
	'the credential types that `violations` names',
);

const REPORT_RESTRICTION =
	'Do not use it, and do not use another node type in its place. ' +
	'Report that the type is restricted on this instance or in this project.';

export const RESTRICTED_NODE_TYPE_REPORT_STEP = `A policy restricts this node type. ${REPORT_RESTRICTION}`;

export const RESTRICTED_MATCHES_REPORT_STEP = `${restrictedTypes(RESTRICTED_NODE_MATCHES)} If the task needs one of them: ${REPORT_RESTRICTION}`;

const RESTRICTED_TYPE_KINDS = new Set<string>([
	POLICY_VIOLATION_KIND.nodeTypeUnavailable,
	POLICY_VIOLATION_KIND.credentialTypeUnavailable,
]);

/**
 * `null` only when the error is not a policy refusal. A refusal with missing or malformed
 * violations still gives a list (the valid ones, can be empty), so it stays a refusal.
 */
export function parsePolicyRefusal(error: unknown): PolicyViolation[] | null {
	if (!hasPolicyRefusalMarker(error) || !isRecord(error)) return null;
	if (!Array.isArray(error.violations)) return [];
	return error.violations.flatMap((violation: unknown) => {
		const parsed = policyViolationSchema.safeParse(violation);
		return parsed.success ? [parsed.data] : [];
	});
}

function describeViolation(violation: PolicyViolation): string {
	const label = SUBJECT_LABELS.get(violation.subjectType ?? '') ?? 'Subject';
	const blocked = violation.subject ? `${label} "${violation.subject}"` : violation.message;
	const location =
		violation.managedBy === POLICY_VIOLATION_MANAGED_BY.n8n
			? 'policy set by n8n'
			: SCOPE_LOCATIONS.get(violation.scope ?? '');
	return location ? `- ${blocked} (${location})` : `- ${blocked}`;
}

/**
 * Send this text only in a tool result, never in the system prompt or a tool description:
 * the prompt cache must stay valid.
 */
export function policyRefusalGuidance(violations: PolicyViolation[]): string {
	const hasRestrictedType = violations.some((violation) =>
		RESTRICTED_TYPE_KINDS.has(violation.kind),
	);
	return [
		...(violations.length > 0
			? ['A policy blocked this:', ...violations.map(describeViolation)]
			: ['A policy blocked this.']),
		`Do not work around the policy. Tell the user what is blocked and where the policy is set. If the user has a choice to make, ask with ${ASK_USER_TOOL_ID}.`,
		...(hasRestrictedType ? [RESTRICTED_TYPE_GUIDANCE] : []),
	].join('\n');
}
