import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource, QueryFailedError } from '@n8n/typeorm';
import type {
	EntityManager,
	QueryBuilder,
	SelectQueryBuilder,
	UpdateQueryBuilder,
} from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import chunk from 'lodash/chunk';

import { Lease, LeaseSession } from '../entities';
import {
	dbClockNowLiteral,
	dbStatementStartLiteral,
	dbStatementStartPlusMsLiteral,
	dbTxNowLiteral,
	parseDbTime,
} from '../utils/dialect-time';
import { BaseRepository } from './base-repository';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class LeaseTable extends BaseRepository<Lease> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Lease, dataSource.manager, transactionRunner);
	}
}

/** The columns that hold the key fields of a lease, in canonical order. */
export const LEASE_KEY_COLUMNS = ['workflowId', 'nodeId'] as const;

export type LeaseKeyColumn = (typeof LEASE_KEY_COLUMNS)[number];

/** The key of a stored lease. A field that the key does not use is null in its column. */
export type StoredLeaseKey = Partial<Record<LeaseKeyColumn, string>>;

export interface StoredLeaseRef {
	id: number;
	key: StoredLeaseKey;
}

export interface ClaimableFilter {
	leaseKind: string;
	claimingSessionId: string;
	maxFailedStartAttempts: number | null;
	/** Must hold every key that runs in the claiming process, because rows of its own session are claimable. */
	excludedKeys: readonly StoredLeaseKey[];
	handoverSeconds: number;
}

export interface ClaimableLease {
	id: number;
	key: StoredLeaseKey;
	data: Record<string, unknown>;
	failedStartAttempts: number;
	revokedAt: Date | null;
	lockedAt: Date;
	/** True when the claiming session already held the row, which then had no holder. */
	stranded: boolean;
}

export interface LeaseAssignment {
	id: number;
	fencingToken: number;
	failedStartAttempts: number;
	backoffSeconds: number;
}

export interface LeaseHolderFence {
	leaseKind: string;
	id: number;
	leaseSessionId: string;
	fencingToken: number;
}

export type LeaseHoldEnding =
	| { type: 'released' }
	| { type: 'start-failed'; error: string }
	| { type: 'start-given-back' }
	| { type: 'run-failed'; error: string; backoffSeconds: number };

export type FencedTransactionLimits =
	| { transactionTimeoutMs: number }
	| { statementTimeoutMs: number; idleInTransactionTimeoutMs: number };

export interface HeldLeaseToken {
	id: number;
	fencingToken: number;
	revoked: boolean;
}

export interface DesiredLease {
	key: StoredLeaseKey;
	data: Record<string, unknown>;
	dataHash: string;
}

export interface StoredLeaseDigest {
	key: StoredLeaseKey;
	dataHash: string;
	removed: boolean;
	held: boolean;
	revoked: boolean;
}

export interface LeaseStatusRow {
	key: StoredLeaseKey;
	fencingToken: number;
	failedStartAttempts: number;
	lastError: string | null;
	ready: boolean;
	revoked: boolean;
	/** The `hostId` of the row's session, or null when the row has no session row. */
	holderHostId: string | null;
	/** True when the row's session has not expired by the database clock. */
	holderLive: boolean;
}

export interface LeaseRemovalResult {
	deleted: StoredLeaseKey[];
	marked: StoredLeaseKey[];
	skipped: StoredLeaseKey[];
}

// Each key adds one OR term, and SQLite limits the depth of an expression tree to 1000.
const KEY_QUERY_CHUNK_SIZE = 500;

const INSERT_CHUNK_SIZE = 100;

const REPLACE_CHUNK_SIZE = 100;

const MARK_LOCK_TIMEOUT_MS = 2000;

// Length of the lastError column.
const LAST_ERROR_MAX_LENGTH = 2048;

const isLockTimeoutError = (error: unknown): boolean => {
	if (!(error instanceof QueryFailedError)) return false;
	const driverError: unknown = error.driverError;
	return (
		typeof driverError === 'object' &&
		driverError !== null &&
		'code' in driverError &&
		driverError.code === '55P03'
	);
};

const assertNonNegativeSafeInteger = (value: number, name: string) => {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new UnexpectedError(`${name} must be a non-negative safe integer`);
	}
};

const assertPositiveSafeInteger = (value: number, name: string) => {
	if (!Number.isSafeInteger(value) || value <= 0) {
		throw new UnexpectedError(`${name} must be a positive safe integer`);
	}
};

const keyOf = (row: Pick<Lease, LeaseKeyColumn>): StoredLeaseKey => {
	const key: StoredLeaseKey = {};
	for (const column of LEASE_KEY_COLUMNS) {
		const value = row[column];
		if (value !== null) key[column] = value;
	}
	return key;
};

const refOf = (row: Pick<Lease, 'id' | LeaseKeyColumn>): StoredLeaseRef => ({
	id: row.id,
	key: keyOf(row),
});

const keyColumnValues = (key: StoredLeaseKey) =>
	Object.fromEntries(LEASE_KEY_COLUMNS.map((column) => [column, key[column] ?? null])) as Record<
		LeaseKeyColumn,
		string | null
	>;

