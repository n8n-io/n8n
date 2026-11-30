import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import type { SelectQueryBuilder, UpdateQueryBuilder } from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';

import { Lease, LeaseSession } from '../entities';
import {
	dbNowLiteral,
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

export interface HeldLeaseRow {
	key: string;
	fencingToken: number;
}

export interface DesiredLease {
	key: string;
	data: Record<string, unknown>;
	dataHash: string;
}

export interface StoredLeaseDigest {
	key: string;
	dataHash: string;
}

const DIGEST_CHUNK_SIZE = 500;

const INSERT_CHUNK_SIZE = 100;

const REPLACE_CHUNK_SIZE = 100;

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

	private readonly tableName: string;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new LeaseTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
		this.tableName = dataSource.driver.escape(`${config.tablePrefix}lease`);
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
					revokedAt: null,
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

	/** Returns the stored data hash of each key that has a lease row. */
	async findDigests(
		leaseKind: string,
		keys: readonly string[],
		ctx: OperationContext,
	): Promise<StoredLeaseDigest[]> {
		const manager = this.table.managerFor(ctx);
		const digests: StoredLeaseDigest[] = [];
		for (let start = 0; start < keys.length; start += DIGEST_CHUNK_SIZE) {
			const rows = await manager
				.createQueryBuilder(Lease, 'l')
				.select(['l.key', 'l.dataHash'])
				.where('l.leaseKind = :leaseKind', { leaseKind })
				.andWhere('l.key IN (:...keys)', { keys: keys.slice(start, start + DIGEST_CHUNK_SIZE) })
				.getMany();
			for (const row of rows) {
				digests.push({ key: row.key, dataHash: row.dataHash });
			}
		}
		return digests;
	}

	/** Inserts the leases and skips keys that already have a row. */
	async insertNew(
		leaseKind: string,
		leases: readonly DesiredLease[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		for (let start = 0; start < leases.length; start += INSERT_CHUNK_SIZE) {
			await manager
				.createQueryBuilder()
				.insert()
				.into(Lease)
				.values(
					leases.slice(start, start + INSERT_CHUNK_SIZE).map(
						// TypeORM's insert type rejects Record<string, unknown> for the JSON column.
						(lease) =>
							({
								leaseKind,
								key: lease.key,
								data: lease.data,
								dataHash: lease.dataHash,
							}) as QueryDeepPartialEntity<Lease>,
					),
				)
				.orIgnore()
				.execute();
		}
	}

	/** Replaces the data of existing leases, resets their start backoff and marks held ones revoked. */
	async replaceData(
		leaseKind: string,
		leases: readonly DesiredLease[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		// No key column is set, so Postgres takes a no-key lock and does not wait on a holder's FOR KEY SHARE fence.
		// A held row keeps its first revoke time, so a second change does not push the hand-over deadline back.
		if (this.isPostgres) {
			for (let start = 0; start < leases.length; start += REPLACE_CHUNK_SIZE) {
				const parameters: string[] = [leaseKind];
				const rows = leases.slice(start, start + REPLACE_CHUNK_SIZE).map((lease) => {
					parameters.push(lease.key, JSON.stringify(lease.data), lease.dataHash);
					const first = parameters.length - 2;
					return `($${first}, $${first + 1}, $${first + 2})`;
				});
				await manager.query(
					`UPDATE ${this.tableName} AS l SET
						"data" = v.data::json,
						"dataHash" = v.hash,
						"failedStartAttempts" = 0,
						"nextStartAttemptAt" = NULL,
						"lastError" = NULL,
						"lastErrorAt" = NULL,
						"updatedAt" = ${dbNowLiteral(true)},
						"revokedAt" = CASE WHEN l."leaseSessionId" IS NULL THEN NULL ELSE COALESCE(l."revokedAt", ${dbStatementStartLiteral(true)}) END
					FROM (VALUES ${rows.join(', ')}) AS v(key, data, hash)
					WHERE l."leaseKind" = $1 AND l."key" = v.key`,
					parameters,
				);
			}
			return;
		}
		for (const lease of leases) {
			await manager
				.createQueryBuilder()
				.update(Lease)
				.set({
					data: lease.data,
					dataHash: lease.dataHash,
					failedStartAttempts: 0,
					nextStartAttemptAt: null,
					lastError: null,
					lastErrorAt: null,
					revokedAt: () =>
						`CASE WHEN "leaseSessionId" IS NULL THEN NULL ELSE COALESCE("revokedAt", ${dbStatementStartLiteral(this.isPostgres)}) END`,
				})
				.where('"leaseKind" = :leaseKind AND "key" = :key', { leaseKind, key: lease.key })
				.execute();
		}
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
