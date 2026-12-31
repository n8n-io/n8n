import type { McpClientConnectedPeriod } from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, IsNull, LessThanOrEqual, Or } from '@n8n/typeorm';

import { AccessToken } from '../entities/oauth-access-token.entity';
import { UserConsent } from '../entities/oauth-user-consent.entity';

const DAY_IN_MS = 24 * 60 * 60 * 1000;

type ConsentOwner = {
	id: string;
	firstName: string | null;
	lastName: string | null;
	email: string;
};

/** Names one grant: a client can have one for the public API and one for all other resources. */
export type GrantKey = Pick<UserConsent, 'userId' | 'clientId' | 'isPublicApi'>;

export type FindConnectedClientsOptions = {
	/** The grants for the public API, or the grants for all other resources. */
	isPublicApi: boolean;
	/** Restrict to a single user's consents (the "mine" view). */
	userId?: string;
	/** Join the owner so the caller can surface it (the "all" view). */
	withOwner?: boolean;
	/** Case-insensitive substring match on the client name. */
	name?: string;
	/** Restrict to a single owner (managers filtering the "all" view). */
	ownerId?: string;
	/**
	 * Restrict to these client ids. Used for the name-pattern "type" filter,
	 * which is resolved to matching clients up front (bounded by the registered
	 * client cap) so paging stays in SQL. Must be non-empty when provided.
	 */
	clientIds?: string[];
	/** Date bucket applied to the consent's `grantedAt`. */
	connected?: McpClientConnectedPeriod;
	/** Reference timestamp for the `connected` buckets. */
	now: number;
	skip?: number;
	/** When undefined, all matching rows are returned (no pagination). */
	take?: number;
};

