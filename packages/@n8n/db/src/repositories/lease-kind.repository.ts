import { DatabaseConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';

import { LeaseKind } from '../entities';
import { BaseRepository } from './base-repository';
import { type OperationContext, TransactionRunner } from '../services/transaction';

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
