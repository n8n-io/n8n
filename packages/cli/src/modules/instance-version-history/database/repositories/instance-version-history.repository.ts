import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { InstanceVersionHistory } from '../entities/instance-version-history.entity';

class InstanceVersionHistoryTable extends BaseRepository<InstanceVersionHistory> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InstanceVersionHistory, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InstanceVersionHistoryRepository {
	private readonly table: InstanceVersionHistoryTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InstanceVersionHistoryTable(dataSource, transactionRunner);
	}

	async listOldestFirst(ctx: OperationContext): Promise<InstanceVersionHistory[]> {
		return await this.table.managerFor(ctx).find(InstanceVersionHistory, {
			order: { createdAt: 'ASC' },
		});
	}

	async recordVersion(
		version: Pick<InstanceVersionHistory, 'major' | 'minor' | 'patch'>,
		ctx: OperationContext,
	): Promise<InstanceVersionHistory> {
		const manager = this.table.managerFor(ctx);
		const entry = manager.create(InstanceVersionHistory, version);
		return await manager.save(InstanceVersionHistory, entry);
	}
}
