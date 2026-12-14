import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AccessToken } from '../entities/oauth-access-token.entity';

type NewAccessToken = {
	token: string;
	clientId: string;
	userId: string;
	resource: string;
	credentialId?: string;
};

class AccessTokenTable extends BaseRepository<AccessToken> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AccessToken, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AccessTokenRepository {
	private readonly table: AccessTokenTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AccessTokenTable(dataSource, transactionRunner);
	}

	async insertToken(token: NewAccessToken, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).insert(AccessToken, token);
	}

	async findByToken(token: string, ctx: OperationContext): Promise<AccessToken | null> {
		return await this.table.managerFor(ctx).findOne(AccessToken, { where: { token } });
	}

	/** Deletes the access tokens of all users for one resource. Returns the rows affected. */
	async deleteByResource(resource: string, ctx: OperationContext): Promise<number> {
		const result = await this.table.managerFor(ctx).delete(AccessToken, { resource });
		return result.affected ?? 0;
	}

	async deleteByClientAndUser(
		clientId: string,
		userId: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(AccessToken, { clientId, userId });
	}

	async deleteByTokenAndClient(
		token: string,
		clientId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table.managerFor(ctx).delete(AccessToken, { token, clientId });
		return (result.affected ?? 0) > 0;
	}

	/** A token is active while its row exists; revocation deletes the row. */
	async isActive(token: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(AccessToken, { token });
	}
}
