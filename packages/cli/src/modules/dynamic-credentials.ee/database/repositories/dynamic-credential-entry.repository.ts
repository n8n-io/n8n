import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { DynamicCredentialEntry } from '../entities/dynamic-credential-entry';

class DynamicCredentialEntryTable extends BaseRepository<DynamicCredentialEntry> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(DynamicCredentialEntry, dataSource.manager, transactionRunner);
	}
}

@Service()
export class DynamicCredentialEntryRepository {
	private readonly table: DynamicCredentialEntryTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new DynamicCredentialEntryTable(dataSource, transactionRunner);
	}

	async findByKey(
		credentialId: string,
		subjectId: string,
		resolverId: string,
		ctx: OperationContext,
	): Promise<DynamicCredentialEntry | null> {
		return await this.table.managerFor(ctx).findOne(DynamicCredentialEntry, {
			where: { credentialId, subjectId, resolverId },
		});
	}

	async saveCredentialData(
		entry: DynamicCredentialEntry,
		data: string,
		ctx: OperationContext,
	): Promise<DynamicCredentialEntry> {
		entry.data = data;
		return await this.table.managerFor(ctx).save(DynamicCredentialEntry, entry);
	}

	async deleteByKey(
		credentialId: string,
		subjectId: string,
		resolverId: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.delete(DynamicCredentialEntry, { credentialId, subjectId, resolverId });
	}

	async deleteByResolverId(resolverId: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(DynamicCredentialEntry, { resolverId });
	}
}
