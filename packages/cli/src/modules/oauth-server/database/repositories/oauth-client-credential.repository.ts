import { BaseRepository, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { Brackets, DataSource, In, IsNull, MoreThan, Not } from '@n8n/typeorm';

import {
	OAuthClientCredential,
	type OAuthClientCredentialType,
} from '../entities/oauth-client-credential.entity';

class OAuthClientCredentialTable extends BaseRepository<OAuthClientCredential> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(OAuthClientCredential, dataSource.manager, transactionRunner);
	}
}

export type NewOAuthClientCredential = {
	id: string;
	clientId: string;
	name: string;
	type: OAuthClientCredentialType;
	/** What the server checks a presented credential against, never the secret itself. */
	verifier: string;
	expiresAt: Date | null;
	createdById: string | null;
};

/** The credentials with which a client proves its identity to the OAuth server of n8n. */
@Service()
export class OAuthClientCredentialRepository {
	private readonly table: OAuthClientCredentialTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new OAuthClientCredentialTable(dataSource, transactionRunner);
	}

	async create(credential: NewOAuthClientCredential, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).insert(OAuthClientCredential, {
			...credential,
			lastUsedAt: null,
			revokedAt: null,
			revokedById: null,
		});
	}

	/** For the list that admins see: every credential of the client, revoked ones too, newest first, with who created and revoked it. */
	async findAllForAdminList(
		clientId: string,
		ctx: OperationContext,
	): Promise<OAuthClientCredential[]> {
		return await this.table.managerFor(ctx).find(OAuthClientCredential, {
			where: { clientId },
			relations: { createdBy: true, revokedBy: true },
			order: { createdAt: 'DESC', id: 'ASC' },
		});
	}

	/** Counts the credentials of the client that can log in: not revoked and not expired. */
	async countActive(clientId: string, now: Date, ctx: OperationContext): Promise<number> {
		return await this.table.managerFor(ctx).count(OAuthClientCredential, {
			where: [
				{ clientId, revokedAt: IsNull(), expiresAt: IsNull() },
				{ clientId, revokedAt: IsNull(), expiresAt: MoreThan(now) },
			],
		});
	}

	/** The last login with any credential of each client, by client ID. A client without a login is absent. */
	async findLastUsedAtByClientIds(
		clientIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, Date>> {
		if (clientIds.length === 0) return new Map();
		const used = await this.table.managerFor(ctx).find(OAuthClientCredential, {
			select: { clientId: true, lastUsedAt: true },
			where: { clientId: In(clientIds), lastUsedAt: Not(IsNull()) },
		});
		const lastUsedAt = new Map<string, Date>();
		for (const { clientId, lastUsedAt: at } of used) {
			const previous = lastUsedAt.get(clientId);
			if (at && (!previous || at > previous)) lastUsedAt.set(clientId, at);
		}
		return lastUsedAt;
	}

	/** The credential with this ID, only if it belongs to the client. */
	async findOneOfClient(
		id: string,
		clientId: string,
		ctx: OperationContext,
	): Promise<OAuthClientCredential | null> {
		return await this.table.managerFor(ctx).findOne(OAuthClientCredential, {
			where: { id, clientId },
			relations: { createdBy: true, revokedBy: true },
		});
	}

	/** The credential of the client whose verifier is this one. */
	async findOneByVerifier(
		clientId: string,
		verifier: string,
		ctx: OperationContext,
	): Promise<OAuthClientCredential | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(OAuthClientCredential, { clientId, verifier });
	}

	/**
	 * Revokes the credential, only if it is not revoked yet. Returns `true` when
	 * this call revoked it, and `false` when it is gone or another request revoked it first.
	 */
	async revoke(
		id: string,
		clientId: string,
		revokedById: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const { affected } = await this.table
			.managerFor(ctx)
			.update(
				OAuthClientCredential,
				{ id, clientId, revokedAt: IsNull() },
				{ revokedAt: new Date(), revokedById },
			);
		return (affected ?? 0) > 0;
	}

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
