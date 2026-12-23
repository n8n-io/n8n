const MINUTE_MS = 60_000;

const FRESH_FOR_MS = 60 * MINUTE_MS;
const FRESH_JITTER = 0.1;

const RETRY_BASE_MS = MINUTE_MS;
const RETRY_MAX_MS = 30 * MINUTE_MS;
const RETRY_JITTER = 0.2;

/** Spreads the requests of many instances, so that they do not all arrive at the same time. */
function withJitter(ms: number, ratio: number, random: () => number): number {
	return ms * (1 + ratio * (2 * random() - 1));
}

/** When a catalog that was just confirmed becomes stale. */
export function nextFreshUntil(now: number, random: () => number = Math.random): number {
	return now + withJitter(FRESH_FOR_MS, FRESH_JITTER, random);
}

/** When to try again after `failureCount` failures in a row (1 for the first failure). */
export function nextRetryAt(
	now: number,
	failureCount: number,
	random: () => number = Math.random,
): number {
	// The cap on doublings only keeps `2 **` finite. The delay reaches its maximum long before.
	const doublings = Math.min(Math.max(failureCount - 1, 0), 10);
	const delay = Math.min(RETRY_BASE_MS * 2 ** doublings, RETRY_MAX_MS);
	return now + withJitter(delay, RETRY_JITTER, random);
}
