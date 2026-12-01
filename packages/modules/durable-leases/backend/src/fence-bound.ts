import type { LeaseTimings } from './lease-timings';

export type FenceBound =
	| { type: 'none' }
	| { type: 'transaction'; timeoutMs: number }
	| { type: 'session-remaining' };

// `transaction_timeout` exists from Postgres 17.
export const TRANSACTION_TIMEOUT_MIN_VERSION = 170000;

export function chooseFenceBound(
	serverVersion: number | undefined,
	timings: Pick<LeaseTimings, 'leaseSeconds' | 'marginSeconds'>,
): FenceBound {
	if (serverVersion === undefined) return { type: 'none' };
	if (serverVersion < TRANSACTION_TIMEOUT_MIN_VERSION) return { type: 'session-remaining' };
	return {
		type: 'transaction',
		timeoutMs: (timings.leaseSeconds - timings.marginSeconds) * 1000,
	};
}
