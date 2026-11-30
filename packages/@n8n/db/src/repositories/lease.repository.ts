import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import type { SelectQueryBuilder, UpdateQueryBuilder } from '@n8n/typeorm';

import { Lease, LeaseSession } from '../entities';
import {
	dbStatementNowLiteral,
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
	ownSessionId: string;
	maxFailedStarts: number | null;
	keysWithUnfinishedHolders: readonly string[];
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

export interface HeldLeaseRow {
	key: string;
	fencingToken: number;
}

const assertNonNegativeSafeInteger = (value: number, name: string) => {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new UnexpectedError(`${name} must be a non-negative safe integer`);
	}
};

const assertString = (value: unknown, name: string) => {
	if (typeof value !== 'string') {
		throw new UnexpectedError(`${name} must be a string`);
	}
};

const assertFilter = (filter: ClaimableFilter) => {
	assertString(filter.leaseKind, 'leaseKind');
	assertString(filter.ownSessionId, 'ownSessionId');
	if (filter.maxFailedStarts !== null) {
		assertNonNegativeSafeInteger(filter.maxFailedStarts, 'maxFailedStarts');
	}
	for (const key of filter.keysWithUnfinishedHolders) {
		assertString(key, 'key');
	}
};

const assertFence = (fence: LeaseHolderFence) => {
	assertString(fence.leaseKind, 'leaseKind');
	assertString(fence.key, 'key');
	assertString(fence.leaseSessionId, 'leaseSessionId');
	assertNonNegativeSafeInteger(fence.fencingToken, 'fencingToken');
};

@Service()
export class LeaseRepository {
	private readonly table: LeaseTable;

