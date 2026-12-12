import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { InsightsRaw } from './insights-raw.entity';

// File-private. Never exported, never registered with DI.
class InsightsRawTable extends BaseRepository<InsightsRaw> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InsightsRaw, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InsightsRawRepository {
	private readonly table: InsightsRawTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InsightsRawTable(dataSource, transactionRunner);
	}

	async insertEvents(events: InsightsRaw[], ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).insert(InsightsRaw, events);
	}

	/** Persists raw insight rows and returns them with generated ids. For test fixtures. */
	async saveFixtureEvents(events: InsightsRaw[], ctx: OperationContext): Promise<InsightsRaw[]> {
		return await this.table.managerFor(ctx).save(InsightsRaw, events);
	}

	// ponytail: returns SelectQueryBuilder while InsightsByPeriodRepository.compactSourceDataIntoInsightPeriod
	// still requires one; remove when InsightsByPeriodRepository owns raw-to-hour batch selection.
	getRawInsightsBatchQuery(compactionBatchSize: number, ctx: OperationContext) {
		// Build the query to gather raw insights data for the batch
		const manager = this.table.managerFor(ctx);
		const batchQuery = manager
			.createQueryBuilder<{
				id: number;
				metaId: number;
				type: string;
				value: number;
				periodStart: Date;
			}>(InsightsRaw, 'insightsRaw')
			.select(
				['id', 'metaId', 'type', 'value'].map((fieldName) =>
					manager.connection.driver.escape(fieldName),
				),
			)
			.addSelect('timestamp', 'periodStart')
			.orderBy('timestamp', 'ASC')
			.addOrderBy('id', 'ASC')
			.limit(compactionBatchSize);

		return batchQuery;
	}

	// ponytail: exposes table name only for InsightsByPeriodRepository.compactSourceDataIntoInsightPeriod;
	// remove when InsightsByPeriodRepository owns raw-to-hour batch selection.
	getTableName(ctx: OperationContext): string {
		return this.table.managerFor(ctx).connection.getMetadata(InsightsRaw).tableName;
	}
}
