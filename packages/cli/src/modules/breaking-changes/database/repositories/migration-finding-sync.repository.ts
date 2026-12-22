import type { BreakingChangeVersion } from '@n8n/api-types';
import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { MigrationFindingSync } from '../entities/migration-finding-sync.entity';

export type MigrationFindingSyncRecord = Pick<
	MigrationFindingSync,
	'targetVersion' | 'syncedAt' | 'ruleSetFingerprint'
>;

// File-private. Never exported, never registered with DI.
class MigrationFindingSyncTable extends BaseRepository<MigrationFindingSync> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(MigrationFindingSync, dataSource.manager, transactionRunner);
	}
}

@Service()
export class MigrationFindingSyncRepository {
	private readonly table: MigrationFindingSyncTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new MigrationFindingSyncTable(dataSource, transactionRunner);
	}

	async getForVersion(
		targetVersion: BreakingChangeVersion,
		ctx: OperationContext,
	): Promise<MigrationFindingSync | null> {
		return await this.table.managerFor(ctx).findOneBy(MigrationFindingSync, { targetVersion });
	}

	/** Inserts the record for the version, or overwrites it when one exists. */
	async upsertForVersion(record: MigrationFindingSyncRecord, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).upsert(MigrationFindingSync, record, ['targetVersion']);
	}

	/** Removes the record of the version, so the version reads as never synced. No-op without one. */
	async deleteForVersion(
		targetVersion: BreakingChangeVersion,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(MigrationFindingSync, { targetVersion });
	}
}
