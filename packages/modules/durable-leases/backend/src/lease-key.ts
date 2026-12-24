import { LEASE_KEY_COLUMNS, type LeaseKeyColumn, type StoredLeaseKey } from '@n8n/db';
import type { LeaseKeyFields } from '@n8n/leases';

type SameMembers<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

// Fails to compile when a key field has no column, or a column has no key field.
const keyColumnsMatchKeyFields: SameMembers<LeaseKeyColumn, keyof LeaseKeyFields> = true;
void keyColumnsMatchKeyFields;

/** Returns a string that identifies `key` within its kind. Use it only as a Map or Set key in this process. */
export function canonicalLeaseKey(key: StoredLeaseKey): string {
	return JSON.stringify(LEASE_KEY_COLUMNS.map((column) => key[column] ?? null));
}

/** Returns only the key fields of `key`, so that other properties of a kind's key object do not reach storage. */
export function toStoredLeaseKey(key: Partial<LeaseKeyFields>): StoredLeaseKey {
	const stored: StoredLeaseKey = {};
	for (const column of LEASE_KEY_COLUMNS) {
		const value = key[column];
		if (value !== undefined) stored[column] = value;
	}
	return stored;
}
