import type { ProjectType } from '@n8n/api-types';
import {
	BaseRepository,
	isUniqueConstraintError,
	Project,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { DataSource, In, IsNull, type EntityManager } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { McpServerDraftChangedError } from '../../errors/mcp-server-draft-changed.error';
import { McpServerUrlReservedError } from '../../errors/mcp-server-url-reserved.error';
import { McpServerUrlTakenError } from '../../errors/mcp-server-url-taken.error';
import { McpServerPublishEvent } from '../entities/mcp-server-publish-event.entity';
import { McpServerReservedSlug } from '../entities/mcp-server-reserved-slug.entity';
import { McpServerTool } from '../entities/mcp-server-tool.entity';
import { McpServerVersion } from '../entities/mcp-server-version.entity';
import { McpServer, type McpServerPreviewAccess } from '../entities/mcp-server.entity';

class McpServerTable extends BaseRepository<McpServer> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServer, dataSource.manager, transactionRunner);
	}
}

/**
 * A server with the fields of one of its versions: the draft for the builder, the published
 * version for the server URL. `versionId` names that version.
 */
export type McpServerRecord = {
	id: string;
	projectId: string;
	createdById: string | null;
	createdAt: Date;
	updatedAt: Date;
	deletedAt: Date | null;
	draftVersionId: string;
	publishedVersionId: string | null;
	previewAccess: McpServerPreviewAccess;
	versionId: string;
	versionNumber: number | null;
	/** The number of the published version. `null` when the server is not published. */
	publishedVersionNumber: number | null;
	/** The slug of the published version, which the server URL serves. `null` when not published. */
	publishedSlug: string | null;
	name: string;
	slug: string;
	description: string;
};

/** Which version a record shows. */
export type McpServerPointer = 'draft' | 'published';

export type NewMcpServer = Pick<
	McpServer,
	'projectId' | 'name' | 'slug' | 'description' | 'createdById'
>;

export type McpServerFixtureRow = Partial<
	Pick<
		McpServer,
		'id' | 'description' | 'createdById' | 'deletedAt' | 'draftVersionId' | 'publishedVersionId'
	>
> &
	Pick<McpServer, 'projectId' | 'name' | 'slug'>;

export type McpServerProject = { name: string; type: ProjectType };

export type McpServerWithProject = { server: McpServerRecord; project: McpServerProject };

/**
 * `taken`: the draft or the published version of a server that is not deleted uses the slug.
 * `reserved`: a deleted server used the slug, or a server moved away from it. A reserved slug never
 * goes back to the pool. Only the server that reserved it can take it back.
 */
export type McpServerSlugStatus = 'free' | 'taken' | 'reserved';

function toRecord(
	server: McpServer,
	version: McpServerVersion,
	published: McpServerVersion | undefined,
): McpServerRecord {
	if (server.draftVersionId === null) {
		// The insert sets the draft in the same transaction, so a committed row always has one.
		throw new UnexpectedError('MCP server has no draft version', {
			extra: { serverId: server.id },
		});
	}
	return {
		id: server.id,
		projectId: server.projectId,
		createdById: server.createdById,
		createdAt: server.createdAt,
		updatedAt: server.updatedAt,
		deletedAt: server.deletedAt,
		draftVersionId: server.draftVersionId,
		publishedVersionId: server.publishedVersionId,
		previewAccess: server.previewAccess,
		versionId: version.id,
		versionNumber: version.number,
		publishedVersionNumber: published?.number ?? null,
		publishedSlug: published?.slug ?? null,
		name: version.name,
		slug: version.slug,
		description: version.description,
	};
}

function pointerOf(server: McpServer, pointer: McpServerPointer): string | null {
	return pointer === 'draft' ? server.draftVersionId : server.publishedVersionId;
}

/**
 * The server rows of custom MCP servers and the slugs that they reserve. The servers that
 * `deletedAt` marks as deleted are hidden from every method, except the slug check.
 */
