import type { McpServerUrlTarget } from '@n8n/api-types';
import {
	BaseRepository,
	isUniqueConstraintError,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, LessThan, Not } from '@n8n/typeorm';

import { McpServerBlock } from '../entities/mcp-server-block.entity';
import { McpServerConnection } from '../entities/mcp-server-connection.entity';
import { McpServerVersion } from '../entities/mcp-server-version.entity';
import { McpServer } from '../entities/mcp-server.entity';

class McpServerConnectionTable extends BaseRepository<McpServerConnection> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServerConnection, dataSource.manager, transactionRunner);
	}
}

/** One AI client of one person on one URL of a server. */
export type McpServerConnectionKey = Pick<
	McpServerConnection,
	'serverId' | 'userId' | 'oauthClientId' | 'target'
>;

/** A connection key for test fixtures. The target defaults to the server URL. */
export type McpServerConnectionFixtureKey = Omit<McpServerConnectionKey, 'target'> &
	Partial<Pick<McpServerConnection, 'target'>>;

export type McpServerConnectionFixtureRow = McpServerConnectionFixtureKey &
	Pick<McpServerConnection, 'clientName'> &
	Partial<Pick<McpServerConnection, 'firstUsedAt' | 'lastUsedAt'>>;

@Service()
export class McpServerConnectionRepository {
	private readonly table: McpServerConnectionTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerConnectionTable(dataSource, transactionRunner);
	}

	async findForClient(
		key: McpServerConnectionKey,
		ctx: OperationContext = {},
	): Promise<McpServerConnection | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServerConnection, key);
	}

	/**
	 * Writes a first use only if the URL still serves the same slug. A request that started with
	 * member access must not add a test connection after the switch goes back to editors.
	 */
	async insertFirstUse(
		key: McpServerConnectionKey,
		expected: Pick<McpServer, 'slug' | 'previewAccess'>,
		clientName: string,
		usedAt: Date,
		ctx: OperationContext = {},
	): Promise<boolean> {
		try {
			return await this.table.runInTransaction(ctx, async (manager) => {
				// Hold a shared row lock on Postgres so a concurrent URL change either finishes
				// first (and this check sees the new slug) or waits until this insert commits
				// (and counts and deletes it). SQLite serialises writes.
				const query = manager
					.createQueryBuilder(McpServer, 'server')
					.innerJoin(
						McpServerVersion,
						'version',
						key.target === 'preview'
							? 'version.id = server.draftVersionId'
							: 'version.id = server.publishedVersionId',
					)
					.select('server.id')
					.where('server.id = :serverId AND version.slug = :slug AND server.deletedAt IS NULL', {
						serverId: key.serverId,
						slug: expected.slug,
					});
				if (key.target === 'preview' && expected.previewAccess === 'members') {
					query.andWhere('server.previewAccess = :access', { access: 'members' });
				}
				if (manager.connection.options.type === 'postgres') {
					query.setLock('pessimistic_read');
				}
				if (!(await query.getOne())) return false;

				await manager.insert(McpServerConnection, {
					...key,
					clientName,
					firstUsedAt: usedAt,
					lastUsedAt: usedAt,
				});
				return true;
			});
		} catch (error) {
			if (isUniqueConstraintError(error)) return false;
			throw error;
		}
	}

	/** Sets the last use, only when the stored one is older than `olderThan`. */
	async updateLastUse(
		key: McpServerConnectionKey,
		usedAt: Date,
		olderThan: Date,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.update(
				McpServerConnection,
				{ ...key, lastUsedAt: LessThan(olderThan) },
				{ lastUsedAt: usedAt },
			);
	}

	/** The last use first. With `target`, only the connections of that URL. */
	async listByServer(
		serverId: string,
		ctx: OperationContext = {},
		target?: McpServerUrlTarget,
	): Promise<McpServerConnection[]> {
		return await this.table.managerFor(ctx).find(McpServerConnection, {
			where: { serverId, ...(target && { target }) },
			order: { lastUsedAt: 'DESC', userId: 'ASC', oauthClientId: 'ASC' },
		});
	}

	/** The IDs of the people who connected to the server, each one time. */
	async listUserIdsByServer(serverId: string, ctx: OperationContext = {}): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerConnection, 'connection')
			.select('DISTINCT connection.userId', 'userId')
			.where('connection.serverId = :serverId', { serverId })
			.getRawMany<{ userId: string }>();
		return rows.map((row) => row.userId);
	}

	/** The number of people with at least one active (not blocked) client, for each server. */
	async countActiveByServers(
		serverIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, number>> {
		if (serverIds.length === 0) return new Map();
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerConnection, 'connection')
			.leftJoin(
				McpServerBlock,
				'block',
				'block.serverId = connection.serverId AND block.userId = connection.userId',
			)
			.select('connection.serverId', 'serverId')
			.addSelect('COUNT(DISTINCT connection.userId)', 'count')
			.where('connection.serverId IN (:...serverIds)', { serverIds })
			.andWhere('block.userId IS NULL')
			.groupBy('connection.serverId')
			.getRawMany<{ serverId: string; count: string | number }>();
		return new Map(rows.map((row) => [row.serverId, Number(row.count)]));
	}

	/** Total non-blocked AI client connections across all non-deleted servers, for the daily snapshot. */
	async countActiveConnections(ctx: OperationContext = {}): Promise<number> {
		const row = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerConnection, 'connection')
			.innerJoin(McpServer, 'server', 'server.id = connection.serverId')
			.leftJoin(
				McpServerBlock,
				'block',
				'block.serverId = connection.serverId AND block.userId = connection.userId',
			)
			.select('COUNT(*)', 'count')
			.where('server.deletedAt IS NULL')
			.andWhere("connection.target = 'published'")
			.andWhere('block.userId IS NULL')
			.getRawOne<{ count: string | number }>();
		return Number(row?.count ?? 0);
	}

	/** Removes test connections of people who can no longer use the test URL. */
	async deletePreviewExcept(serverId: string, editorIds: string[], ctx: OperationContext) {
		await this.table.managerFor(ctx).delete(McpServerConnection, {
			serverId,
			target: 'preview',
			userId: Not(In(editorIds)),
		});
	}

	/** Deletes every client of the person on the server. */
	async deleteForPerson(
		serverId: string,
		userId: string,
		ctx: OperationContext = {},
	): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(McpServerConnection, { serverId, userId });
		return result.affected ?? 0;
	}

	/**
	 * Deletes every connection on the server, for example when its URL changes. With `target`, only
	 * the connections of that URL.
	 */
	async deleteForServer(
		serverId: string,
		ctx: OperationContext = {},
		target?: McpServerUrlTarget,
	): Promise<number> {
		const result = await this.table
			.managerFor(ctx)
			.delete(McpServerConnection, { serverId, ...(target && { target }) });
		return result.affected ?? 0;
	}

	/** Inserts a connection row with only the given columns, so database defaults apply. For test fixtures. */
	async insertFixture(row: McpServerConnectionFixtureRow): Promise<McpServerConnection> {
		const target = row.target ?? 'published';
		await this.table.manager.insert(McpServerConnection, { ...row, target });
		return await this.table.manager.findOneByOrFail(McpServerConnection, {
			serverId: row.serverId,
			userId: row.userId,
			oauthClientId: row.oauthClientId,
			target,
		});
	}

	/** Lists every connection row across all servers. For test fixtures. */
	async findAll(): Promise<McpServerConnection[]> {
		return await this.table.manager.find(McpServerConnection);
	}

	/** Sets the last-used timestamp directly. For test fixtures. */
	async setLastUsedAt(key: McpServerConnectionFixtureKey, lastUsedAt: Date): Promise<void> {
		await this.table.manager.update(
			McpServerConnection,
			{ target: 'published', ...key },
			{ lastUsedAt },
		);
	}

	/** Deletes every connection row. For test fixtures. */
	async deleteAll(): Promise<void> {
		await this.table.manager.delete(McpServerConnection, {});
	}
}
