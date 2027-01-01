import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, MoreThan } from '@n8n/typeorm';

import { AuthorizationCode } from '../entities/oauth-authorization-code.entity';
import { type ResourceFilter, whereResource } from '../resource-filter';

class AuthorizationCodeTable extends BaseRepository<AuthorizationCode> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AuthorizationCode, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AuthorizationCodeRepository {
	private readonly table: AuthorizationCodeTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AuthorizationCodeTable(dataSource, transactionRunner);
	}

	async insertCode(
		code: Pick<
			AuthorizationCode,
			| 'code'
			| 'clientId'
			| 'userId'
			| 'redirectUri'
			| 'codeChallenge'
			| 'codeChallengeMethod'
			| 'state'
			| 'resource'
			| 'scope'
			| 'expiresAt'
			| 'used'
		>,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).insert(AuthorizationCode, code);
	}

	async findByCodeAndClient(
		code: string,
		clientId: string,
		ctx: OperationContext,
	): Promise<AuthorizationCode | null> {
		return await this.table.managerFor(ctx).findOne(AuthorizationCode, {
			where: { code, clientId },
		});
	}

	async findUnusedByCodeAndClient(
		code: string,
		clientId: string,
		ctx: OperationContext,
	): Promise<AuthorizationCode | null> {
		return await this.table.managerFor(ctx).findOne(AuthorizationCode, {
			where: { code, clientId, used: false },
		});
	}

	async removeCode(code: AuthorizationCode, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).remove(AuthorizationCode, code);
	}

	async markAsUsed(code: string, ctx: OperationContext): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(AuthorizationCode, { code, used: false }, { used: true });
		return (result.affected ?? 0) > 0;
	}

	async consumeCode(code: string, ctx: OperationContext): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(
				AuthorizationCode,
				{ code, used: false, expiresAt: MoreThan(Date.now()) },
				{ used: true },
			);
		return (result.affected ?? 0) > 0;
	}

	async deleteByClientAndUser(
		clientId: string,
		userId: string,
		ctx: OperationContext,
		filter?: ResourceFilter,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.delete(AuthorizationCode, { clientId, userId, ...whereResource(filter) });
	}
}
