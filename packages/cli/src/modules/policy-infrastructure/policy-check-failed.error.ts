import type { EnforcementPoint } from '@n8n/decorators';
import { OperationalError } from '@n8n/errors';

/**
 * A check broke, so the action is blocked. Not knowing whether a policy allows something is not
 * the same as it being allowed.
 *
 * Deliberately opaque: check internals never reach `violations` or a response body, since an
 * infrastructure fault rendered as a policy rule is something a user would try to satisfy. The
 * correlation ids tie the response back to the server logs holding the real errors.
 */
export class PolicyCheckFailedError extends OperationalError {
	readonly httpStatusCode = 503;

	readonly errorCode = 503;

	readonly meta: { correlationIds: string[] };

	/** Own and enumerable, so it outlives a spread into a plain object, where `instanceof` fails. */
	readonly isPolicyCheckFailure = true;

	constructor(point: EnforcementPoint, correlationIds: string[]) {
		super(`Could not verify policy for ${point}, so the action was blocked`);

		this.meta = { correlationIds };
	}
}

/** Whether an error is a failed policy check, also one flattened into a plain object. */
export function isPolicyCheckFailure(error: unknown): boolean {
	return (
		error instanceof PolicyCheckFailedError ||
		(typeof error === 'object' &&
			error !== null &&
			Object.hasOwn(error, 'isPolicyCheckFailure') &&
			'isPolicyCheckFailure' in error &&
			error.isPolicyCheckFailure === true)
	);
}
