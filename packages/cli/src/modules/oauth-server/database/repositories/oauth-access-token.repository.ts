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

	/**
	 * A token is active while its row exists and its credential is not revoked.
	 * A token of a person has no credential. The client-credentials grant always
	 * records the credential of the login. An expired credential does not stop a
	 * token that is already issued.
	 */
	async isActive(token: string, ctx: OperationContext): Promise<boolean> {
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(AccessToken, 't')
			.leftJoin('t.credential', 'c')
			.where('t.token = :token', { token })
			.andWhere('c.revokedAt IS NULL')
			.getExists();
	}
}
