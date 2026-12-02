export interface WriteRow {
	id: number;
	key: string;
	token: number;
	/** The `fencingToken` of the lease row at the insert; `null` when the row was gone. */
	storedToken: number | null;
	hostId: string;
	bootId: string;
	/** Commit time in ms; `null` on SQLite. */
	committedAt: number | null;
	recordedAt: number;
}

export interface ClaimRow {
	key: string;
	token: number;
	/** The session that made the claim. */
	sessionId: string;
	committedAt: number | null;
	recordedAt: number;
}

export interface LeaseRow {
	key: string;
	fencingToken: number;
	held: boolean;
}

export interface History {
	writes: WriteRow[];
	claims: ClaimRow[];
	leases: LeaseRow[];
	counter: number;
}

export type Rule =
	| 'token-shared'
	| 'stored-token-mismatch'
	| 'row-order'
	| 'write-after-claim'
	| 'above-stored-token'
	| 'above-counter';

export interface Violation {
	rule: Rule;
	key: string;
	detail: string;
}

/** The commit time of a row, or its recorded time on SQLite. */
export function time(row: { committedAt: number | null; recordedAt: number }): number {
	return row.committedAt ?? row.recordedAt;
}

function sharedTokens(writes: WriteRow[]): Violation[] {
	const owners = new Map<number, WriteRow>();
	const found: Violation[] = [];
	for (const row of writes) {
		const first = owners.get(row.token) ?? row;
		owners.set(row.token, first);
		if (first.key !== row.key || first.hostId !== row.hostId || first.bootId !== row.bootId) {
			found.push({
				rule: 'token-shared',
				key: row.key,
				detail: `token ${row.token} in write ${first.id} and write ${row.id}`,
			});
		}
	}
	return found;
}

function storedTokenMismatches(writes: WriteRow[]): Violation[] {
	return writes
		.filter((row) => row.storedToken !== row.token)
		.map((row) => ({
			rule: 'stored-token-mismatch',
			key: row.key,
			detail: `write ${row.id} has token ${row.token}, the lease row had ${row.storedToken}`,
		}));
}

function rowOrderBreaks(writes: WriteRow[]): Violation[] {
	const highest = new Map<string, WriteRow>();
	const found: Violation[] = [];
	for (const row of [...writes].sort((a, b) => a.id - b.id)) {
		const top = highest.get(row.key);
		if (top && row.token < top.token) {
			found.push({
				rule: 'row-order',
				key: row.key,
				detail: `write ${row.id} has token ${row.token} after write ${top.id} with token ${top.token}`,
			});
		} else {
			highest.set(row.key, row);
		}
	}
	return found;
}

function writesAfterClaim(writes: WriteRow[], claims: ClaimRow[]): Violation[] {
	const found: Violation[] = [];
	for (const row of writes) {
		const newer = claims.find(
			(claim) => claim.key === row.key && claim.token > row.token && time(claim) < time(row),
		);
		if (newer) {
			found.push({
				rule: 'write-after-claim',
				key: row.key,
				detail: `write ${row.id} with token ${row.token} is later than the claim of token ${newer.token}`,
			});
		}
	}
	return found;
}

function endStateBreaks({ writes, leases, counter }: History): Violation[] {
	const highest = new Map<string, number>();
	for (const row of writes) highest.set(row.key, Math.max(highest.get(row.key) ?? 0, row.token));

	const found: Violation[] = [];
	for (const lease of leases) {
		const written = highest.get(lease.key) ?? 0;
		if (lease.held && written > lease.fencingToken) {
			found.push({
				rule: 'above-stored-token',
				key: lease.key,
				detail: `written token ${written}, stored token ${lease.fencingToken}`,
			});
		}
	}
	for (const [key, written] of highest) {
		if (written > counter) {
			found.push({
				rule: 'above-counter',
				key,
				detail: `written token ${written}, counter ${counter}`,
			});
		}
	}
	return found;
}

export function violations(history: History): Violation[] {
	return [
		...sharedTokens(history.writes),
		...storedTokenMismatches(history.writes),
		...rowOrderBreaks(history.writes),
		...writesAfterClaim(history.writes, history.claims),
		...endStateBreaks(history),
	];
}
