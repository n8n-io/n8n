import type { LeaseStatusRow } from '@n8n/db';
import type { LeaseKindName, LeaseKey, LeaseStatus } from '@n8n/leases';

function stateAndDetailOf(
	row: LeaseStatusRow,
	maxFailedStarts: number | null,
): Pick<LeaseStatus, 'state' | 'detail'> {
	if (row.holderLive) {
		if (row.revoked) return { state: 'held', detail: 'handing-over' };
		if (row.ready) return { state: 'held', detail: 'ready' };
		return { state: 'pending', detail: 'starting' };
	}
	if (maxFailedStarts !== null && row.failedStartAttempts >= maxFailedStarts) {
		return { state: 'failing', detail: 'exhausted' };
	}
	if (row.failedStartAttempts > 0 || row.lastError !== null) {
		return { state: 'failing', detail: 'backoff' };
	}
	return { state: 'pending', detail: 'unclaimed' };
}

export function leaseStatusOf<K extends LeaseKindName>(
	row: LeaseStatusRow,
	maxFailedStarts: number | null,
): LeaseStatus<K> {
	return {
		// A stored row of kind `K` has all key fields of `K`.
		key: row.key as unknown as LeaseKey<K>,
		...stateAndDetailOf(row, maxFailedStarts),
		attempts: row.failedStartAttempts,
		lastError: row.lastError,
		holder: row.holderLive ? row.holderHostId : null,
		fencingToken: row.fencingToken,
	};
}
