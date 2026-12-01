import { Time } from '@n8n/constants';
import type { PolicyViolation } from '@n8n/decorators';
import { hasPolicyRefusalMarker } from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import type { Response } from 'express';

/** `enforce*` only throws when something objected, so an empty list is a bug, not a case. */
export type NonEmptyViolations = [PolicyViolation, ...PolicyViolation[]];

/** Narrows a decision's violations to something `PolicyViolationError` will accept. */
export const hasViolations = (violations: PolicyViolation[]): violations is NonEmptyViolations =>
	violations.length > 0;

function summarize(violations: NonEmptyViolations): string {
	if (violations.length === 1) return violations[0].message;

	return `Blocked by policy: ${violations.map((v) => v.message).join('; ')}`;
}

/**
 * The time at which a retry can succeed: the latest reset of all violations. Undefined when
 * one violation does not reset, because a retry after the others reset still fails.
 */
function resolveResetTime(violations: NonEmptyViolations): Date | undefined {
	let latest = -Infinity;
	for (const violation of violations) {
		if (violation.resetsAt === undefined) return undefined;
		const timestamp = Date.parse(violation.resetsAt);
		if (Number.isNaN(timestamp)) return undefined;
		latest = Math.max(latest, timestamp);
	}
	return new Date(latest);
}

/**
 * Thrown by every `enforce*` method when a policy blocks an action.
 *
 * `UserError` so the execution path treats a blocked run as non-retryable, plus the
 * `httpStatusCode`/`errorCode` pair `classifyRestError` looks for so `meta` — and with it the
 * violations — reaches the REST body. Extending `ResponseError` would lose the first.
 */
export class PolicyViolationError extends UserError {
	readonly violations: PolicyViolation[];

	/** When every violation resets, the time at which a retry can succeed. */
	readonly resetsAt: Date | undefined;

	/**
	 * 429 when every violation resets, so the caller can retry later. Otherwise 403: the
	 * caller is authenticated and understood, policy forbids the action.
	 */
	readonly httpStatusCode: 403 | 429;

	readonly errorCode: 403 | 429;

	readonly meta: { violations: PolicyViolation[] };

	/**
	 * An own property, so it survives the flattening that execution failure
	 * serialization does to errors — where `instanceof` no longer holds. Read it
	 * through {@link isPolicyRefusal}, never directly.
	 */
	readonly isPolicyRefusal = true;

	/**
	 * @param violations All of them, not just the first — a user fixing a workflow deserves the
	 * whole list.
	 * @param message Overrides the derived summary when the call site can say more.
	 */
	constructor(violations: NonEmptyViolations, message = summarize(violations)) {
		// `warning`, not `UserError`'s default `info`, matching 4xx `ResponseError`s.
		super(message, { level: 'warning' });

		// Copied: the error outlives the aggregation that produced the list.
		this.violations = [...violations];
		this.meta = { violations: this.violations };
		this.resetsAt = resolveResetTime(violations);
		this.httpStatusCode = this.resetsAt ? 429 : 403;
		this.errorCode = this.httpStatusCode;
	}

	/** The seconds until {@link resetsAt}, for a `Retry-After` header. Never negative. */
	retryAfterSeconds(now = Date.now()): number | undefined {
		if (!this.resetsAt) return undefined;

		return Math.ceil(Math.max(0, this.resetsAt.getTime() - now) / Time.seconds.toMilliseconds);
	}
}

/** Tells an HTTP caller when to retry a refusal that resets. Does nothing for other errors. */
export function setRetryAfterHeader(res: Response, error: Error): void {
	if (!(error instanceof PolicyViolationError) || res.headersSent) return;

	const retryAfter = error.retryAfterSeconds();
	if (retryAfter !== undefined) res.setHeader('Retry-After', String(retryAfter));
}

/**
 * Whether an error is a policy refusal, including one flattened into a plain
 * object by execution failure serialization, where `instanceof` no longer holds.
 *
 * The default way to ask. Use `instanceof` only where the typed instance itself
 * is needed, e.g. to read {@link PolicyViolationError.violations}.
 */
export function isPolicyRefusal(error: unknown): boolean {
	return error instanceof PolicyViolationError || hasPolicyRefusalMarker(error);
}

/** Bounds the `cause` walk, so a cyclic chain cannot loop. */
const MAX_CAUSE_DEPTH = 5;

/** The violations of a refusal, also when a node error wraps it as its `cause`. */
export function findPolicyViolations(error: unknown): NonEmptyViolations | undefined {
	let current = error;
	for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
		if (current instanceof PolicyViolationError && hasViolations(current.violations)) {
			return current.violations;
		}
		current = current.cause;
	}
	return undefined;
}