const aliasedKeyColumn = (column: LeaseKeyColumn) => `l.${column}`;

const unaliasedKeyColumn = (column: LeaseKeyColumn) => `"${column}"`;

/** Builds a condition that matches the rows with one of `keys`: a field that a key uses must equal its column, and a field that it does not use needs a null column. */
const keysMatch = (
	keys: readonly StoredLeaseKey[],
	columnOf: (column: LeaseKeyColumn) => string,
): { condition: string; parameters: Record<string, string> } => {
	if (keys.length === 0) return { condition: '1 = 0', parameters: {} };
	const parameters: Record<string, string> = {};
	const alternatives = keys.map((key, index) =>
		LEASE_KEY_COLUMNS.map((column) => {
			const value = key[column];
			if (value === undefined) return `${columnOf(column)} IS NULL`;
			const parameter = `key${index}${column}`;
			parameters[parameter] = value;
			return `${columnOf(column)} = :${parameter}`;
		}).join(' AND '),
	);
	return { condition: `((${alternatives.join(') OR (')}))`, parameters };
};

@Service()
export class LeaseRepository {
	private readonly table: LeaseTable;

	private readonly isPostgres: boolean;

	private readonly tableName: string;

	constructor(
		dataSource: DataSource,
		private readonly transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new LeaseTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
		this.tableName = dataSource.driver.escape(`${config.tablePrefix}lease`);
	}

	/** Returns true when the session can claim at least one lease of the kind now; takes no lock; on Postgres the database cancels the read after `timeoutMs`. */
	async hasClaimableWithoutLocking(
		filter: ClaimableFilter,
		timeoutMs: number,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.readWithin(timeoutMs, ctx, async (readCtx) => {
			const query = this.table
				.managerFor(readCtx)
				.createQueryBuilder(Lease, 'l')
				.select('1', 'found');
			this.whereClaimable(query, filter);
			const row = await query.limit(1).getRawOne();
			return row !== undefined;
		});
	}

	/** Locks and returns up to `limit` claimable leases, never-attempted first, then by next attempt time and ID, each with the database time of this statement. */
	async lockAndFetchClaimable(
		filter: ClaimableFilter,
		limit: number,
		ctx: OperationContext,
	): Promise<ClaimableLease[]> {
		assertPositiveSafeInteger(limit, 'limit');
		const query = this.table.managerFor(ctx).createQueryBuilder(Lease, 'l');
		this.whereClaimable(query, filter);
		query
			.orderBy('l.nextStartAttemptAt', 'ASC', 'NULLS FIRST')
			.addOrderBy('l.id', 'ASC')
			.limit(limit);
		// SQLite has no row locks; its write transactions run one claim after another.
		if (this.isPostgres) {
			query.setLock('pessimistic_write').setOnLocked('skip_locked');
		}
		query.addSelect(dbStatementStartLiteral(this.isPostgres), 'lockedAt');
		const { entities, raw } = await query.getRawAndEntities<{ lockedAt: Date | string }>();
		if (raw.length === 0) return [];
		const lockedAt = parseDbTime(raw[0].lockedAt);
		return entities.map((row) => ({
			...refOf(row),
			data: row.data,
			failedStartAttempts: row.failedStartAttempts,
			revokedAt: row.revokedAt,
			lockedAt,
			stranded: row.leaseSessionId === filter.claimingSessionId,
		}));
	}

	/** Gives each lease to the session with its new token and attempt count, and delays its next attempt by its backoff; the caller must hold the row locks from lockAndFetchClaimable in the same transaction. */
	async assignToSession(
		leaseKind: string,
		leaseSessionId: string,
		assignments: readonly LeaseAssignment[],
		ctx: OperationContext,
	): Promise<void> {
		for (const assignment of assignments) {
			assertNonNegativeSafeInteger(assignment.fencingToken, 'fencingToken');
			assertNonNegativeSafeInteger(assignment.failedStartAttempts, 'failedStartAttempts');
			// The backoff goes into the SQL text as a literal, not as a bound parameter.
			if (!Number.isFinite(assignment.backoffSeconds) || assignment.backoffSeconds < 0) {
				throw new UnexpectedError('backoffSeconds must be finite and non-negative');
			}
		}
		const manager = this.table.managerFor(ctx);
		for (const assignment of assignments) {
			const query = manager
				.createQueryBuilder()
				.update(Lease)
				.set({
					leaseSessionId,
					fencingToken: assignment.fencingToken,
					claimedAt: () => dbStatementStartLiteral(this.isPostgres),
					readyAt: null,
					revokedAt: null,
					failedStartAttempts: assignment.failedStartAttempts,
					nextStartAttemptAt: () =>
						dbStatementStartPlusMsLiteral(this.isPostgres, assignment.backoffSeconds * 1000),
				});
			// The caller holds the row locks from lockAndFetchClaimable, so the ID alone selects the row.
			this.whereIdMatches(query, leaseKind, assignment.id);
			const result = await query.execute();
			if (result.affected !== 1) {
				throw new UnexpectedError(`Lease ${assignment.id} of kind ${leaseKind} was not assigned`);
			}
		}
	}

