import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { Brackets, DataSource, IsNull, MoreThan } from '@n8n/typeorm';

import { OAuthClientCredential } from '../entities/oauth-client-credential.entity';

class OAuthClientCredentialTable extends BaseRepository<OAuthClientCredential> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(OAuthClientCredential, dataSource.manager, transactionRunner);
	}
}

@Service()
export class OAuthClientCredentialRepository {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new OAuthClientCredentialTable(dataSource, transactionRunner);
	}

	private readonly table: OAuthClientCredentialTable;

	/** Every credential of the client, the revoked and the expired ones too. */
	async findByClientId(clientId: string, ctx: OperationContext): Promise<OAuthClientCredential[]> {
		return await this.table.managerFor(ctx).findBy(OAuthClientCredential, { clientId });
	}

	/**
	 * Records a login with the credential. Returns false when the credential is
	 * revoked, or is expired at `at`. The update locks the row, so a revoke in
	 * another transaction cannot go between this check and the token that the
	 * login inserts.
	 */
	async markUsed(id: string, at: Date, ctx: OperationContext): Promise<boolean> {
		// One statement with both conditions. `update()` with a list of criteria matches by ID only.
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(OAuthClientCredential)
			.set({ lastUsedAt: at })
			.where({ id, revokedAt: IsNull() })
			.andWhere(
				new Brackets((qb) =>
					qb.where({ expiresAt: IsNull() }).orWhere({ expiresAt: MoreThan(at) }),
				),
			)
			.execute();
		return (result.affected ?? 0) > 0;
	}
}
