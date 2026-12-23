import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, IsNull, LessThan, MoreThanOrEqual } from '@n8n/typeorm';

import { RefreshToken } from '../entities/oauth-refresh-token.entity';

type NewRefreshToken = {
	token: string;
	clientId: string;
	userId: string;
	expiresAt: number;
	scope: string[];
	resource: string;
	familyId: string;
};

@Service()
export class RefreshTokenRepository extends BaseRepository<RefreshToken> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(RefreshToken, dataSource.manager, transactionRunner);
	}

	async findByToken(
		token: string,
		clientId: string,
		ctx: OperationContext,
	): Promise<RefreshToken | null> {
		return await this.managerFor(ctx).findOne(RefreshToken, { where: { token, clientId } });
	}

	/**
	 * Marks an unused, unexpired (at `now`) refresh token as consumed. The row is
	 * kept so a later use of the same token can be recognized. Returns the rows
	 * affected, so a concurrent consumer of the same token sees 0.
	 */
	async consumeValidByToken(
		token: string,
		clientId: string,
		now: number,
		ctx: OperationContext,
	): Promise<number> {
<<<<<<< HEAD
		const result = await this.managerFor(ctx).delete(RefreshToken, {
			token,
			clientId,
			expiresAt: MoreThanOrEqual(now),
		});
		return result.affected ?? 0;
	}

=======
		const result = await this.table
			.managerFor(ctx)
			.update(
				RefreshToken,
				{ token, clientId, consumedAt: IsNull(), expiresAt: MoreThanOrEqual(now) },
				{ consumedAt: now },
			);
		return result.affected ?? 0;
	}

	/** Finds the unused, unexpired (at `now`) refresh token of one family. */
	async findCurrentInFamily(
		clientId: string,
		familyId: string,
		now: number,
		ctx: OperationContext,
	): Promise<RefreshToken | null> {
		return await this.table.managerFor(ctx).findOne(RefreshToken, {
			where: { clientId, familyId, consumedAt: IsNull(), expiresAt: MoreThanOrEqual(now) },
		});
	}

	/** Deletes the expired refresh tokens, consumed or not, that a user holds for a client. */
	async deleteExpiredForGrant(
		clientId: string,
		userId: string,
		now: number,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(RefreshToken, {
			clientId,
			userId,
			expiresAt: LessThan(now),
		});
	}

	/** Deletes every refresh token, consumed or not, of one family. */
	async deleteFamily(clientId: string, familyId: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(RefreshToken, { clientId, familyId });
	}

	/** Deletes every refresh token, consumed or not, that a user holds for a client. */
	async deleteByClientAndUser(
		clientId: string,
		userId: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).delete(RefreshToken, { clientId, userId });
	}

	async deleteByTokenAndClient(
		token: string,
		clientId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table.managerFor(ctx).delete(RefreshToken, { token, clientId });
		return (result.affected ?? 0) > 0;
	}

>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))
	/** Deletes the tokens of one user for one resource, on all clients. Returns the rows affected. */
	async deleteByUserAndResource(
		userId: string,
		resource: string,
		ctx: OperationContext,
	): Promise<number> {
		const result = await this.managerFor(ctx).delete(RefreshToken, { userId, resource });
		return result.affected ?? 0;
	}

	/** Deletes the tokens of all users for one resource. Returns the rows affected. */
	async deleteByResource(resource: string, ctx: OperationContext): Promise<number> {
		const result = await this.managerFor(ctx).delete(RefreshToken, { resource });
		return result.affected ?? 0;
	}

	async insertToken(token: NewRefreshToken, ctx: OperationContext): Promise<void> {
		await this.managerFor(ctx).insert(RefreshToken, token);
	}
}
