import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';

import { LeaseKind } from '../entities';
import { BaseRepository } from './base-repository';
import { type OperationContext, TransactionRunner } from '../services/transaction';
import {
	dbClockNowLiteral,
	dbStatementStartLiteral,
	dbStatementStartPlusMsLiteral,
} from '../utils/dialect-time';

class LeaseKindTable extends BaseRepository<LeaseKind> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(LeaseKind, dataSource.manager, transactionRunner);
	}
}

@Service()
export class LeaseKindRepository {
	private readonly table: LeaseKindTable;

	private readonly isPostgres: boolean;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new LeaseKindTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
	}

	async fetchKinds(ctx: OperationContext): Promise<string[]> {
		const rows = await this.table.managerFor(ctx).find(LeaseKind, { select: { kind: true } });
		return rows.map(({ kind }) => kind);
	}

	/** Inserts the kind row with its default settings, or does nothing when it exists. */
	async insertIfMissing(kind: string, ctx: OperationContext): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(LeaseKind)
			.values({ kind })
			.orIgnore()
			.execute();
	}

	/** Locks the kind row and returns its fencing token counter, or undefined when the row is missing. */
	async lockAndFetchTokenCounter(kind: string, ctx: OperationContext): Promise<number | undefined> {
		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder(LeaseKind, 'leaseKind')
			.where('leaseKind.kind = :kind', { kind });
		// Claims of a kind wait here so token ranges never overlap, and session inserts that reference the row do not wait; SQLite write transactions already run one at a time.
		if (this.isPostgres) query.setLock('for_no_key_update');
		const row = await query.getOne();
		return row?.fencingTokenCounter;
	}

	/** Sets the round as the kind's sync lock holder when the lock is free or expired; returns whether it did. */
	async takeSyncLock(
		kind: string,
		roundId: string,
		lockSeconds: number,
		ctx: OperationContext,
	): Promise<boolean> {
		assertLockSeconds(lockSeconds);
		const now = dbClockNowLiteral(this.isPostgres);
		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder()
			.update(LeaseKind)
			.set({
				syncLockRoundId: roundId,
				syncLockExpiresAt: () => dbStatementStartPlusMsLiteral(this.isPostgres, lockSeconds * 1000),
			});
		if (this.isPostgres) {
			// SKIP LOCKED never waits on the claim's kind-row lock; FOR NO KEY UPDATE does not conflict with the FOR KEY SHARE of foreign-key inserts.
			const target = manager
				.createQueryBuilder(LeaseKind, 'lk')
				.select('lk.kind')
				.where('lk.kind = :kind')
				.andWhere(`(lk.syncLockRoundId IS NULL OR lk.syncLockExpiresAt <= ${now})`)
				.setLock('for_no_key_update')
				.setOnLocked('skip_locked')
				.getQuery();
			query.where(`kind IN (${target})`, { kind });
		} else {
			query.where(`kind = :kind AND ("syncLockRoundId" IS NULL OR "syncLockExpiresAt" <= ${now})`, {
				kind,
			});
		}
		const result = await query.execute();
		return result.affected === 1;
	}

	/** Extends the lock for the round that still holds it; returns false when the lock expired or another round took it. On Postgres, call it inside the sync transaction: its row lock keeps another round's take out until commit. */
	async confirmAndExtendSyncLock(
		kind: string,
		roundId: string,
		lockSeconds: number,
		ctx: OperationContext,
	): Promise<boolean> {
		assertLockSeconds(lockSeconds);
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(LeaseKind)
			.set({
				syncLockExpiresAt: () => dbStatementStartPlusMsLiteral(this.isPostgres, lockSeconds * 1000),
			})
			.where(
				`kind = :kind AND "syncLockRoundId" = :roundId AND "syncLockExpiresAt" > ${dbClockNowLiteral(this.isPostgres)}`,
				{ kind, roundId },
			)
			.execute();
		return result.affected === 1;
	}

	/** Clears the lock when the round still holds it. */
	async releaseSyncLock(kind: string, roundId: string, ctx: OperationContext): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(LeaseKind)
			.set({ syncLockRoundId: null, syncLockExpiresAt: null })
			.where('kind = :kind AND "syncLockRoundId" = :roundId', { kind, roundId })
			.execute();
	}

	/** Moves lastFullSyncAt to now when the interval has passed; returns the time written only to the instance that moved it. */
	async setAndFetchLastFullSyncAtIfDue(
		kind: string,
		intervalSeconds: number,
		ctx: OperationContext,
	): Promise<Date | undefined> {
		if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 1) {
			throw new UnexpectedError('Full sync interval seconds must be a positive safe integer');
		}
		return await this.table.runInTransaction(ctx, async (manager) => {
			const result = await manager
				.createQueryBuilder()
				.update(LeaseKind)
				.set({ lastFullSyncAt: () => dbStatementStartLiteral(this.isPostgres) })
				.where(
					`kind = :kind AND ("lastFullSyncAt" IS NULL OR "lastFullSyncAt" <= ${dbStatementStartPlusMsLiteral(this.isPostgres, -intervalSeconds * 1000)})`,
					{ kind },
				)
				.execute();
			if (result.affected !== 1) return undefined;
			const row = await manager.findOneByOrFail(LeaseKind, { kind });
			return row.lastFullSyncAt ?? undefined;
		});
	}

	async clearLastFullSyncAtIfUnchanged(
		kind: string,
		writtenAt: Date,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(LeaseKind)
			.set({ lastFullSyncAt: null })
			.where('kind = :kind AND "lastFullSyncAt" = :writtenAt', { kind, writtenAt })
			.execute();
	}

	/** Moves the fencing token counter up by `count`. Call it after `lockAndFetchTokenCounter` in the same transaction, so token ranges never overlap. Rejects a `count` below one. */
	async advanceTokenCounter(kind: string, count: number, ctx: OperationContext): Promise<void> {
		if (!Number.isSafeInteger(count) || count < 1) {
			throw new UnexpectedError('Token reservation must be a positive safe integer');
		}
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(LeaseKind)
			.set({ fencingTokenCounter: () => `"fencingTokenCounter" + ${count}` })
			.where('kind = :kind', { kind })
			.execute();
	}
}

function assertLockSeconds(lockSeconds: number): void {
	if (!Number.isSafeInteger(lockSeconds) || lockSeconds < 1) {
		throw new UnexpectedError('Sync lock seconds must be a positive safe integer');
	}
}
