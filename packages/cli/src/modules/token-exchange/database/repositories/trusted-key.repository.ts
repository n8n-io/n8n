import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { TrustedKeyEntity } from '../entities/trusted-key.entity';

class TrustedKeyTable extends BaseRepository<TrustedKeyEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(TrustedKeyEntity, dataSource.manager, transactionRunner);
	}
}

@Service()
export class TrustedKeyRepository {
	private readonly table: TrustedKeyTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new TrustedKeyTable(dataSource, transactionRunner);
	}

	async findAll(ctx: OperationContext): Promise<TrustedKeyEntity[]> {
		return await this.table.managerFor(ctx).find(TrustedKeyEntity);
	}

	async findBySourceAndKid(
		sourceId: string,
		kid: string,
		ctx: OperationContext,
	): Promise<TrustedKeyEntity | null> {
		return await this.table.managerFor(ctx).findOneBy(TrustedKeyEntity, { sourceId, kid });
	}

	async findAllByKid(kid: string, ctx: OperationContext): Promise<TrustedKeyEntity[]> {
		return await this.table.managerFor(ctx).findBy(TrustedKeyEntity, { kid });
	}
}
