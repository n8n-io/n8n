import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { type BaseEntity, DataSource, In, LessThan } from '@n8n/typeorm';

import { ModelUsageEntity } from '../entities/model-usage.entity';

/** About 15,500 parameters for each insert: below the limits of Postgres and SQLite. */
const INSERT_CHUNK_SIZE = 500;

type RequiredColumns = 'callId' | 'finishedAt' | 'callerType' | 'provider' | 'model';

/** A row to insert. Columns left out get NULL, or their default in the migration. */
export type NewModelUsageRow = Pick<ModelUsageEntity, RequiredColumns> &
	Partial<Omit<ModelUsageEntity, RequiredColumns | keyof BaseEntity>>;

class ModelUsageTable extends BaseRepository<ModelUsageEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ModelUsageEntity, dataSource.manager, transactionRunner);
	}
}

/** The only reader and writer of `model_usage`. */
@Service()
export class ModelUsageRepository {
	private readonly table: ModelUsageTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelUsageTable(dataSource, transactionRunner);
	}

	/**
	 * Inserts the rows in chunks. A row whose `callId` is already stored is skipped, because
	 * two capture points that see the same call report the same `callId`.
	 */
	async insertIgnoringDuplicates(
		rows: readonly NewModelUsageRow[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
			await manager
				.createQueryBuilder()
				.insert()
				.into(ModelUsageEntity)
				.values(rows.slice(offset, offset + INSERT_CHUNK_SIZE))
				// Both drivers render ON CONFLICT DO NOTHING, which skips unique conflicts only.
				.orIgnore()
				.updateEntity(false)
				.execute();
		}
	}

	/**
	 * Deletes up to `limit` of the oldest calls that finished before `cutoff`, and returns how
	 * many it deleted. Call it again until it returns less than `limit`.
	 */
	async deleteFinishedBefore(cutoff: Date, limit: number, ctx: OperationContext): Promise<number> {
		const manager = this.table.managerFor(ctx);

		// Select first, so one delete never holds more than `limit` rows. The finishedAt index serves it.
		const expired = await manager.find(ModelUsageEntity, {
			select: { callId: true },
			where: { finishedAt: LessThan(cutoff) },
			order: { finishedAt: 'ASC' },
			take: limit,
		});
		if (expired.length === 0) return 0;

		const { affected } = await manager.delete(ModelUsageEntity, {
			callId: In(expired.map(({ callId }) => callId)),
		});
		return affected ?? 0;
	}
}
