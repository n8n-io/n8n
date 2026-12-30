import { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { LeaseKind, LeaseSession } from '../entities';
import { dbClockNowLiteral, dbTxNowLiteral, dbTxNowPlusMsLiteral } from '../utils/dialect-time';
import { BaseRepository } from './base-repository';
import { type OperationContext, TransactionRunner } from '../services/transaction';

const EXPIRED_SESSION_GRACE_MS = 10 * Time.minutes.toMilliseconds;

const EXPIRED_SESSION_DELETE_BATCH_SIZE = 1000;

class LeaseSessionTable extends BaseRepository<LeaseSession> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(LeaseSession, dataSource.manager, transactionRunner);
	}
}

export interface NewLeaseSession {
	id: string;
	leaseKind: string;
	hostId: string;
	bootId: string;
	leaseDurationSeconds: number;
}

@Service()
export class LeaseSessionRepository {
	private readonly table: LeaseSessionTable;

	private readonly isPostgres: boolean;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		config: DatabaseConfig,
	) {
		this.table = new LeaseSessionTable(dataSource, transactionRunner);
		this.isPostgres = config.type === 'postgresdb';
	}

	/** Inserts a session that expires one lease duration after the database time. */
	async insertSession(session: NewLeaseSession, ctx: OperationContext): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(LeaseSession)
			.values({
				...session,
				expiresAt: () => dbTxNowPlusMsLiteral(this.isPostgres, session.leaseDurationSeconds * 1000),
			})
			.execute();
	}

	/** Extends an unexpired session and returns true; returns false, without extending, when it expired or is gone. */
	async renewLive(
		id: string,
		leaseDurationSeconds: number,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(LeaseSession)
			.set({
				expiresAt: () => dbTxNowPlusMsLiteral(this.isPostgres, leaseDurationSeconds * 1000),
			})
			.where(`id = :id AND "expiresAt" > ${dbTxNowLiteral(this.isPostgres)}`, { id })
			.execute();
		return result.affected === 1;
	}

	/** Returns true when the session row exists and has not expired at the time of the check, after any lock wait. */
	async existsUnexpired(id: string, ctx: OperationContext): Promise<boolean> {
		const count = await this.table
			.managerFor(ctx)
			.createQueryBuilder(LeaseSession, 'leaseSession')
			.where(`id = :id AND "expiresAt" > ${dbClockNowLiteral(this.isPostgres)}`, { id })
			.getCount();
		return count === 1;
	}

	/** Counts the unexpired sessions of a lease kind, by database time. */
	async countUnexpired(leaseKind: string, ctx: OperationContext): Promise<number> {
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(LeaseSession, 'leaseSession')
			.where(`"leaseKind" = :leaseKind AND "expiresAt" > ${dbClockNowLiteral(this.isPostgres)}`, {
				leaseKind,
			})
			.getCount();
	}

	async deleteSession(id: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(LeaseSession, { id });
	}

	/** Deletes every session that expired more than 10 minutes ago, one kind and one batch at a time, until done or aborted, and returns the count. */
	async deleteLongExpired(signal: AbortSignal): Promise<number> {
		const kinds = await this.table.managerFor({}).find(LeaseKind, { select: { kind: true } });
		let total = 0;
		for (const { kind } of kinds) {
			let deleted = EXPIRED_SESSION_DELETE_BATCH_SIZE;
			while (deleted >= EXPIRED_SESSION_DELETE_BATCH_SIZE && !signal.aborted) {
				deleted = await this.deleteLongExpiredBatch(kind);
				total += deleted;
			}
		}
		return total;
	}

	private async deleteLongExpiredBatch(leaseKind: string): Promise<number> {
		const cutoff = dbTxNowPlusMsLiteral(this.isPostgres, -EXPIRED_SESSION_GRACE_MS);
		const manager = this.table.managerFor({});
		const batch = manager
			.createQueryBuilder(LeaseSession, 's')
			.select('s.id')
			.where(`s.leaseKind = :leaseKind AND s.expiresAt < ${cutoff}`)
			.limit(EXPIRED_SESSION_DELETE_BATCH_SIZE);
		if (this.isPostgres) batch.setLock('pessimistic_write').setOnLocked('skip_locked');
		const result = await manager
			.createQueryBuilder()
			.delete()
			.from(LeaseSession)
			.where(`id IN (${batch.getQuery()}) AND "expiresAt" < ${cutoff}`, { leaseKind })
			.execute();
		return result.affected ?? 0;
	}
}