@Service()
export class UserConsentRepository extends BaseRepository<UserConsent> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(UserConsent, dataSource.manager, transactionRunner);
	}

	/**
	 * Creates or renews the grant. A renewal keeps `lastUsedAt`: one grant can cover several
	 * resources of the client, so consent for another resource must not hide a recent use.
	 */
	async saveGrant(
		{ userId, clientId, isPublicApi }: GrantKey,
		scope: string[],
		ctx: OperationContext,
	): Promise<void> {
		await this.managerFor(ctx).upsert(
			UserConsent,
			{ userId, clientId, isPublicApi, scope, grantedAt: Date.now() },
			['userId', 'clientId', 'isPublicApi'],
		);
	}

	async findGrant(
		{ userId, clientId, isPublicApi }: GrantKey,
		ctx: OperationContext,
	): Promise<UserConsent | null> {
		return await this.managerFor(ctx).findOneBy(UserConsent, { userId, clientId, isPublicApi });
	}

	async findGrantWithUser(
		{ userId, clientId, isPublicApi }: GrantKey,
		ctx: OperationContext,
	): Promise<UserConsent | null> {
		return await this.managerFor(ctx).findOne(UserConsent, {
			where: { userId, clientId, isPublicApi },
			relations: ['user'],
		});
	}

	async deleteGrant(
		{ userId, clientId, isPublicApi }: GrantKey,
		ctx: OperationContext,
	): Promise<void> {
		await this.managerFor(ctx).delete(UserConsent, { userId, clientId, isPublicApi });
	}

	/**
	 * Stamps the last time the client used the user's grant, in one conditional
	 * update. The write happens only when the stored time is missing or at least
	 * `minIntervalMs` before `usedAt`, so all mains share the throttle and the time
	 * never moves backwards. A missing grant is a no-op.
	 *
	 * The write also requires `accessToken` to still exist for this user and client.
	 * Revocation deletes the grant's tokens, so a delayed use of an old grant cannot
	 * stamp a grant that was created again after it.
	 */
	async recordLastUsed({
		userId,
		clientId,
		isPublicApi,
		accessToken,
		usedAt,
		minIntervalMs,
	}: GrantKey & {
		accessToken: string;
		usedAt: Date;
		minIntervalMs: number;
	}): Promise<void> {
		const staleBefore = new Date(usedAt.getTime() - minIntervalMs);
		const activeToken = this.manager
			.createQueryBuilder()
			.select('1')
			.from(AccessToken, 'active_token')
			.where('active_token.token = :accessToken', { accessToken })
			.andWhere('active_token.userId = :tokenUserId', { tokenUserId: userId })
			.andWhere('active_token.clientId = :tokenClientId', { tokenClientId: clientId });
		await this.createQueryBuilder()
			.update(UserConsent)
			.set({ lastUsedAt: usedAt })
			.where({
				userId,
				clientId,
				isPublicApi,
				lastUsedAt: Or(IsNull(), LessThanOrEqual(staleBefore)),
			})
			.andWhere(`EXISTS (${activeToken.getQuery()})`, activeToken.getParameters())
			.execute();
	}

	/**
	 * Connected clients (a consent joined with its client) matching the given
	 * filters, newest grant first. Name/owner/date filters and pagination run
	 * in SQL; the returned `total` is the full match count ignoring skip/take.
	 * The `type` filter is a name-pattern match the DB can't express and is
	 * applied by the caller.
	 */
	async findConnectedClients(
		options: FindConnectedClientsOptions,
	): Promise<{ rows: UserConsent[]; total: number }> {
		const qb = this.createQueryBuilder('consent')
			.leftJoinAndSelect('consent.client', 'client')
			// First-party clients are internal per-resource virtual clients (e.g. form
			// triggers), not user-manageable OAuth clients — keep them out of the list.
			.andWhere('client.isFirstParty = :isFirstParty', { isFirstParty: false })
			.andWhere('consent.isPublicApi = :isPublicApi', { isPublicApi: options.isPublicApi });

		if (options.withOwner) {
			// A query builder skips eager relations, and a service account's name is in `details`.
			qb.leftJoinAndSelect('consent.user', 'user').leftJoinAndSelect('user.details', 'userDetails');
		}
		if (options.userId) qb.andWhere('consent.userId = :userId', { userId: options.userId });
		if (options.ownerId) qb.andWhere('consent.userId = :ownerId', { ownerId: options.ownerId });
		if (options.clientIds) {
			qb.andWhere('consent.clientId IN (:...clientIds)', { clientIds: options.clientIds });
		}

		if (options.name?.trim()) {
			qb.andWhere('LOWER(client.name) LIKE :name', {
				name: `%${options.name.trim().toLowerCase()}%`,
			});
		}

		if (options.connected === 'last7') {
			qb.andWhere('consent.grantedAt >= :bound', { bound: options.now - 7 * DAY_IN_MS });
		} else if (options.connected === 'last30') {
			qb.andWhere('consent.grantedAt >= :bound', { bound: options.now - 30 * DAY_IN_MS });
		} else if (options.connected === 'older') {
			qb.andWhere('consent.grantedAt < :bound', { bound: options.now - 30 * DAY_IN_MS });
		}

		qb.orderBy('consent.grantedAt', 'DESC');

		if (options.take !== undefined) qb.skip(options.skip ?? 0).take(options.take);

		const [rows, total] = await qb.getManyAndCount();
		return { rows, total };
	}

	/**
	 * Distinct owners across every consent of an MCP client, for the "Connected by" filter. Not
	 * scoped by the current filters, so the dropdown always lists all owners.
	 * First-party (internal) client consents are excluded, matching the list.
	 */
	async findConsentOwners(): Promise<ConsentOwner[]> {
		return await this.createQueryBuilder('consent')
			.innerJoin('consent.user', 'user')
			.innerJoin('consent.client', 'client')
			.where('client.isFirstParty = :isFirstParty', { isFirstParty: false })
			.andWhere('consent.isPublicApi = :isPublicApi', { isPublicApi: false })
			.select('user.id', 'id')
			.addSelect('user.firstName', 'firstName')
			.addSelect('user.lastName', 'lastName')
			.addSelect('user.email', 'email')
			.distinct(true)
			.getRawMany<ConsentOwner>();
	}

	/**
	 * Count connected-client consents, optionally scoped to a single user. Backs
	 * the "mine"/"all" tab totals. Excludes first-party (internal) client consents
	 * so the totals match the listing.
	 */
	async countConnectedConsents({
		isPublicApi,
		userId,
	}: { isPublicApi: boolean; userId?: string }): Promise<number> {
		return await this.count({
			where: {
				isPublicApi,
				...(userId ? { userId } : {}),
				client: { isFirstParty: false },
			},
		});
	}
}
