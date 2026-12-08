import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { ExecutionLimitAudit } from './execution-limit-audit.entity';
import type { RecordedExecutionLimitChange } from './execution-limits.types';

// A row binds up to 8 values, as `createdAt` uses its column default. SQLite accepts 32,766 in
// one statement, so 3,500 rows bind 28,000.
const SQLITE_SAFE_INSERT_BATCH_SIZE = 3_500;

class ExecutionLimitAuditTable extends BaseRepository<ExecutionLimitAudit> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ExecutionLimitAudit, dataSource.manager, transactionRunner);
	}
}

@Service()
export class ExecutionLimitAuditRepository {
	private readonly table: ExecutionLimitAuditTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ExecutionLimitAuditTable(dataSource, transactionRunner);
	}

	async append(changes: RecordedExecutionLimitChange[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (let start = 0; start < changes.length; start += SQLITE_SAFE_INSERT_BATCH_SIZE) {
			await manager
				.createQueryBuilder()
				.insert()
				.into(ExecutionLimitAudit)
				.values(changes.slice(start, start + SQLITE_SAFE_INSERT_BATCH_SIZE))
				.updateEntity(false)
				.execute();
		}
	}
}
