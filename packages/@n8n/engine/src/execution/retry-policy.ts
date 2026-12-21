import type { RetryPolicy } from '../graph';
import type { RetryDecision } from './retry-decision';

/**
 * Whether a failed step runs again under `policy`. The step runs again while
 * its attempts are below the policy's limit. `attempt` counts every run of the
 * step, the first one included.
 */
export function shouldRetry(policy: RetryPolicy, attempt: number): boolean {
	return retries(policy) && attempt < policy.stopAfter.attempts;
}

/** When the next run of a failed step starts, as ISO-8601. */
export function nextRunAt(policy: RetryPolicy, now = Date.now()): string {
	return new Date(now + (policy.initialDelayMs ?? 0)).toISOString();
}

/** Runs a failed step again by the retry policy of its node. A node without a policy never retries. */
export const retryByNodePolicy: RetryDecision = ({ retryPolicy }, { attempt }) =>
	retryPolicy && shouldRetry(retryPolicy, attempt) ? nextRunAt(retryPolicy) : undefined;

function retries(policy: RetryPolicy): boolean {
	switch (policy.retryOn) {
		case 'any-error':
			return true;
		default:
			// A stored record from a later engine version. Not running again is
			// the safe choice for an error class that this version cannot match.
			return false;
	}
}
