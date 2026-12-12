import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AccessToken } from '../entities/oauth-access-token.entity';

type NewAccessToken = {
	token: string;
	clientId: string;
	userId: string;
	expiresAt: number;
	resource: string;
	credentialId?: string;
};

@Service()
export class AccessTokenRepository extends BaseRepository<AccessToken> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AccessToken, dataSource.manager, transactionRunner);
	}

	async insertToken(token: NewAccessToken, ctx: OperationContext): Promise<void> {
		await this.managerFor(ctx).insert(AccessToken, token);
	}

	/** Deletes the access tokens of all users for one resource. Returns the rows affected. */
	async deleteByResource(resource: string, ctx: OperationContext): Promise<number> {
		const result = await this.managerFor(ctx).delete(AccessToken, { resource });
		return result.affected ?? 0;
	}

	/** A token is active while its row exists; revocation deletes the row. */
	async isActive(token: string): Promise<boolean> {
		return await this.existsBy({ token });
	}

	/** Deletes up to `limit` tokens that expired before `cutoff`. Returns the rows affected. */
	async deleteExpiredBatch(cutoff: number, limit: number, ctx: OperationContext): Promise<number> {
		const manager = this.managerFor(ctx);
		const batch = manager
			.createQueryBuilder(AccessToken, 'accessToken')
			.select('accessToken.token')
			.where('accessToken.expiresAt < :cutoff', { cutoff })
			.orderBy('accessToken.expiresAt', 'ASC')
			.limit(limit);

		const result = await manager
			.createQueryBuilder()
			.delete()
			.from(AccessToken)
			.where(`token IN (${batch.getQuery()})`)
			.setParameters(batch.getParameters())
			.execute();
		return result.affected ?? 0;
	}
}
