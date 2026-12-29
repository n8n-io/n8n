import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import { ExecutionMetadata } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class ExecutionMetadataTable extends BaseRepository<ExecutionMetadata> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionMetadata, dataSource.manager, transactionRunner);
	}
}

@Service()
export class ExecutionMetadataRepository {
	private readonly table: ExecutionMetadataTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ExecutionMetadataTable(dataSource, transactionRunner);
	}

	async upsertMetadata(
		rows: Array<Pick<ExecutionMetadata, 'executionId' | 'key' | 'value'>>,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).upsert(ExecutionMetadata, rows, {
			conflictPaths: { executionId: true, key: true },
		});
	}
}
