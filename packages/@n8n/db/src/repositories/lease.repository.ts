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

/** The key of a stored lease, with only the fields that its kind uses. */
export type StoredLeaseKey = Partial<Record<LeaseKeyColumn, string>>;

export interface ClaimableFilter {
	leaseKind: string;
	claimingSessionId: string;
	maxFailedStartAttempts: number | null;
	excludedKeys: readonly StoredLeaseKey[];
	handoverSeconds: number;
}

export interface ClaimableLease {
	key: StoredLeaseKey;
	data: Record<string, unknown>;
	failedStartAttempts: number;
	revokedAt: Date | null;
	lockedAt: Date;
}

export interface LeaseAssignment {
	key: StoredLeaseKey;
	fencingToken: number;
	failedStartAttempts: number;
	backoffSeconds: number;
}

export interface LeaseHolderFence {
	leaseKind: string;
	key: StoredLeaseKey;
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
	key: StoredLeaseKey;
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

export interface LeaseRemovalResult {
	deleted: StoredLeaseKey[];
	marked: StoredLeaseKey[];
	skipped: StoredLeaseKey[];
}

const DIGEST_CHUNK_SIZE = 500;

const INSERT_CHUNK_SIZE = 100;

const REPLACE_CHUNK_SIZE = 100;

const REMOVE_CHUNK_SIZE = 500;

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

// The key column holds the key fields as a JSON array in the order of LEASE_KEY_COLUMNS.
const keyColumnValue = (key: StoredLeaseKey): string =>
	JSON.stringify(LEASE_KEY_COLUMNS.map((column) => key[column] ?? null));

const keyOf = (keyColumn: string): StoredLeaseKey => {
	const values = JSON.parse(keyColumn) as Array<string | null>;
	const key: StoredLeaseKey = {};
	for (const [index, column] of LEASE_KEY_COLUMNS.entries()) {
		const value = values[index];
		if (value !== null) key[column] = value;
	}
	return key;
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

	/** Returns true when the session can claim at least one lease of the kind now; takes no lock. */
	async hasClaimableWithoutLocking(
		filter: ClaimableFilter,
		ctx: OperationContext,
	): Promise<boolean> {
		const query = this.table.managerFor(ctx).createQueryBuilder(Lease, 'l').select('1', 'found');
		this.whereClaimable(query, filter);
		const row = await query.limit(1).getRawOne();
		return row !== undefined;
	}

	/** Locks and returns up to `limit` claimable leases, never-attempted first, then by next attempt time and key, each with the database time of this statement. */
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
			.addOrderBy('l.key', 'ASC')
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
			key: keyOf(row.key),
			data: row.data,
			failedStartAttempts: row.failedStartAttempts,
			revokedAt: row.revokedAt,
			lockedAt,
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
			// The caller holds the row locks from lockAndFetchClaimable, so the key alone selects the row.
			this.whereKeyMatches(query, leaseKind, assignment.key);
			const result = await query.execute();
			if (result.affected !== 1) {
				throw new UnexpectedError(
					`Lease ${keyColumnValue(assignment.key)} of kind ${leaseKind} was not assigned`,
				);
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

	/** Removes the holder when the fence matches and writes the row as the ending decides; deletes the row instead when sync marked it removed. */
	async releaseIfStillHeld(
		fence: LeaseHolderFence,
		ending: LeaseHoldEnding,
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
		return await this.table.runInTransaction(ctx, async (manager) => {
			const lockQuery = manager
				.createQueryBuilder(Lease, 'l')
				.select(['l.key', 'l.removedAt', 'l.revokedAt'])
				.where(
					'l.leaseKind = :leaseKind AND l.key = :key AND l.leaseSessionId = :leaseSessionId AND l.fencingToken = :fencingToken',
					{ ...fence, key: keyColumnValue(fence.key) },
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
					.where('"leaseKind" = :leaseKind AND "key" = :key', {
						leaseKind: fence.leaseKind,
						key: keyColumnValue(fence.key),
					})
					.execute();
				return true;
			}
			// Sync reset this row for new data, so the old holder's failure does not apply to it.
			const effective: LeaseHoldEnding = row?.revokedAt ? { type: 'released' } : ending;
			const query = manager
				.createQueryBuilder()
				.update(Lease)
				.set(this.getColumnValuesToReleaseWithEnding(effective));
			this.whereFenceMatches(query, fence);
			const result = await query.execute();
			return result.affected === 1;
		});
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

	/** Returns the key, token and revoked mark of each lease of the kind that the session holds; on Postgres the database cancels the read after `timeoutMs`. */
	async fetchHeldKeysAndTokens(
		leaseKind: string,
		leaseSessionId: string,
		timeoutMs: number,
		ctx: OperationContext,
	): Promise<HeldLeaseToken[]> {
		if (!this.isPostgres) return await this.selectHeldKeysAndTokens(leaseKind, leaseSessionId, ctx);
		assertNonNegativeSafeInteger(timeoutMs, 'timeoutMs');
		return await this.transactionRunner.run(ctx, async (txCtx) => {
			const manager = this.table.managerFor(txCtx);
			const [{ previous }]: Array<{ previous: string }> = await manager.query(
				"SELECT current_setting('statement_timeout') AS previous",
			);
			// Postgres cancels the read itself, so a stuck read frees its connection.
			await manager.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
			const rows = await this.selectHeldKeysAndTokens(leaseKind, leaseSessionId, txCtx);
			// SET LOCAL lasts until the transaction ends, which may be a caller's; a failed read aborts that transaction anyway.
			await manager.query("SELECT set_config('statement_timeout', $1, true)", [previous]);
			return rows;
		});
	}

	private async selectHeldKeysAndTokens(
		leaseKind: string,
		leaseSessionId: string,
		ctx: OperationContext,
	): Promise<HeldLeaseToken[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(Lease, 'l')
			.select(['l.key', 'l.fencingToken', 'l.revokedAt'])
			.where('l.leaseKind = :leaseKind', { leaseKind })
			.andWhere('l.leaseSessionId = :leaseSessionId', { leaseSessionId })
			.getMany();
		return rows.map((row) => ({
			key: keyOf(row.key),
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
			.andWhere('l.key = :key', { key: keyColumnValue(fence.key) })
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

	/** Sets transaction-local timeouts that bound the current transaction. */
	async limitFencedTransaction(
		limits: FencedTransactionLimits,
		ctx: OperationContext,
	): Promise<void> {
		// A timeout of 0 turns the Postgres timeout off.
		for (const [name, value] of Object.entries(limits)) assertPositiveSafeInteger(value, name);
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

	/** Returns up to `limit` keys of the kind in ascending order, starting after `afterKey`. */
	async fetchKeysAfter(
		leaseKind: string,
		afterKey: StoredLeaseKey | undefined,
		limit: number,
		ctx: OperationContext,
	): Promise<StoredLeaseKey[]> {
		assertPositiveSafeInteger(limit, 'limit');
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder(Lease, 'l')
			.select('l.key')
			.where('l.leaseKind = :leaseKind', { leaseKind });
		if (afterKey !== undefined) {
			query.andWhere('l.key > :afterKey', { afterKey: keyColumnValue(afterKey) });
		}
		const rows = await query.orderBy('l.key', 'ASC').limit(limit).getMany();
		return rows.map((row) => keyOf(row.key));
	}

	/** Returns the stored data hash, removal mark, holder presence and revoke mark of each key that has a lease row. */
	async fetchStoredDigests(
		leaseKind: string,
		keys: readonly StoredLeaseKey[],
		ctx: OperationContext,
	): Promise<StoredLeaseDigest[]> {
		const manager = this.table.managerFor(ctx);
		const digests: StoredLeaseDigest[] = [];
		for (const batch of chunk(keys.map(keyColumnValue), DIGEST_CHUNK_SIZE)) {
			const rows = await manager
				.createQueryBuilder(Lease, 'l')
				.select(['l.key', 'l.dataHash', 'l.removedAt', 'l.leaseSessionId', 'l.revokedAt'])
				.where('l.leaseKind = :leaseKind', { leaseKind })
				.andWhere('l.key IN (:...keys)', { keys: batch })
				.getMany();
			for (const row of rows) {
				digests.push({
					key: keyOf(row.key),
					dataHash: row.dataHash,
					removed: row.removedAt !== null,
					held: row.leaseSessionId !== null,
					revoked: row.revokedAt !== null,
				});
			}
		}
		return digests;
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
								key: keyColumnValue(lease.key),
								data: lease.data,
								dataHash: lease.dataHash,
							}) as QueryDeepPartialEntity<Lease>,
					),
				)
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
			for (const batch of chunk(leases, REPLACE_CHUNK_SIZE)) {
				const parameters: string[] = [leaseKind];
				const rows = batch.map((lease) => {
					parameters.push(keyColumnValue(lease.key), JSON.stringify(lease.data), lease.dataHash);
					const first = parameters.length - 2;
					return `($${first}, $${first + 1}, $${first + 2})`;
				});
				const [returned]: [Array<{ key: string }>, number] = await manager.query(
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
					FROM (VALUES ${rows.join(', ')}) AS v(key, data, hash)
					WHERE l."leaseKind" = $1 AND l."key" = v.key
					RETURNING l."key"`,
					parameters,
				);
				updated.push(...returned.map((row) => keyOf(row.key)));
			}
			return updated;
		}
		for (const lease of leases) {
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
				.where('"leaseKind" = :leaseKind AND "key" = :key', {
					leaseKind,
					key: keyColumnValue(lease.key),
				})
				.execute();
			if (result.affected === 1) updated.push(lease.key);
		}
		return updated;
	}

	/** Deletes the keys nobody locks and marks the held ones removed and revoked. Returns the deleted keys, the marked keys and the keys still locked when the marking pass stops waiting. */
	async removeOrMarkRemoved(
		leaseKind: string,
		storedKeys: readonly StoredLeaseKey[],
		ctx: OperationContext,
	): Promise<LeaseRemovalResult> {
		const keys = storedKeys.map(keyColumnValue);
		return await this.table.runInTransaction(ctx, async (manager) => {
			const removal = { deleted: [] as string[], marked: [] as string[], skipped: [] as string[] };
			let previousLockTimeout: string | undefined;
			if (this.isPostgres) {
				const [{ previous }]: Array<{ previous: string }> = await manager.query(
					"SELECT current_setting('lock_timeout') AS previous",
				);
				previousLockTimeout = previous;
				// The marking pass waits while holding the kind row, so a stalled release must not block claims for long.
				await manager.query(`SET LOCAL lock_timeout = ${MARK_LOCK_TIMEOUT_MS}`);
			}
			for (let start = 0; start < keys.length; start += REMOVE_CHUNK_SIZE) {
				const chunk = keys.slice(start, start + REMOVE_CHUNK_SIZE);
				if (!this.isPostgres) {
					removal.deleted.push(...(await this.selectKeys(manager, leaseKind, chunk)));
					await manager
						.createQueryBuilder()
						.delete()
						.from(Lease)
						.where('"leaseKind" = :leaseKind AND "key" IN (:...keys)', { leaseKind, keys: chunk })
						.execute();
					continue;
				}
				const deletable = await this.selectKeys(manager, leaseKind, chunk, 'pessimistic_write');
				if (deletable.length > 0) {
					await manager
						.createQueryBuilder()
						.delete()
						.from(Lease)
						.where('"leaseKind" = :leaseKind AND "key" IN (:...keys)', {
							leaseKind,
							keys: deletable,
						})
						.execute();
					removal.deleted.push(...deletable);
				}
				const deleted = new Set(deletable);
				const remaining = chunk.filter((key) => !deleted.has(key));
				if (remaining.length === 0) continue;
				// A holder's FOR KEY SHARE fence does not conflict with FOR NO KEY UPDATE, so held rows can be marked.
				const markable = await this.lockKeysToMark(manager, leaseKind, remaining);
				if (markable.length > 0) {
					await manager
						.createQueryBuilder()
						.update(Lease)
						.set({
							removedAt: () => `COALESCE("removedAt", ${dbStatementStartLiteral(true)})`,
							revokedAt: () => `COALESCE("revokedAt", ${dbStatementStartLiteral(true)})`,
						})
						.where('"leaseKind" = :leaseKind AND "key" IN (:...keys)', {
							leaseKind,
							keys: markable,
						})
						.execute();
					removal.marked.push(...markable);
				}
				const marked = new Set(markable);
				const unresolved = remaining.filter((key) => !marked.has(key));
				if (unresolved.length === 0) continue;
				const existing = await this.selectKeys(manager, leaseKind, unresolved);
				removal.skipped.push(...existing);
			}
			if (previousLockTimeout !== undefined) {
				await manager.query("SELECT set_config('lock_timeout', $1, true)", [previousLockTimeout]);
			}
			return {
				deleted: removal.deleted.map(keyOf),
				marked: removal.marked.map(keyOf),
				skipped: removal.skipped.map(keyOf),
			};
		});
	}

	/** Locks the rows to mark and waits for a release in progress, so a row it frees is still marked and never claimed; after the lock timeout, locks only the rows nobody holds. */
	private async lockKeysToMark(
		manager: EntityManager,
		leaseKind: string,
		keys: readonly string[],
	): Promise<string[]> {
		await manager.query('SAVEPOINT lease_mark');
		try {
			const locked = await this.selectKeys(manager, leaseKind, keys, 'for_no_key_update', 'wait');
			await manager.query('RELEASE SAVEPOINT lease_mark');
			return locked;
		} catch (error) {
			if (!isLockTimeoutError(error)) throw error;
			// Rolling back to the savepoint keeps the transaction usable, so the rest of the sync round still commits.
			await manager.query('ROLLBACK TO SAVEPOINT lease_mark');
			await manager.query('RELEASE SAVEPOINT lease_mark');
			return await this.selectKeys(manager, leaseKind, keys, 'for_no_key_update');
		}
	}

	/** Returns the keys that have a row; with a lock, skips or waits for rows another transaction holds a conflicting lock on. */
	private async selectKeys(
		manager: EntityManager,
		leaseKind: string,
		keys: readonly string[],
		lock?: 'pessimistic_write' | 'for_no_key_update',
		onLocked: 'skip' | 'wait' = 'skip',
	): Promise<string[]> {
		const query = manager
			.createQueryBuilder(Lease, 'l')
			.select('l.key')
			.where('l.leaseKind = :leaseKind', { leaseKind })
			.andWhere('l.key IN (:...keys)', { keys: [...keys] });
		if (lock) {
			query.setLock(lock);
			if (onLocked === 'skip') query.setOnLocked('skip_locked');
		}
		const rows = await query.getMany();
		return rows.map((row) => row.key);
	}

	private whereKeyMatches(
		query: UpdateQueryBuilder<Lease>,
		leaseKind: string,
		key: StoredLeaseKey,
	) {
		query.where('"leaseKind" = :leaseKind AND "key" = :key', {
			leaseKind,
			key: keyColumnValue(key),
		});
	}

	private whereFenceMatches(query: UpdateQueryBuilder<Lease>, fence: LeaseHolderFence) {
		this.whereKeyMatches(query, fence.leaseKind, fence.key);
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
		// After the deadline another live session may take a revoked lease, but never the revoked rows of the claimer's own session.
		const handoverDeadline = dbStatementStartPlusMsLiteral(
			this.isPostgres,
			-filter.handoverSeconds * 1000,
		);
		query
			.where('l.leaseKind = :claimKind', { claimKind: filter.leaseKind })
			.andWhere('l.removedAt IS NULL')
			.andWhere(
				`(l.leaseSessionId IS NULL OR (l.leaseSessionId <> :claimingSessionId AND (NOT EXISTS ${this.sessionAliveSubquery(query, 'l.leaseSessionId')} OR (l.revokedAt IS NOT NULL AND l.revokedAt <= ${handoverDeadline}))))`,
				{ claimingSessionId: filter.claimingSessionId },
			)
			.andWhere(
				`(l.nextStartAttemptAt IS NULL OR l.nextStartAttemptAt <= ${dbStatementStartLiteral(this.isPostgres)})`,
			);
		if (filter.maxFailedStartAttempts !== null) {
			query.andWhere('l.failedStartAttempts < :maxFailedStartAttempts', {
				maxFailedStartAttempts: filter.maxFailedStartAttempts,
			});
		}
		if (filter.excludedKeys.length > 0) {
			// One bound parameter for the whole list, so its length is not limited by the driver.
			query.andWhere(
				this.isPostgres
					? 'l.key <> ALL(CAST(:excludedKeys AS TEXT[]))'
					: 'l.key NOT IN (SELECT value FROM json_each(:excludedKeys))',
				{
					excludedKeys: this.isPostgres
						? filter.excludedKeys.map(keyColumnValue)
						: JSON.stringify(filter.excludedKeys.map(keyColumnValue)),
				},
			);
		}
	}
}
