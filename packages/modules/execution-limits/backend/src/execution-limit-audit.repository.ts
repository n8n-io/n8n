import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { ExecutionLimitAudit } from './execution-limit-audit.entity';
import type { RecordedExecutionLimitAuditEntry } from './execution-limits.types';

// A row binds 8 values, and SQLite allows 32,766 bound values for each statement.
const SQLITE_SAFE_INSERT_BATCH_SIZE = 4_000;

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

	async append(entries: RecordedExecutionLimitAuditEntry[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (let start = 0; start < entries.length; start += SQLITE_SAFE_INSERT_BATCH_SIZE) {
			await manager
				.createQueryBuilder()
				.insert()
				.into(ExecutionLimitAudit)
				.values(entries.slice(start, start + SQLITE_SAFE_INSERT_BATCH_SIZE))
				.updateEntity(false)
				.execute();
		}
	}
}
