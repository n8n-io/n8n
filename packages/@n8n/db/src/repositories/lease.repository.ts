import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import type { SelectQueryBuilder, UpdateQueryBuilder } from '@n8n/typeorm';

import { Lease, LeaseSession } from '../entities';
import { dbNowLiteral, dbNowPlusMsLiteral, dbStatementNowLiteral } from '../utils/dialect-time';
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

	async existsClaimable(filter: ClaimableFilter, ctx: OperationContext): Promise<boolean> {
		assertFilter(filter);
		const query = this.table.managerFor(ctx).createQueryBuilder(Lease, 'l').select('1', 'found');
		this.applyClaimable(query, filter);
		const row = await query.limit(1).getRawOne();
		return row !== undefined;
	}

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
					claimedAt: () => dbNowLiteral(this.isPostgres),
					readyAt: null,
					failedStartAttempts: assignment.failedStartAttempts,
					nextStartAttemptAt: () =>
						dbNowPlusMsLiteral(this.isPostgres, assignment.backoffSeconds * 1000),
				})
				.where('"leaseKind" = :leaseKind AND "key" = :key', {
					leaseKind,
					key: assignment.key,
				})
				.execute();
		}
	}

	async markReady(fence: LeaseHolderFence, ctx: OperationContext): Promise<boolean> {
		assertFence(fence);
		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder()
			.update(Lease)
			.set({
				readyAt: () => dbNowLiteral(this.isPostgres),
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
			.andWhere(`s.expiresAt > ${dbStatementNowLiteral(this.isPostgres)}`)
			.getQuery();
		query
			.where('l.leaseKind = :claimKind', { claimKind: filter.leaseKind })
			.andWhere(
				`(l.leaseSessionId IS NULL OR (l.leaseSessionId <> :ownSessionId AND NOT EXISTS ${sessionAlive}))`,
				{ ownSessionId: filter.ownSessionId },
			)
			.andWhere(
				`(l.nextStartAttemptAt IS NULL OR l.nextStartAttemptAt <= ${dbNowLiteral(this.isPostgres)})`,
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
