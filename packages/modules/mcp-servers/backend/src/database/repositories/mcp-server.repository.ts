import type { ProjectType } from '@n8n/api-types';
import {
	BaseRepository,
	isUniqueConstraintError,
	Project,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { DataSource, In, IsNull } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { McpServerUrlReservedError } from '../../errors/mcp-server-url-reserved.error';
import { McpServerUrlTakenError } from '../../errors/mcp-server-url-taken.error';
import { McpServerReservedSlug } from '../entities/mcp-server-reserved-slug.entity';
import { McpServerTool } from '../entities/mcp-server-tool.entity';
import { McpServer } from '../entities/mcp-server.entity';

class McpServerTable extends BaseRepository<McpServer> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServer, dataSource.manager, transactionRunner);
	}
}

export type NewMcpServer = Pick<
	McpServer,
	'projectId' | 'name' | 'slug' | 'description' | 'createdById'
>;

export type McpServerFixtureRow = Partial<
	Pick<McpServer, 'id' | 'description' | 'createdById' | 'deletedAt'>
> &
	Pick<McpServer, 'projectId' | 'name' | 'slug'>;

export type McpServerChanges = Partial<Pick<McpServer, 'name' | 'description'>>;

export type McpServerProject = { name: string; type: ProjectType };

export type McpServerWithProject = { server: McpServer; project: McpServerProject };

/**
 * `reserved`: a deleted server used the slug, or a server moved away from it. A reserved slug never
 * goes back to the pool. Only the server that moved away from it can take it back.
 */
export type McpServerSlugStatus = 'free' | 'taken' | 'reserved';

