import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import type { QueryBuilder, SelectQueryBuilder, UpdateQueryBuilder } from '@n8n/typeorm';

import { Lease, LeaseSession } from '../entities';
import {
	dbClockNowLiteral,
	dbStatementStartLiteral,
	dbStatementStartPlusMsLiteral,
} from '../utils/dialect-time';
import { BaseRepository } from './base-repository';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class LeaseTable extends BaseRepository<Lease> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(Lease, dataSource.manager, transactionRunner);
	}
}

export interface ClaimableFilter {
	leaseKind: string;
	claimingSessionId: string;
	maxFailedStartAttempts: number | null;
	excludedKeys: readonly string[];
}

export interface ClaimableLease {
	key: string;
	data: Record<string, unknown>;
	failedStartAttempts: number;
}

export interface LeaseAssignment {
	key: string;
	fencingToken: number;
	failedStartAttempts: number;
	backoffSeconds: number;
}

export interface LeaseHolderFence {
	leaseKind: string;
	key: string;
	leaseSessionId: string;
	fencingToken: number;
}

export type FencedTransactionLimits =
	| { transactionTimeoutMs: number }
	| { statementTimeoutMs: number; idleInTransactionTimeoutMs: number };

export interface HeldLeaseToken {
	key: string;
	fencingToken: number;
}

const assertNonNegativeSafeInteger = (value: number, name: string) => {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new UnexpectedError(`${name} must be a non-negative safe integer`);
	}
};

@Service()
export class LeaseRepository {
	private readonly table: LeaseTable;

	private readonly isPostgres: boolean;

	constructor(
		dataSource: DataSource,
		private readonly transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new LeaseTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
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

	/** Locks and returns up to `limit` claimable leases, never-attempted first, then by next attempt time and key. */
	async lockAndFetchClaimable(
		filter: ClaimableFilter,
		limit: number,
		ctx: OperationContext,
	): Promise<ClaimableLease[]> {
		if (!Number.isSafeInteger(limit) || limit <= 0) {
			throw new UnexpectedError('limit must be a positive safe integer');
		}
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
		const rows = await query.getMany();
		return rows.map((row) => ({
			key: row.key,
			data: row.data,
			failedStartAttempts: row.failedStartAttempts,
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
					failedStartAttempts: assignment.failedStartAttempts,
					nextStartAttemptAt: () =>
						dbStatementStartPlusMsLiteral(this.isPostgres, assignment.backoffSeconds * 1000),
				});
			// The caller holds the row locks from lockAndFetchClaimable, so the key alone selects the row.
			this.whereKeyMatches(query, leaseKind, assignment.key);
			const result = await query.execute();
			if (result.affected !== 1) {
				throw new UnexpectedError(`Lease ${assignment.key} of kind ${leaseKind} was not assigned`);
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

	/** Removes the holder when the fence matches and keeps the attempt count, so the backoff of the claim still applies. */
	async releaseIfStillHeld(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertNonNegativeSafeInteger(fence.fencingToken, 'fencingToken');
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(Lease)
			.set({ leaseSessionId: null, readyAt: null });
		this.whereFenceMatches(query, fence);
		const result = await query.execute();
		return result.affected === 1;
	}

	/** Returns the key and token of each lease of the kind that the session holds; on Postgres the database cancels the read after `timeoutMs`. */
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
			.select(['l.key', 'l.fencingToken'])
			.where('l.leaseKind = :leaseKind', { leaseKind })
			.andWhere('l.leaseSessionId = :leaseSessionId', { leaseSessionId })
			.getMany();
		return rows.map((row) => ({ key: row.key, fencingToken: row.fencingToken }));
	}

	/** Returns true when the fence matches a live, unrevoked lease whose session has not expired. */
	async lockAndCheckStillHeld(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertNonNegativeSafeInteger(fence.fencingToken, 'fencingToken');
		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder(Lease, 'l')
			.select('1', 'found')
			.where('l.leaseKind = :leaseKind', { leaseKind: fence.leaseKind })
			.andWhere('l.key = :key', { key: fence.key })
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
		// Rolling back to the savepoint releases the row lock when the fence does not hold.
		await manager.query('SAVEPOINT lease_fence');
		// FOR KEY SHARE makes a claim's FOR UPDATE SKIP LOCKED skip the row, while the holder's own non-key updates do not wait.
		const locked = await query.setLock('for_key_share').getRawOne();
		// A separate statement, so the clock is read after any lock wait.
		const alive =
			locked !== undefined &&
			(await manager
				.createQueryBuilder(LeaseSession, 's')
				.select('1', 'found')
				.where('s.id = :sessionId', { sessionId: fence.leaseSessionId })
				.andWhere(`s.expiresAt > ${dbClockNowLiteral(this.isPostgres)}`)
				.getRawOne()) !== undefined;
		if (!alive) await manager.query('ROLLBACK TO SAVEPOINT lease_fence');
		await manager.query('RELEASE SAVEPOINT lease_fence');
		return alive;
	}

	/** Sets transaction-local timeouts that bound the current transaction. */
	async limitFencedTransaction(
		limits: FencedTransactionLimits,
		ctx: OperationContext,
	): Promise<void> {
		for (const [name, value] of Object.entries(limits)) {
			// A timeout of 0 turns the Postgres timeout off.
			if (!Number.isSafeInteger(value) || value <= 0) {
				throw new UnexpectedError(`${name} must be a positive safe integer`);
			}
		}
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

	private whereKeyMatches(query: UpdateQueryBuilder<Lease>, leaseKind: string, key: string) {
		query.where('"leaseKind" = :leaseKind AND "key" = :key', { leaseKind, key });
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
		query
			.where('l.leaseKind = :claimKind', { claimKind: filter.leaseKind })
			.andWhere(
				`(l.leaseSessionId IS NULL OR (l.leaseSessionId <> :claimingSessionId AND NOT EXISTS ${this.sessionAliveSubquery(query, 'l.leaseSessionId')}))`,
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
			query.andWhere('l.key NOT IN (:...excludedKeys)', {
				excludedKeys: [...filter.excludedKeys],
			});
		}
	}
}
