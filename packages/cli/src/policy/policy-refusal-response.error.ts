import { ResponseError } from '@n8n/errors';

import { PolicyCheckFailedError } from './policy-check-failed.error';
import { PolicyViolationError } from './policy-violation.error';

export const POLICY_REFUSAL_CODE = 'policy_refusal';

export class PolicyRefusalResponseError extends ResponseError {
	override readonly meta = { code: POLICY_REFUSAL_CODE };

	constructor(
		message: string,
		httpStatusCode: 403 | 429 | 503,
		private readonly retryAfter?: number,
	) {
		super(message, httpStatusCode);
		this.name = 'PolicyRefusalResponseError';
	}

	retryAfterSeconds(): number | undefined {
		return this.retryAfter;
	}
}

/** A policy error as a caller who is not logged in may see it: message only, no rule or project IDs. */
export function toPublicPolicyResponseError(error: Error): PolicyRefusalResponseError | undefined {
	if (error instanceof PolicyViolationError) {
		return new PolicyRefusalResponseError(
			error.message,
			error.httpStatusCode,
			error.retryAfterSeconds(),
		);
	}

	if (error instanceof PolicyCheckFailedError) {
		return new PolicyRefusalResponseError(
			'Could not verify policy, so the action was blocked',
			503,
		);
	}

	return undefined;
}