	private readonly isPostgres: boolean;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new LeaseTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
	}

	/** Returns true when the session can claim at least one lease of the kind now; takes no lock. */
	async existsClaimable(filter: ClaimableFilter, ctx: OperationContext): Promise<boolean> {
		assertFilter(filter);
		const query = this.table.managerFor(ctx).createQueryBuilder(Lease, 'l').select('1', 'found');
		this.applyClaimable(query, filter);
		const row = await query.limit(1).getRawOne();
		return row !== undefined;
	}

	/** Returns up to `limit` claimable leases, never-attempted first, then by next attempt time and key. */
	async lockClaimable(
		filter: ClaimableFilter,
		limit: number,
		ctx: OperationContext,
	): Promise<ClaimableLease[]> {
		assertFilter(filter);
		if (!Number.isSafeInteger(limit) || limit <= 0) {
			throw new UnexpectedError('limit must be a positive safe integer');
		}
		const query = this.table.managerFor(ctx).createQueryBuilder(Lease, 'l');
		this.applyClaimable(query, filter);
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

	/** Gives each lease to the session with its new token and attempt count, and delays its next attempt by its backoff. */
	async assign(
		leaseKind: string,
		leaseSessionId: string,
		assignments: readonly LeaseAssignment[],
		ctx: OperationContext,
	): Promise<void> {
		assertString(leaseKind, 'leaseKind');
		assertString(leaseSessionId, 'leaseSessionId');
		for (const assignment of assignments) {
			assertString(assignment.key, 'key');
			assertNonNegativeSafeInteger(assignment.fencingToken, 'fencingToken');
			assertNonNegativeSafeInteger(assignment.failedStartAttempts, 'failedStartAttempts');
			// The backoff goes into the SQL text as a literal, not as a bound parameter.
			if (!Number.isFinite(assignment.backoffSeconds) || assignment.backoffSeconds < 0) {
				throw new UnexpectedError('backoffSeconds must be finite and non-negative');
			}
		}
		const manager = this.table.managerFor(ctx);
		for (const assignment of assignments) {
			await manager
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
				})
				// The caller holds the row locks from lockClaimable, so the key alone selects the row.
				.where('"leaseKind" = :leaseKind AND "key" = :key', {
					leaseKind,
					key: assignment.key,
				})
				.execute();
		}
	}

	/** Marks a held lease ready and clears its failures; returns false when the fence does not match, the lease is revoked or the session expired. */
	async markReady(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertFence(fence);
		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder()
			.update(Lease)
			.set({
				readyAt: () => dbStatementStartLiteral(this.isPostgres),
				failedStartAttempts: 0,
				nextStartAttemptAt: null,
				lastError: null,
				lastErrorAt: null,
			});
		this.applyFence(query, fence);
		const alive = manager
			.createQueryBuilder()
			.subQuery()
			.select('1')
			.from(LeaseSession, 's')
			.where('s.id = :aliveSessionId')
			.andWhere(`s.expiresAt > ${dbStatementNowLiteral(this.isPostgres)}`)
			.getQuery();
		const result = await query
			.andWhere('"revokedAt" IS NULL')
			.andWhere(`EXISTS ${alive}`)
			.setParameter('aliveSessionId', fence.leaseSessionId)
			.execute();
		return result.affected === 1;
	}

	/** Removes the holder when the fence matches and keeps the attempt count, so the backoff of the claim still applies. */
	async release(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertFence(fence);
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(Lease)
			.set({ leaseSessionId: null, readyAt: null });
		this.applyFence(query, fence);
		const result = await query.execute();
		return result.affected === 1;
	}

	/** Returns the key and token of each lease of the kind that the session holds. */
	async findHeldBySession(
		leaseKind: string,
		leaseSessionId: string,
		ctx: OperationContext,
	): Promise<HeldLeaseRow[]> {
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
	async lockIfHeld(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertFence(fence);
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
				.andWhere(`s.expiresAt > ${dbStatementNowLiteral(this.isPostgres)}`)
				.limit(1)
				.getRawOne();
			return row !== undefined;
		}
		// FOR KEY SHARE makes a claim's FOR UPDATE SKIP LOCKED skip the row, while the holder's own non-key updates do not wait.
		const locked = await query.setLock('for_key_share').getRawOne();
		if (locked === undefined) return false;
		// A separate statement, so the clock is read after any lock wait.
		const alive = await manager
			.createQueryBuilder(LeaseSession, 's')
			.select('1', 'found')
			.where('s.id = :sessionId', { sessionId: fence.leaseSessionId })
			.andWhere(`s.expiresAt > ${dbStatementNowLiteral(this.isPostgres)}`)
			.getRawOne();
		return alive !== undefined;
	}

	/** Sets transaction-local timeouts that bound the current transaction. */
	async limitFencedTransaction(
		limits: FencedTransactionLimits,
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		if ('transactionTimeoutMs' in limits) {
			await manager.query(`SET LOCAL transaction_timeout = ${Number(limits.transactionTimeoutMs)}`);
			return;
		}
		await manager.query(`SET LOCAL statement_timeout = ${Number(limits.statementTimeoutMs)}`);
		await manager.query(
			`SET LOCAL idle_in_transaction_session_timeout = ${Number(limits.idleInTransactionTimeoutMs)}`,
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

	private applyFence(query: UpdateQueryBuilder<Lease>, fence: LeaseHolderFence) {
		query.where(
			'"leaseKind" = :leaseKind AND "key" = :key AND "leaseSessionId" = :leaseSessionId AND "fencingToken" = :fencingToken',
			fence,
		);
	}

	private applyClaimable(query: SelectQueryBuilder<Lease>, filter: ClaimableFilter) {
		const sessionAlive = query
			.subQuery()
			.select('1')
			.from(LeaseSession, 's')
			.where('s.id = l.leaseSessionId')
			// Evaluation time, so a session that expired while the claim waited for a lock counts as expired.
			.andWhere(`s.expiresAt > ${dbStatementNowLiteral(this.isPostgres)}`)
			.getQuery();
		query
			.where('l.leaseKind = :claimKind', { claimKind: filter.leaseKind })
			.andWhere(
				`(l.leaseSessionId IS NULL OR (l.leaseSessionId <> :ownSessionId AND NOT EXISTS ${sessionAlive}))`,
				{ ownSessionId: filter.ownSessionId },
			)
			.andWhere(
				`(l.nextStartAttemptAt IS NULL OR l.nextStartAttemptAt <= ${dbStatementStartLiteral(this.isPostgres)})`,
			);
		if (filter.maxFailedStarts !== null) {
			query.andWhere('l.failedStartAttempts < :maxFailedStarts', {
				maxFailedStarts: filter.maxFailedStarts,
			});
		}
		if (filter.keysWithUnfinishedHolders.length > 0) {
			query.andWhere('l.key NOT IN (:...unfinishedKeys)', {
				unfinishedKeys: [...filter.keysWithUnfinishedHolders],
			});
		}
	}
}
