import type { Logger } from '@n8n/backend-common';

import { isPolicyCheckFailure } from './policy-check-failed.error';
import { isPolicyRefusal } from './policy-violation.error';

/**
 * Whether an error blocked an action because of policy: either a policy refusal
 * or a failed policy check, including flattened execution errors.
 */
export function isPolicyError(error: unknown): boolean {
	return isPolicyRefusal(error) || isPolicyCheckFailure(error);
}

/**
 * Logs the correlation IDs when an error came from a failed policy check.
 */
export function logPolicyCheckFailure(error: unknown, logger: Pick<Logger, 'error'>): void {
	if (isPolicyCheckFailure(error)) {
		logger.error(
			`Correlation IDs of the failed policy checks: ${error.meta.correlationIds.join(', ')}`,
		);
	}
}
