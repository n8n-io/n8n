import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { InsightsMetadata } from './insights-metadata.entity';

// File-private. Never exported, never registered with DI.
class InsightsMetadataTable extends BaseRepository<InsightsMetadata> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InsightsMetadata, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InsightsMetadataRepository {
	private readonly table: InsightsMetadataTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InsightsMetadataTable(dataSource, transactionRunner);
	}

	async upsertWorkflowMetadata(metadata: InsightsMetadata[], ctx: OperationContext): Promise<void> {
		if (metadata.length === 0) return;

		await this.table.managerFor(ctx).upsert(InsightsMetadata, metadata, ['workflowId']);
	}

	async findByWorkflowIds(
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<InsightsMetadata[]> {
		if (workflowIds.length === 0) return [];

		return await this.table
			.managerFor(ctx)
			.findBy(InsightsMetadata, { workflowId: In(workflowIds) });
	}

	async findByWorkflowId(
		workflowId: string,
		ctx: OperationContext,
	): Promise<InsightsMetadata | null> {
		return await this.table.managerFor(ctx).findOneBy(InsightsMetadata, { workflowId });
	}

	/** Persists an insights metadata row and returns it with its generated id. For test fixtures. */
	async saveFixtureMetadata(
		metadata: InsightsMetadata,
		ctx: OperationContext,
	): Promise<InsightsMetadata> {
		return await this.table.managerFor(ctx).save(InsightsMetadata, metadata);
	}
}