@Service()
export class McpServerRepository {
	private readonly table: McpServerTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerTable(dataSource, transactionRunner);
	}

	/**
	 * Inserts the server row without a draft. The caller writes the first version and sets the
	 * draft in the same transaction. `name`, `slug`, and `description` fill the deprecated copy.
	 */
	async insert(row: NewMcpServer, ctx: OperationContext = {}): Promise<McpServer> {
		const manager = this.table.managerFor(ctx);
		// The deprecated slug copy is unique, so check the slug first to tell `taken` from `reserved`.
		const status = await this.slugStatusIn(manager, row.slug, undefined);
		if (status !== 'free') throw this.slugError(status);
		const server = manager.create(McpServer, {
			...row,
			id: uuidv7(),
			deletedAt: null,
			draftVersionId: null,
			publishedVersionId: null,
		});
		try {
			await manager.insert(McpServer, server);
		} catch (error) {
			// The copy of an old slug of another server. `reserveSlug` normally refuses it first.
			if (isUniqueConstraintError(error)) throw new McpServerUrlReservedError();
			throw error;
		}
		return await manager.findOneByOrFail(McpServer, { id: server.id });
	}

	/**
	 * Reserves `slug` for the server. A slug that the server reserved before stays its own.
	 * Rejects a slug that another server uses or reserved.
	 */
	async reserveSlug(serverId: string, slug: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.runInTransaction(ctx, async (manager) => {
			const status = await this.slugStatusIn(manager, slug, serverId);
			if (status !== 'free') throw this.slugError(status);
			if (await manager.existsBy(McpServerReservedSlug, { slug, serverId })) return;
			try {
				await manager.insert(McpServerReservedSlug, { slug, serverId });
			} catch (error) {
				// A parallel request reserved the slug for another server first.
				if (!isUniqueConstraintError(error)) throw error;
				const raced = await this.slugStatusIn(manager, slug, serverId);
				throw this.slugError(raced === 'free' ? 'taken' : raced);
			}
		});
	}

	/** The server with the fields of its draft. */
	async findInProject(
		projectId: string,
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServerRecord | null> {
		const server = await this.table
			.managerFor(ctx)
			.findOneBy(McpServer, { id: serverId, projectId, deletedAt: IsNull() });
		if (!server) return null;
		const [record] = await this.toRecords([server], 'draft', ctx);
		return record ?? null;
	}

	/** Reads a server row and locks it for update on Postgres. A row that another write locked answers 409. */
	async lockInProject(
		projectId: string,
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServer | null> {
		const manager = this.table.managerFor(ctx);
		const query = manager
			.createQueryBuilder(McpServer, 'server')
			.where(
				'server.id = :serverId AND server.projectId = :projectId AND server.deletedAt IS NULL',
				{ serverId, projectId },
			);
		if (manager.connection.options.type !== 'postgres') return await query.getOne();
		// A second write of the same server fails at once and does not wait. A wait holds a pool
		// connection, and the first write can need another connection to finish.
		query.setLock('pessimistic_write').setOnLocked('nowait');
		try {
			return await query.getOne();
		} catch (error) {
			if (isLockNotAvailable(error)) throw new McpServerDraftChangedError();
			throw error;
		}
	}

	/**
	 * The server that the URL with this slug serves, with the fields of its published version. A
	 * deleted server and a server that is not published serve nothing.
	 */
	async findByPublishedSlug(
		slug: string,
		ctx: OperationContext = {},
	): Promise<McpServerRecord | null> {
		const manager = this.table.managerFor(ctx);
		const server = await manager
			.createQueryBuilder(McpServer, 'server')
			.innerJoin(McpServerVersion, 'version', 'version.id = server.publishedVersionId')
			.where('version.slug = :slug AND server.deletedAt IS NULL', { slug })
			.getOne();
		if (!server) return null;
		const [record] = await this.toRecords([server], 'published', ctx);
		return record ?? null;
	}

	/** The server with the fields of its published version. `null` when it is not published. */
	async findPublishedInProject(
		projectId: string,
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServerRecord | null> {
		const server = await this.table
			.managerFor(ctx)
			.findOneBy(McpServer, { id: serverId, projectId, deletedAt: IsNull() });
		if (!server) return null;
		const [record] = await this.toRecords([server], 'published', ctx);
		return record ?? null;
	}

	/** Newest change first, with the fields of each draft. `null` lists the servers of all projects. */
	async listInProjects(
		projectIds: string[] | null,
		ctx: OperationContext = {},
	): Promise<McpServerRecord[]> {
		if (projectIds?.length === 0) return [];
		const servers = await this.table.managerFor(ctx).find(McpServer, {
			where: {
				deletedAt: IsNull(),
				...(projectIds !== null && { projectId: In(projectIds) }),
			},
			order: { updatedAt: 'DESC', id: 'ASC' },
		});
		return await this.toRecords(servers, 'draft', ctx);
	}

	async withProjects(
		servers: McpServerRecord[],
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

	/** With `forServerId`, a slug that this server reserved counts as free. */
	async slugStatus(
		slug: string,
		forServerId?: string,
		ctx: OperationContext = {},
	): Promise<McpServerSlugStatus> {
		return await this.slugStatusIn(this.table.managerFor(ctx), slug, forServerId);
	}

	/**
	 * Moves the draft pointer from `from` to `to`, only if the draft is still `from`. `false` when
	 * another save moved the draft first. `from` is `null` for the first version of a new server.
	 */
	async moveDraft(
		serverId: string,
		from: string | null,
		to: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table.managerFor(ctx).update(
			McpServer,
			{
				id: serverId,
				deletedAt: IsNull(),
				draftVersionId: from === null ? IsNull() : from,
			},
			{ draftVersionId: to, updatedAt: new Date() },
		);
		return result.affected === 1;
	}

	/**
	 * Makes `version` the published version. Also writes its name, slug, and description to the
	 * deprecated copy on the server row.
	 */
	async setPublished(
		serverId: string,
		version: Pick<McpServerVersion, 'id' | 'name' | 'slug' | 'description'>,
		ctx: OperationContext = {},
	): Promise<void> {
		try {
			await this.table.managerFor(ctx).update(
				McpServer,
				{ id: serverId },
				{
					publishedVersionId: version.id,
					name: version.name,
					slug: version.slug,
					description: version.description,
					updatedAt: new Date(),
				},
			);
		} catch (error) {
			// The copy of an old slug of another server. `reserveSlug` normally refuses it first.
			if (isUniqueConstraintError(error)) throw new McpServerUrlReservedError();
			throw error;
		}
	}

	/** Sets the delete date. The row stays, so that its slugs stay reserved. */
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

	/** Active (non-deleted) servers with their IDs, project IDs, and drafts, for the daily snapshot. */
	async listActiveForSnapshot(
		ctx: OperationContext = {},
	): Promise<Array<{ id: string; projectId: string; versionId: string | null }>> {
		const rows = await this.table.managerFor(ctx).find(McpServer, {
			select: { id: true, projectId: true, draftVersionId: true },
			where: { deletedAt: IsNull() },
		});
		return rows.map(({ id, projectId, draftVersionId }) => ({
			id,
			projectId,
			versionId: draftVersionId,
		}));
	}

	/** Number of non-deleted servers whose draft has no tools or skills. */
	async countServersWithoutTools(ctx: OperationContext = {}): Promise<number> {
		const row = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServer, 'server')
			.leftJoin(McpServerTool, 'tool', 'tool.versionId = server.draftVersionId')
			.select('COUNT(server.id)', 'count')
			.where('server.deletedAt IS NULL')
			.andWhere('tool.id IS NULL')
			.getRawOne<{ count: string | number }>();
		return Number(row?.count ?? 0);
	}

	async projectExists(projectId: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(Project, { id: projectId });
	}

	/**
	 * Inserts a server row with only the given columns, so database defaults apply. Writes no
	 * version. For test fixtures.
	 */
	async insertFixture(row: McpServerFixtureRow): Promise<McpServer> {
		const id = row.id ?? uuidv7();
		await this.table.manager.insert(McpServer, { ...row, id });
		return await this.table.manager.findOneByOrFail(McpServer, { id });
	}

	/** Reads a server row by ID, including soft-deleted servers. For test fixtures. */
	async findById(serverId: string): Promise<McpServer | null> {
		return await this.table.manager.findOneBy(McpServer, { id: serverId });
	}

	/** Reads a server by ID with the fields of its draft, including soft-deleted servers. For test fixtures. */
	async findRecordById(serverId: string): Promise<McpServerRecord | null> {
		const server = await this.findById(serverId);
		if (!server) return null;
		const [record] = await this.toRecords([server], 'draft');
		return record ?? null;
	}

	/** The server that reserved a slug, also a deleted one. For test fixtures. */
	async findIdByReservedSlug(slug: string): Promise<string | null> {
		const reservation = await this.table.manager.findOneBy(McpServerReservedSlug, { slug });
		return reservation?.serverId ?? null;
	}

	/** Marks a server as deleted by ID. For test fixtures. */
	async markDeleted(serverId: string): Promise<void> {
		await this.table.manager.update(McpServer, { id: serverId }, { deletedAt: new Date() });
	}

	/** Deletes every server, version, publish event, and reserved slug row. For test fixtures. */
	async deleteAll(): Promise<void> {
		await this.table.manager.delete(McpServerReservedSlug, {});
		await this.table.manager.delete(McpServerPublishEvent, {});
		await this.table.manager.delete(McpServerVersion, {});
		await this.table.manager.delete(McpServer, {});
	}

	private async toRecords(
		servers: McpServer[],
		pointer: McpServerPointer,
		ctx: OperationContext = {},
	): Promise<McpServerRecord[]> {
		const versionIds = servers.flatMap((server) =>
			[pointerOf(server, pointer), server.publishedVersionId].filter((id) => id !== null),
		);
		if (versionIds.length === 0) return [];
		const versions = await this.table
			.managerFor(ctx)
			.findBy(McpServerVersion, { id: In([...new Set(versionIds)]) });
		const byId = new Map(versions.map((version) => [version.id, version]));
		return servers.flatMap((server) => {
			const version = byId.get(pointerOf(server, pointer) ?? '');
			const published = server.publishedVersionId ? byId.get(server.publishedVersionId) : undefined;
			return version ? [toRecord(server, version, published)] : [];
		});
	}

	private async slugStatusIn(
		manager: EntityManager,
		slug: string,
		forServerId: string | undefined,
	): Promise<McpServerSlugStatus> {
		const reservation = await manager.findOne(McpServerReservedSlug, {
			select: ['slug', 'serverId'],
			where: { slug },
		});
		if (!reservation) return 'free';
		if (reservation.serverId === forServerId) return 'free';
		const owner = await manager.findOne(McpServer, {
			select: ['id', 'deletedAt', 'draftVersionId', 'publishedVersionId'],
			where: { id: reservation.serverId },
		});
		if (!owner || owner.deletedAt) return 'reserved';
		const currentIds = [owner.draftVersionId, owner.publishedVersionId].filter(
			(id): id is string => id !== null,
		);
		if (currentIds.length === 0) return 'reserved';
		const inUse = await manager.existsBy(McpServerVersion, { id: In(currentIds), slug });
		return inUse ? 'taken' : 'reserved';
	}

	private slugError(status: Exclude<McpServerSlugStatus, 'free'>) {
		return status === 'taken' ? new McpServerUrlTakenError() : new McpServerUrlReservedError();
	}
}

/** Postgres code 55P03: a `NOWAIT` lock found the row locked. */
function isLockNotAvailable(error: unknown): boolean {
	const driverError = (error as { driverError?: { code?: unknown } } | null)?.driverError;
	return driverError?.code === '55P03';
}
