import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { BaseRepository } from './base-repository';
import { InvalidAuthToken } from '../entities';
import { type OperationContext, TransactionRunner } from '../services/transaction';

class InvalidAuthTokenTable extends BaseRepository<InvalidAuthToken> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(InvalidAuthToken, dataSource.manager, transactionRunner);
	}
}

@Service()
export class InvalidAuthTokenRepository {
	private readonly table: InvalidAuthTokenTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new InvalidAuthTokenTable(dataSource, transactionRunner);
	}

	async existsByToken(token: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(InvalidAuthToken, { token });
	}

	async insertToken(token: string, expiresAt: Date, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).insert(InvalidAuthToken, { token, expiresAt });
	}
}