	/** Marks a held lease ready and clears its failures; returns false when the fence does not match, the lease is revoked or the session expired. */
	async markReadyIfStillHeld(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertNonNegativeSafeInteger(fence.fencingToken, 'fencingToken');
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(Lease)
			.set({
				readyAt: () => dbStatementStartLiteral(this.isPostgres),
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			});
		this.whereFenceMatches(query, fence);
		const result = await query
			.andWhere('"revokedAt" IS NULL')
			.andWhere(`EXISTS ${this.sessionAliveSubquery(query, '"leaseSessionId"')}`)
			.execute();
		return result.affected === 1;
	}

	/** Removes the holder when the fence matches and writes the row as the ending decides; deletes the row instead when sync marked it removed; on Postgres the database ends a release that waits or idles longer than `timeoutMs`. */
	async releaseIfStillHeld(
		fence: LeaseHolderFence,
		ending: LeaseHoldEnding,
		timeoutMs: number,
		ctx: OperationContext,
	): Promise<boolean> {
		assertNonNegativeSafeInteger(fence.fencingToken, 'fencingToken');
		if (
			ending.type === 'run-failed' &&
			(!Number.isFinite(ending.backoffSeconds) || ending.backoffSeconds < 0)
		) {
			// The backoff goes into the SQL text as a literal, so it is validated first.
			throw new UnexpectedError('backoffSeconds must be finite and non-negative');
		}
		return await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			await this.limitFencedTransaction(
				{ statementTimeoutMs: timeoutMs, idleInTransactionTimeoutMs: timeoutMs },
				txCtx,
			);
			const lockQuery = manager
				.createQueryBuilder(Lease, 'l')
				.select(['l.id', 'l.removedAt', 'l.revokedAt', 'l.readyAt'])
				.where(
					'l.leaseKind = :leaseKind AND l.id = :id AND l.leaseSessionId = :leaseSessionId AND l.fencingToken = :fencingToken',
					fence,
				);
			// FOR NO KEY UPDATE does not wait on the FOR KEY SHARE fence checks of other transactions.
			if (this.isPostgres) {
				lockQuery.setLock('for_no_key_update');
			}
			const row = await lockQuery.getOne();
			if (row?.removedAt) {
				await manager
					.createQueryBuilder()
					.delete()
					.from(Lease)
					.where('"leaseKind" = :leaseKind AND "id" = :id', fence)
					.execute();
				return true;
			}
			// The holder's failure does not apply to a row that sync reset, and a row marked ready had no failed start.
			const overridden = row?.revokedAt || (row?.readyAt && ending.type === 'start-failed');
			const effective: LeaseHoldEnding = overridden ? { type: 'released' } : ending;
			const query = manager
				.createQueryBuilder()
				.update(Lease)
				.set(this.getColumnValuesToReleaseWithEnding(effective));
			this.whereFenceMatches(query, fence);
			const result = await query.execute();
			return result.affected === 1;
		});
	}

	/** Deletes the rows of the session that sync marked removed, writes the start failure on the rows of `startFailed`, and gives back the other rows. */
	async releaseAllOfSession(
		leaseKind: string,
		leaseSessionId: string,
		startFailed: {
			fencingTokens: readonly number[];
			error: string;
		} | null,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.runInTransaction(ctx, async (manager) => {
			// A row under a holder's FOR KEY SHARE fence is skipped here and given back by the last update, which keeps its removal mark.
			const removed = this.sessionRowIds(manager, leaseKind, leaseSessionId, 'pessimistic_write');
			removed.andWhere('l.removedAt IS NOT NULL');
			await manager
				.createQueryBuilder()
				.delete()
				.from(Lease)
				.where(`"id" IN (${removed.getQuery()})`, removed.getParameters())
				.execute();
			if (startFailed !== null && startFailed.fencingTokens.length > 0) {
				const failed = this.sessionRowIds(manager, leaseKind, leaseSessionId, 'for_no_key_update');
				// Fencing tokens never repeat within a kind, so a token names one claim of one row.
				failed.andWhere('l.fencingToken IN (:...failedTokens)', {
					failedTokens: startFailed.fencingTokens,
				});
				// The holder's failure does not apply to a row that sync reset, and a row marked ready had no failed start.
				failed.andWhere('l.revokedAt IS NULL');
				failed.andWhere('l.readyAt IS NULL');
				await manager
					.createQueryBuilder()
					.update(Lease)
					.set(
						this.getColumnValuesToReleaseWithEnding({
							type: 'start-failed',
							error: startFailed.error,
						}),
					)
					.where(`"id" IN (${failed.getQuery()})`, failed.getParameters())
					.execute();
			}
			const rest = this.sessionRowIds(manager, leaseKind, leaseSessionId, 'for_no_key_update');
			await manager
				.createQueryBuilder()
				.update(Lease)
				.set(this.getColumnValuesToReleaseWithEnding({ type: 'start-given-back' }))
				.where(`"id" IN (${rest.getQuery()})`, rest.getParameters())
				.execute();
		});
	}

	/** Selects the IDs of the rows of the session; on Postgres it locks them and skips rows that another transaction locks. */
	private sessionRowIds(
		manager: EntityManager,
		leaseKind: string,
		leaseSessionId: string,
		lock: 'pessimistic_write' | 'for_no_key_update',
	): SelectQueryBuilder<Lease> {
		const query = manager
			.createQueryBuilder(Lease, 'l')
			.select('l.id')
			.where('l.leaseKind = :leaseKind AND l.leaseSessionId = :leaseSessionId', {
				leaseKind,
				leaseSessionId,
			});
		if (this.isPostgres) query.setLock(lock).setOnLocked('skip_locked');
		return query;
	}

	private getColumnValuesToReleaseWithEnding(
		ending: LeaseHoldEnding,
	): QueryDeepPartialEntity<Lease> {
		const cleared = { leaseSessionId: null, readyAt: null };
		switch (ending.type) {
			case 'released':
				return cleared;
			case 'start-failed':
				return {
					...cleared,
					// Postgres text columns reject NUL characters.
					lastError: ending.error.replaceAll('\u0000', '').slice(0, LAST_ERROR_MAX_LENGTH),
					lastErrorAt: () => dbStatementStartLiteral(this.isPostgres),
				};
			case 'start-given-back':
				// The holder never had a fair start, so the attempt is not counted against the lease.
				return {
					...cleared,
					failedStartAttempts: () =>
						'CASE WHEN "failedStartAttempts" > 0 THEN "failedStartAttempts" - 1 ELSE 0 END',
					nextStartAttemptAt: null,
				};
			case 'run-failed':
				return {
					...cleared,
					nextStartAttemptAt: () =>
						dbStatementStartPlusMsLiteral(this.isPostgres, ending.backoffSeconds * 1000),
					lastError: ending.error.replaceAll('\u0000', '').slice(0, LAST_ERROR_MAX_LENGTH),
					lastErrorAt: () => dbStatementStartLiteral(this.isPostgres),
				};
		}
	}

	/** Returns the ID, token and revoked mark of each lease of the kind that the session holds; on Postgres the database cancels the read after `timeoutMs`. */
	async fetchHeldIdsAndTokens(
		leaseKind: string,
		leaseSessionId: string,
		timeoutMs: number,
		ctx: OperationContext,
	): Promise<HeldLeaseToken[]> {
		return await this.readWithin(
			timeoutMs,
			ctx,
			async (readCtx) => await this.selectHeldIdsAndTokens(leaseKind, leaseSessionId, readCtx),
		);
	}

	/** Runs the read; on Postgres the database cancels it after `timeoutMs`, so a stuck read frees its connection. */
	private async readWithin<T>(
		timeoutMs: number,
		ctx: OperationContext,
		read: (ctx: OperationContext) => Promise<T>,
	): Promise<T> {
		if (!this.isPostgres) return await read(ctx);
		assertNonNegativeSafeInteger(timeoutMs, 'timeoutMs');
		return await this.transactionRunner.run(ctx, async (txCtx) => {
			const manager = this.table.managerFor(txCtx);
			const [{ previous }]: Array<{ previous: string }> = await manager.query(
				"SELECT current_setting('statement_timeout') AS previous",
			);
			await manager.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
			const result = await read(txCtx);
			// SET LOCAL lasts until the transaction ends, which may be a caller's; a failed read aborts that transaction anyway.
			await manager.query("SELECT set_config('statement_timeout', $1, true)", [previous]);
			return result;
		});
	}

	private async selectHeldIdsAndTokens(
		leaseKind: string,
		leaseSessionId: string,
		ctx: OperationContext,
	): Promise<HeldLeaseToken[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(Lease, 'l')
			.select(['l.id', 'l.fencingToken', 'l.revokedAt'])
			.where('l.leaseKind = :leaseKind', { leaseKind })
			.andWhere('l.leaseSessionId = :leaseSessionId', { leaseSessionId })
			.getMany();
		return rows.map((row) => ({
			id: row.id,
			fencingToken: row.fencingToken,
			revoked: row.revokedAt !== null,
		}));
	}

	/** Returns true when the fence matches a live, unrevoked lease whose session has not expired. */
	async lockAndCheckStillHeld(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertNonNegativeSafeInteger(fence.fencingToken, 'fencingToken');
		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder(Lease, 'l')
			.select('1', 'found')
			.where('l.leaseKind = :leaseKind', { leaseKind: fence.leaseKind })
			.andWhere('l.id = :id', { id: fence.id })
			.andWhere('l.leaseSessionId = :leaseSessionId', { leaseSessionId: fence.leaseSessionId })
			.andWhere('l.fencingToken = :fencingToken', { fencingToken: fence.fencingToken })
			.andWhere('l.revokedAt IS NULL');
		if (!this.isPostgres) {
			const row = await query
				.innerJoin(LeaseSession, 's', 's.id = l.leaseSessionId')
				.andWhere(`s.expiresAt > ${dbClockNowLiteral(this.isPostgres)}`)
				.limit(1)
				.getRawOne();
			return row !== undefined;
		}
		const sessionAlive = async () =>
			(await manager
				.createQueryBuilder(LeaseSession, 's')
				.select('1', 'found')
				.where('s.id = :sessionId', { sessionId: fence.leaseSessionId })
				.andWhere(`s.expiresAt > ${dbClockNowLiteral(this.isPostgres)}`)
				.getRawOne()) !== undefined;
		// Checked before the lock too, so an expired session takes no row lock; a savepoint would cost a subtransaction on every call.
		if (!(await sessionAlive())) return false;
		// FOR KEY SHARE makes a claim's FOR UPDATE SKIP LOCKED skip the row, while the holder's own non-key updates do not wait.
		const locked = await query.setLock('for_key_share').getRawOne();
		if (locked === undefined) return false;
		// Read again after any lock wait; a session that expired during the wait keeps the lock until the transaction ends.
		return await sessionAlive();
	}

	/** Sets transaction-local timeouts that bound the current transaction on Postgres; does nothing on SQLite, which has no such timeouts. */
	async limitFencedTransaction(
		limits: FencedTransactionLimits,
		ctx: OperationContext,
	): Promise<void> {
		// A timeout of 0 turns the Postgres timeout off.
		for (const [name, value] of Object.entries(limits)) assertPositiveSafeInteger(value, name);
		if (!this.isPostgres) return;
		const manager = this.table.managerFor(ctx);
		if ('transactionTimeoutMs' in limits) {
			await manager.query(`SET LOCAL transaction_timeout = ${limits.transactionTimeoutMs}`);
			return;
		}
		await manager.query(`SET LOCAL statement_timeout = ${limits.statementTimeoutMs}`);
		await manager.query(
			`SET LOCAL idle_in_transaction_session_timeout = ${limits.idleInTransactionTimeoutMs}`,
		);
	}

	/** Returns `server_version_num` on Postgres and undefined on other databases. */
	async readPostgresServerVersion(ctx: OperationContext): Promise<number | undefined> {
		if (!this.isPostgres) return undefined;
		const rows: unknown = await this.table
			.managerFor(ctx)
			.query("SELECT current_setting('server_version_num')::int AS version");
		const version: unknown =
			Array.isArray(rows) && typeof rows[0] === 'object' && rows[0] !== null && 'version' in rows[0]
				? rows[0].version
				: undefined;
		if (typeof version !== 'number' || !Number.isSafeInteger(version)) {
			throw new UnexpectedError('server_version_num must be a safe integer');
		}
		return version;
	}

	/** Returns the ID and key of up to `limit` leases of the kind in ascending ID order, starting after `afterId`. */
	async fetchRefsAfterId(
		leaseKind: string,
		afterId: number | undefined,
		limit: number,
		ctx: OperationContext,
	): Promise<StoredLeaseRef[]> {
		assertPositiveSafeInteger(limit, 'limit');
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder(Lease, 'l')
			.select(['l.id', ...LEASE_KEY_COLUMNS.map(aliasedKeyColumn)])
			.where('l.leaseKind = :leaseKind', { leaseKind });
		if (afterId !== undefined) {
			query.andWhere('l.id > :afterId', { afterId });
		}
		const rows = await query.orderBy('l.id', 'ASC').limit(limit).getMany();
		return rows.map(refOf);
	}

	/** Returns the stored data hash, removal mark, holder presence and revoke mark of each key that has a lease row. */
	async fetchStoredDigests(
		leaseKind: string,
		keys: readonly StoredLeaseKey[],
		ctx: OperationContext,
	): Promise<StoredLeaseDigest[]> {
		const manager = this.table.managerFor(ctx);
		const digests: StoredLeaseDigest[] = [];
		for (const batch of chunk(keys, KEY_QUERY_CHUNK_SIZE)) {
			const { condition, parameters } = keysMatch(batch, aliasedKeyColumn);
			const rows = await manager
				.createQueryBuilder(Lease, 'l')
				.select([
					...LEASE_KEY_COLUMNS.map(aliasedKeyColumn),
					'l.dataHash',
					'l.removedAt',
					'l.leaseSessionId',
					'l.revokedAt',
				])
				.where('l.leaseKind = :leaseKind', { leaseKind })
				.andWhere(condition, parameters)
				.getMany();
			for (const row of rows) {
				digests.push({
					key: keyOf(row),
					dataHash: row.dataHash,
					removed: row.removedAt !== null,
					held: row.leaseSessionId !== null,
					revoked: row.revokedAt !== null,
				});
			}
		}
		return digests;
	}

	/** Returns the status facts of each key that has a lease row that is not removed. */
	async fetchStatusRows(
		leaseKind: string,
		keys: readonly StoredLeaseKey[],
		ctx: OperationContext,
	): Promise<LeaseStatusRow[]> {
		const manager = this.table.managerFor(ctx);
		const statusRows: LeaseStatusRow[] = [];
		for (const batch of chunk(keys, KEY_QUERY_CHUNK_SIZE)) {
			const { condition, parameters } = keysMatch(batch, aliasedKeyColumn);
			const { entities, raw } = await manager
				.createQueryBuilder(Lease, 'l')
				.select([
					...LEASE_KEY_COLUMNS.map(aliasedKeyColumn),
					'l.fencingToken',
					'l.failedStartAttempts',
					'l.lastError',
					'l.readyAt',
					'l.revokedAt',
				])
				.addSelect('s.hostId', 'holderHostId')
				.addSelect(
					`CASE WHEN s.expiresAt > ${dbClockNowLiteral(this.isPostgres)} THEN 1 ELSE 0 END`,
					'holderLive',
				)
				.leftJoin(LeaseSession, 's', 's.id = l.leaseSessionId')
				.where('l.leaseKind = :leaseKind', { leaseKind })
				.andWhere('l.removedAt IS NULL')
				.andWhere(condition, parameters)
				.getRawAndEntities<{ holderHostId: string | null; holderLive: number }>();
			// The join adds no rows, so `raw` and `entities` have the same order.
			entities.forEach((row, index) => {
				statusRows.push({
					key: keyOf(row),
					fencingToken: row.fencingToken,
					failedStartAttempts: row.failedStartAttempts,
					lastError: row.lastError,
					ready: row.readyAt !== null,
					revoked: row.revokedAt !== null,
					holderHostId: raw[index].holderHostId,
					holderLive: raw[index].holderLive === 1,
				});
			});
		}
		return statusRows;
	}

	/** Inserts the leases and skips keys that already have a row. */
	async insertMissing(
		leaseKind: string,
		leases: readonly DesiredLease[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		for (const batch of chunk(leases, INSERT_CHUNK_SIZE)) {
			await manager
				.createQueryBuilder()
				.insert()
				.into(Lease)
				.values(
					batch.map(
						// TypeORM's insert type rejects Record<string, unknown> for the JSON column.
						(lease) =>
							({
								leaseKind,
								...keyColumnValues(lease.key),
								data: lease.data,
								dataHash: lease.dataHash,
							}) as QueryDeepPartialEntity<Lease>,
					),
				)
				// The unique key index has no column list to name, so the insert skips a row on any unique conflict.
				.orIgnore()
				.execute();
		}
	}

	/** Replaces the data of existing leases, clears their removal mark, resets their start backoff and marks held ones revoked. Returns the keys that still had a row. */
	async replaceDataAndRevokeHeld(
		leaseKind: string,
		leases: readonly DesiredLease[],
		ctx: OperationContext,
	): Promise<StoredLeaseKey[]> {
		const manager = this.table.managerFor(ctx);
		const updated: StoredLeaseKey[] = [];
		// No key column is set, so Postgres takes a no-key lock and does not wait on a holder's FOR KEY SHARE fence.
		// A held row keeps its first revoke time, so a second change does not push the hand-over deadline back.
		if (this.isPostgres) {
			const keyColumns = LEASE_KEY_COLUMNS.map(unaliasedKeyColumn);
			// COALESCE matches the expression of the unique key index, so the join can use it.
			const keyJoin = keyColumns
				.map((column) => `COALESCE(l.${column}, '') = COALESCE(v.${column}, '')`)
				.join(' AND ');
			for (const batch of chunk(leases, REPLACE_CHUNK_SIZE)) {
				const parameters: Array<string | null> = [leaseKind];
				const rows = batch.map((lease) => {
					const keyValues = LEASE_KEY_COLUMNS.map((column) => lease.key[column] ?? null);
					parameters.push(...keyValues, JSON.stringify(lease.data), lease.dataHash);
					const first = parameters.length - keyValues.length - 1;
					const keyPlaceholders = keyValues.map((_, i) => `CAST($${first + i} AS varchar)`);
					const dataIndex = first + keyValues.length;
					return `(${[...keyPlaceholders, `$${dataIndex}`, `$${dataIndex + 1}`].join(', ')})`;
				});
				const [returned]: [Array<Record<LeaseKeyColumn, string | null>>, number] =
					await manager.query(
						`UPDATE ${this.tableName} AS l SET
							"data" = v.data::json,
							"dataHash" = v.hash,
							"failedStartAttempts" = 0,
							"nextStartAttemptAt" = NULL,
							"lastError" = NULL,
							"lastErrorAt" = NULL,
							"removedAt" = NULL,
							"updatedAt" = ${dbTxNowLiteral(true)},
							"revokedAt" = CASE WHEN l."leaseSessionId" IS NULL THEN NULL ELSE COALESCE(l."revokedAt", ${dbStatementStartLiteral(true)}) END
						FROM (VALUES ${rows.join(', ')}) AS v(${keyColumns.join(', ')}, data, hash)
						WHERE l."leaseKind" = $1 AND ${keyJoin}
						RETURNING ${keyColumns.map((column) => `l.${column}`).join(', ')}`,
						parameters,
					);
				updated.push(...returned.map(keyOf));
			}
			return updated;
		}
		for (const lease of leases) {
			const { condition, parameters } = keysMatch([lease.key], unaliasedKeyColumn);
			const result = await manager
				.createQueryBuilder()
				.update(Lease)
				.set({
					data: lease.data,
					dataHash: lease.dataHash,
					failedStartAttempts: 0,
					nextStartAttemptAt: null,
					lastError: null,
					lastErrorAt: null,
					removedAt: null,
					revokedAt: () =>
						`CASE WHEN "leaseSessionId" IS NULL THEN NULL ELSE COALESCE("revokedAt", ${dbStatementStartLiteral(this.isPostgres)}) END`,
				})
				.where('"leaseKind" = :leaseKind', { leaseKind })
				.andWhere(condition, parameters)
				.execute();
			if (result.affected === 1) updated.push(lease.key);
		}
		return updated;
	}

	/** Deletes the keys nobody locks and marks the held ones removed and revoked. Returns the deleted keys, the marked keys and the keys still locked when the marking pass stops waiting. */
	async removeOrMarkRemoved(
		leaseKind: string,
		keys: readonly StoredLeaseKey[],
		ctx: OperationContext,
	): Promise<LeaseRemovalResult> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const removal: LeaseRemovalResult = { deleted: [], marked: [], skipped: [] };
			let previousLockTimeout: string | undefined;
			if (this.isPostgres) {
				const [{ previous }]: Array<{ previous: string }> = await manager.query(
					"SELECT current_setting('lock_timeout') AS previous",
				);
				previousLockTimeout = previous;
				// The marking pass waits while holding the kind row, so a stalled release must not block claims for long.
				await manager.query(`SET LOCAL lock_timeout = ${MARK_LOCK_TIMEOUT_MS}`);
			}
			for (const batch of chunk(keys, KEY_QUERY_CHUNK_SIZE)) {
				if (!this.isPostgres) {
					const rows = await this.selectRows(manager, leaseKind, batch);
					await this.deleteRows(manager, rows);
					removal.deleted.push(...rows.map((row) => row.key));
					continue;
				}
				const deletable = await this.selectRows(manager, leaseKind, batch, 'pessimistic_write');
				await this.deleteRows(manager, deletable);
				removal.deleted.push(...deletable.map((row) => row.key));
				if (deletable.length === batch.length) continue;
				// The deleted rows are gone in this transaction, so the select finds only the rows that remain.
				// A holder's FOR KEY SHARE fence does not conflict with FOR NO KEY UPDATE, so held rows can be marked.
				const markable = await this.lockRowsToMark(manager, leaseKind, batch);
				if (markable.length > 0) {
					await manager
						.createQueryBuilder()
						.update(Lease)
						.set({
							removedAt: () => `COALESCE("removedAt", ${dbStatementStartLiteral(true)})`,
							revokedAt: () => `COALESCE("revokedAt", ${dbStatementStartLiteral(true)})`,
						})
						.where('"leaseKind" = :leaseKind AND "id" IN (:...ids)', {
							leaseKind,
							ids: markable.map((row) => row.id),
						})
						.execute();
					removal.marked.push(...markable.map((row) => row.key));
				}
				if (deletable.length + markable.length === batch.length) continue;
				const marked = new Set(markable.map((row) => row.id));
				const existing = await this.selectRows(manager, leaseKind, batch);
				removal.skipped.push(
					...existing.filter((row) => !marked.has(row.id)).map((row) => row.key),
				);
			}
			if (previousLockTimeout !== undefined) {
				await manager.query("SELECT set_config('lock_timeout', $1, true)", [previousLockTimeout]);
			}
			return removal;
		});
	}

	/** Locks the rows to mark and waits for a release in progress, so a row it frees is still marked and never claimed; after the lock timeout, locks only the rows nobody holds. */
	private async lockRowsToMark(
		manager: EntityManager,
		leaseKind: string,
		keys: readonly StoredLeaseKey[],
	): Promise<StoredLeaseRef[]> {
		await manager.query('SAVEPOINT lease_mark');
		try {
			const locked = await this.selectRows(manager, leaseKind, keys, 'for_no_key_update', 'wait');
			await manager.query('RELEASE SAVEPOINT lease_mark');
			return locked;
		} catch (error) {
			if (!isLockTimeoutError(error)) throw error;
			// Rolling back to the savepoint keeps the transaction usable, so the rest of the sync round still commits.
			await manager.query('ROLLBACK TO SAVEPOINT lease_mark');
			await manager.query('RELEASE SAVEPOINT lease_mark');
			return await this.selectRows(manager, leaseKind, keys, 'for_no_key_update');
		}
	}

	/** Returns the ID and key of each of `keys` that has a row; with a lock, skips or waits for rows another transaction holds a conflicting lock on. */
	private async selectRows(
		manager: EntityManager,
		leaseKind: string,
		keys: readonly StoredLeaseKey[],
		lock?: 'pessimistic_write' | 'for_no_key_update',
		onLocked: 'skip' | 'wait' = 'skip',
	): Promise<StoredLeaseRef[]> {
		const { condition, parameters } = keysMatch(keys, aliasedKeyColumn);
		const query = manager
			.createQueryBuilder(Lease, 'l')
			.select(['l.id', ...LEASE_KEY_COLUMNS.map(aliasedKeyColumn)])
			.where('l.leaseKind = :leaseKind', { leaseKind })
			.andWhere(condition, parameters);
		if (lock) {
			query.setLock(lock);
			if (onLocked === 'skip') query.setOnLocked('skip_locked');
		}
		const rows = await query.getMany();
		return rows.map(refOf);
	}

	private async deleteRows(manager: EntityManager, rows: readonly StoredLeaseRef[]) {
		if (rows.length === 0) return;
		await manager
			.createQueryBuilder()
			.delete()
			.from(Lease)
			.where('"id" IN (:...ids)', { ids: rows.map((row) => row.id) })
			.execute();
	}

	private whereIdMatches(query: UpdateQueryBuilder<Lease>, leaseKind: string, id: number) {
		query.where('"leaseKind" = :leaseKind AND "id" = :id', { leaseKind, id });
	}

	private whereFenceMatches(query: UpdateQueryBuilder<Lease>, fence: LeaseHolderFence) {
		this.whereIdMatches(query, fence.leaseKind, fence.id);
		query.andWhere('"leaseSessionId" = :leaseSessionId AND "fencingToken" = :fencingToken', {
			leaseSessionId: fence.leaseSessionId,
			fencingToken: fence.fencingToken,
		});
	}

	private sessionAliveSubquery(query: QueryBuilder<Lease>, sessionIdColumn: string) {
		return (
			query.connection
				.createQueryBuilder()
				.subQuery()
				.select('1')
				.from(LeaseSession, 's')
				.where(`s.id = ${sessionIdColumn}`)
				// Evaluation time, so a session that expired while the statement waited for a lock counts as expired.
				.andWhere(`s.expiresAt > ${dbClockNowLiteral(this.isPostgres)}`)
				.getQuery()
		);
	}

	private whereClaimable(query: SelectQueryBuilder<Lease>, filter: ClaimableFilter) {
		if (filter.maxFailedStartAttempts !== null) {
			assertNonNegativeSafeInteger(filter.maxFailedStartAttempts, 'maxFailedStartAttempts');
		}
		assertNonNegativeSafeInteger(filter.handoverSeconds, 'handoverSeconds');
		// After the deadline another live session may take a revoked lease.
		const handoverDeadline = dbStatementStartPlusMsLiteral(
			this.isPostgres,
			-filter.handoverSeconds * 1000,
		);
		query
			.where('l.leaseKind = :claimKind', { claimKind: filter.leaseKind })
			.andWhere('l.removedAt IS NULL')
			// A row of the claimer's own session is stranded unless its key is in `excludedKeys`.
			.andWhere(
				`(l.leaseSessionId IS NULL OR l.leaseSessionId = :claimingSessionId OR NOT EXISTS ${this.sessionAliveSubquery(query, 'l.leaseSessionId')} OR (l.revokedAt IS NOT NULL AND l.revokedAt <= ${handoverDeadline}))`,
				{ claimingSessionId: filter.claimingSessionId },
			)
			.andWhere(
				`(l.nextStartAttemptAt IS NULL OR l.nextStartAttemptAt <= ${dbStatementStartLiteral(this.isPostgres)})`,
			);
		if (filter.maxFailedStartAttempts !== null) {
			// The attempt of a stranded row can be counted without a failed start.
			query.andWhere(
				'(l.failedStartAttempts < :maxFailedStartAttempts OR l.leaseSessionId = :claimingSessionId)',
				{ maxFailedStartAttempts: filter.maxFailedStartAttempts },
			);
		}
		if (filter.excludedKeys.length > 0) {
			// One bound parameter for the whole list, so its length is not limited by the driver.
			const excluded = this.isPostgres ? this.postgresKeyExclusion() : this.sqliteKeyExclusion();
			query.andWhere(excluded, {
				excludedKeys: JSON.stringify(filter.excludedKeys.map(keyColumnValues)),
			});
		}
	}

	/** An uncorrelated NOT IN lets Postgres hash the list once, and COALESCE keeps an unused field from making the comparison null. */
	private postgresKeyExclusion(): string {
		const fields = LEASE_KEY_COLUMNS.map((column) => `"${column}" text`).join(', ');
		const stored = LEASE_KEY_COLUMNS.map(
			(column) => `COALESCE(${aliasedKeyColumn(column)}, '')`,
		).join(', ');
		const excluded = LEASE_KEY_COLUMNS.map((column) => `COALESCE(x."${column}", '')`).join(', ');
		return `(${stored}) NOT IN (SELECT ${excluded} FROM json_to_recordset(CAST(:excludedKeys AS json)) AS x(${fields}))`;
	}

	/** A NOT IN over one expression lets SQLite index the list once, instead of a scan of the list for each row. */
	private sqliteKeyExclusion(): string {
		const stored = LEASE_KEY_COLUMNS.map(aliasedKeyColumn).join(', ');
		const excluded = LEASE_KEY_COLUMNS.map((column) => `json_extract(x.value, '$.${column}')`).join(
			', ',
		);
		return `json_array(${stored}) NOT IN (SELECT json_array(${excluded}) FROM json_each(:excludedKeys) AS x)`;
	}
}