/** The servers that `deletedAt` marks as deleted are hidden from every method, except the slug check. */
@Service()
export class McpServerRepository {
	private readonly table: McpServerTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerTable(dataSource, transactionRunner);
	}

	async create(row: NewMcpServer, ctx: OperationContext = {}): Promise<McpServer> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const server = manager.create(McpServer, { ...row, id: uuidv7(), deletedAt: null });
			try {
				await manager.insert(McpServer, server);
			} catch (error) {
				if (isUniqueConstraintError(error)) {
					throw new McpServerUrlTakenError();
				}
				throw error;
			}
			// Check after the insert so a concurrent URL change cannot slip the old slug in between.
			if (await manager.existsBy(McpServerReservedSlug, { slug: row.slug })) {
				throw new McpServerUrlReservedError();
			}
			return await manager.findOneByOrFail(McpServer, { id: server.id });
		});
	}

	async findInProject(
		projectId: string,
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServer | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(McpServer, { id: serverId, projectId, deletedAt: IsNull() });
	}

	/** Reads a server row and locks it for update on Postgres so concurrent URL changes serialize. */
	async findInProjectForUpdate(
		projectId: string,
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServer | null> {
		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder(McpServer, 'server')
			.where(
				'server.id = :serverId AND server.projectId = :projectId AND server.deletedAt IS NULL',
				{
					serverId,
					projectId,
				},
			);
		if (manager.connection.options.type === 'postgres') {
			query.setLock('pessimistic_write');
		}
		return await query.getOne();
	}

	/** The server that serves this URL slug. A deleted server serves nothing. */
	async findBySlug(slug: string, ctx: OperationContext = {}): Promise<McpServer | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServer, { slug, deletedAt: IsNull() });
	}

	/** Newest change first. `null` lists the servers of all projects. */
	async listInProjects(
		projectIds: string[] | null,
		ctx: OperationContext = {},
	): Promise<McpServer[]> {
		if (projectIds?.length === 0) return [];
		return await this.table.managerFor(ctx).find(McpServer, {
			where: {
				deletedAt: IsNull(),
				...(projectIds !== null && { projectId: In(projectIds) }),
			},
			order: { updatedAt: 'DESC', id: 'ASC' },
		});
	}

	async withProjects(
		servers: McpServer[],
		ctx: OperationContext = {},
	): Promise<McpServerWithProject[]> {
		const projectIds = [...new Set(servers.map((server) => server.projectId))];
		if (projectIds.length === 0) return [];
		const projects = await this.table
			.managerFor(ctx)
			.find(Project, { select: ['id', 'name', 'type'], where: { id: In(projectIds) } });
		const byId = new Map(projects.map((project) => [project.id, project]));
		return servers.flatMap((server) => {
			const project = byId.get(server.projectId);
			return project ? [{ server, project: { name: project.name, type: project.type } }] : [];
		});
	}

	/** With `forServerId`, a slug that this server reserved when it moved away counts as free. */
	async slugStatus(
		slug: string,
		forServerId?: string,
		ctx: OperationContext = {},
	): Promise<McpServerSlugStatus> {
		const manager = this.table.managerFor(ctx);
		const server = await manager.findOne(McpServer, {
			select: ['id', 'deletedAt'],
			where: { slug },
		});
		if (server) return server.deletedAt ? 'reserved' : 'taken';
		const reservation = await manager.findOne(McpServerReservedSlug, {
			select: ['slug', 'serverId'],
			where: { slug },
		});
		if (!reservation) return 'free';
		return reservation.serverId === forServerId ? 'free' : 'reserved';
	}

	async update(
		projectId: string,
		serverId: string,
		changes: McpServerChanges,
		ctx: OperationContext = {},
	): Promise<McpServer | null> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const where = { id: serverId, projectId, deletedAt: IsNull() };
			const result = await manager.update(McpServer, where, {
				...changes,
				updatedAt: new Date(),
			});
			if (!result.affected) return null;
			return await manager.findOneBy(McpServer, where);
		});
	}

	/**
	 * Moves a server from `oldSlug` to `newSlug` and keeps `oldSlug` reserved for this server.
	 * Rejects a slug that another server uses or reserved. A slug that this server reserved
	 * earlier goes back to it, so a builder can undo a URL change.
	 */
	async changeSlug(
		projectId: string,
		serverId: string,
		oldSlug: string,
		newSlug: string,
		changes: McpServerChanges,
		ctx: OperationContext = {},
	): Promise<McpServer | null> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const where = { id: serverId, projectId, slug: oldSlug, deletedAt: IsNull() };
			let affected = 0;
			try {
				const result = await manager.update(McpServer, where, {
					...changes,
					slug: newSlug,
					updatedAt: new Date(),
				});
				affected = result.affected ?? 0;
			} catch (error) {
				if (isUniqueConstraintError(error)) {
					throw new McpServerUrlTakenError();
				}
				throw error;
			}
			if (!affected) {
				// If the server still exists, another request changed its slug concurrently.
				if (await manager.existsBy(McpServer, { id: serverId, projectId, deletedAt: IsNull() })) {
					throw new ConflictError(
						'The URL of this MCP server changed at the same time. Reload and try again.',
					);
				}
				return null;
			}
			const reservation = await manager.findOne(McpServerReservedSlug, {
				select: ['slug', 'serverId'],
				where: { slug: newSlug },
			});
			if (reservation) {
				if (reservation.serverId !== serverId) throw new McpServerUrlReservedError();
				await manager.delete(McpServerReservedSlug, { slug: newSlug, serverId });
			}
			await manager.insert(McpServerReservedSlug, { slug: oldSlug, serverId });
			return await manager.findOneBy(McpServer, { id: serverId, projectId, deletedAt: IsNull() });
		});
	}

	/** Sets the delete date. The row stays, so that its slug stays reserved. */
	async softDelete(
		projectId: string,
		serverId: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(
				McpServer,
				{ id: serverId, projectId, deletedAt: IsNull() },
				{ deletedAt: new Date(), updatedAt: new Date() },
			);
		return result.affected === 1;
	}

	/** Whether the instance has at least one server that is not deleted. */
	async hasAnyActiveServer(ctx: OperationContext = {}): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(McpServer, { deletedAt: IsNull() });
	}

	/** Active (non-deleted) servers with only their IDs and project IDs, for the daily snapshot. */
	async listActiveForSnapshot(
		ctx: OperationContext = {},
	): Promise<Array<{ id: string; projectId: string }>> {
		const rows = await this.table.managerFor(ctx).find(McpServer, {
			select: { id: true, projectId: true },
			where: { deletedAt: IsNull() },
		});
		return rows.map(({ id, projectId }) => ({ id, projectId }));
	}

	/** Number of non-deleted servers that have no tools or skills attached. */
	async countServersWithoutTools(ctx: OperationContext = {}): Promise<number> {
		const row = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServer, 'server')
			.leftJoin(McpServerTool, 'tool', 'tool.serverId = server.id')
			.select('COUNT(server.id)', 'count')
			.where('server.deletedAt IS NULL')
			.andWhere('tool.id IS NULL')
			.getRawOne<{ count: string | number }>();
		return Number(row?.count ?? 0);
	}

	async projectExists(projectId: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(Project, { id: projectId });
	}

	/** Inserts a server row with only the given columns, so database defaults apply. For test fixtures. */
	async insertFixture(row: McpServerFixtureRow): Promise<McpServer> {
		const id = row.id ?? uuidv7();
		await this.table.manager.insert(McpServer, { ...row, id });
		return await this.table.manager.findOneByOrFail(McpServer, { id });
	}

	/** Reads a server row by ID, including soft-deleted servers. For test fixtures. */
	async findById(serverId: string): Promise<McpServer | null> {
		return await this.table.manager.findOneBy(McpServer, { id: serverId });
	}

	/** Marks a server as deleted by ID or slug. For test fixtures. */
	async markDeleted(where: { id: string } | { slug: string }): Promise<void> {
		await this.table.manager.update(McpServer, where, { deletedAt: new Date() });
	}

	/** Deletes every server and reserved slug row. For test fixtures. */
	async deleteAll(): Promise<void> {
		await this.table.manager.delete(McpServerReservedSlug, {});
		await this.table.manager.delete(McpServer, {});
	}
}
