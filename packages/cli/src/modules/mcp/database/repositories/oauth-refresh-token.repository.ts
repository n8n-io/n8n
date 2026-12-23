import { Service } from '@n8n/di';
import { DataSource, IsNull, LessThan, MoreThanOrEqual, Repository } from '@n8n/typeorm';

import { RefreshToken } from '../entities/oauth-refresh-token.entity';
import { managerForGrant, type OAuthGrantContext } from '../oauth-grant-context';

@Service()
export class RefreshTokenRepository extends Repository<RefreshToken> {
	constructor(dataSource: DataSource) {
		super(RefreshToken, dataSource.manager);
	}

	async insertToken(
		token: Pick<RefreshToken, 'token' | 'clientId' | 'userId' | 'expiresAt' | 'familyId'>,
		ctx: OAuthGrantContext,
	): Promise<void> {
		await managerForGrant(ctx, this.manager).insert(RefreshToken, token);
	}

	async findByToken(
		token: string,
		clientId: string,
		ctx: OAuthGrantContext | undefined,
	): Promise<RefreshToken | null> {
		return await managerForGrant(ctx, this.manager).findOne(RefreshToken, {
			where: { token, clientId },
		});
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
		ctx: OAuthGrantContext,
	): Promise<number> {
		const result = await managerForGrant(ctx, this.manager).update(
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
		ctx: OAuthGrantContext,
	): Promise<RefreshToken | null> {
		return await managerForGrant(ctx, this.manager).findOne(RefreshToken, {
			where: { clientId, familyId, consumedAt: IsNull(), expiresAt: MoreThanOrEqual(now) },
		});
	}

	/** Deletes the expired refresh tokens, consumed or not, that a user holds for a client. */
	async deleteExpiredForGrant(
		clientId: string,
		userId: string,
		now: number,
		ctx: OAuthGrantContext,
	): Promise<void> {
		await managerForGrant(ctx, this.manager).delete(RefreshToken, {
			clientId,
			userId,
			expiresAt: LessThan(now),
		});
	}

	/** Deletes every refresh token, consumed or not, of one family. */
	async deleteFamily(clientId: string, familyId: string, ctx: OAuthGrantContext): Promise<void> {
		await managerForGrant(ctx, this.manager).delete(RefreshToken, { clientId, familyId });
	}
}
