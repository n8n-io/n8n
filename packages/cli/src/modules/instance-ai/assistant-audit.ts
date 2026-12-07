import type { InstanceAiAutoApprovalDecider } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { isDeepStrictEqual } from 'node:util';
import type { JsonValue } from 'n8n-workflow';

/**
 * Helpers for the `n8n.audit.assistant.*` log streaming events. The events carry
 * ids and metadata only, never prompts, answers or credential data.
 */

/** `session`: the user chose "always allow" for the rest of the thread. */
export type AssistantApprovalScope = 'once' | 'session';

/** `user` answered a card. `judge` and `rule` are the deciders of Auto mode. */
export type AssistantApprovalDecider = 'user' | InstanceAiAutoApprovalDecider;

export interface AssistantApprovalDecision {
	approved: boolean;
	scope: AssistantApprovalScope;
	/** The answer of a domain-access or resource-access card, e.g. `allow_domain`. */
	decision?: string;
}

/**
 * The approval in the answer to a card, or `null` when the card does not ask
 * to approve an action. Question, credential and workflow setup cards collect
 * input, so they are not approvals. Takes the confirmation data or the resume
 * data of the answer: both use the same field names.
 */
export function approvalDecisionOf(answer: unknown): AssistantApprovalDecision | null {
	if (!isRecord(answer) || typeof answer.approved !== 'boolean') return null;
	if (
		answer.answers !== undefined ||
		answer.credentials !== undefined ||
		answer.nodeCredentials !== undefined ||
		answer.autoSetup !== undefined ||
		answer.action === 'apply'
	) {
		return null;
	}
	if (typeof answer.resourceDecision === 'string') {
		const decision = answer.resourceDecision;
		return {
			approved: decision !== 'denyOnce',
			scope: decision === 'allowForSession' ? 'session' : 'once',
			decision,
		};
	}
	if (typeof answer.domainAccessAction === 'string') {
		const decision = answer.domainAccessAction;
		// `allow_domain` and `allow_all` are saved as grants of the thread.
		return {
			approved: answer.approved,
			scope: decision === 'allow_once' ? 'once' : 'session',
			decision,
		};
	}
	if (isRecord(answer.credentialDestination)) {
		// An approved destination is saved as a grant of the thread.
		return { approved: answer.approved, scope: answer.approved ? 'session' : 'once' };
	}
	return { approved: answer.approved, scope: answer.scope === 'session' ? 'session' : 'once' };
}

/**
 * The URL without its user name, password, query and fragment, which can hold
 * secrets. A value that is not a URL is returned unchanged.
 */
export function urlWithoutSecrets<T extends string | null | undefined>(url: T): T | string {
	if (!url) return url;
	try {
		const parsed = new URL(url);
		return `${parsed.origin}${parsed.pathname}`;
	} catch {
		return url;
	}
}

/** The values that differ between two settings objects, as `{ from, to }`. A missing value is `null`. */
export function diffSettings(
	previous: Record<string, JsonValue | undefined>,
	next: Record<string, JsonValue | undefined>,
): Record<string, { from: JsonValue; to: JsonValue }> {
	const changes: Record<string, { from: JsonValue; to: JsonValue }> = {};
	for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
		const from = previous[key] ?? null;
		const to = next[key] ?? null;
		if (!isDeepStrictEqual(from, to)) changes[key] = { from, to };
	}
	return changes;
}
