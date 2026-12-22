import type { McpServerApp } from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, IsNull } from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import { v7 as uuidv7 } from 'uuid';

import { McpServerPublishEvent } from '../entities/mcp-server-publish-event.entity';
import { McpServerVersion } from '../entities/mcp-server-version.entity';

const PAGE_SIZE = 50;

class McpServerVersionTable extends BaseRepository<McpServerVersion> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServerVersion, dataSource.manager, transactionRunner);
	}
}

export type NewMcpServerVersion = Pick<
	McpServerVersion,
	'serverId' | 'name' | 'slug' | 'description' | 'createdById'
> &
	Partial<Pick<McpServerVersion, 'apps'>>;

/** The label of a version: the version name and the description of the publish dialog. */
export type McpServerVersionLabel = { labelName: string; labelDescription: string | null };

/** The versions of servers and their publish events. */
@Service()
export class McpServerVersionRepository {
	private readonly table: McpServerVersionTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerVersionTable(dataSource, transactionRunner);
	}

	/** Inserts a saved version, with no number and no label. */
	async insert(row: NewMcpServerVersion, ctx: OperationContext = {}): Promise<McpServerVersion> {
		const manager = this.table.managerFor(ctx);
		const id = uuidv7();
		// App samples contain free-form JSON that QueryDeepPartialEntity cannot express.
		await manager.insert(McpServerVersion, {
			...row,
			id,
			// eslint-disable-next-line id-denylist -- the version number of the spec
			number: null,
			labelName: null,
			labelDescription: null,
		} as QueryDeepPartialEntity<McpServerVersion>);
		return await manager.findOneByOrFail(McpServerVersion, { id });
	}

	/** Changes the apps of a new draft, in the transaction that inserted it. */
	async setApps(versionId: string, apps: McpServerApp[], ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).update(McpServerVersion, { id: versionId }, {
			apps,
		} as QueryDeepPartialEntity<McpServerVersion>);
	}

	async findInServer(
		serverId: string,
		versionId: string,
		ctx: OperationContext = {},
	): Promise<McpServerVersion | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(McpServerVersion, { id: versionId, serverId });
	}

	/** The last live version, also while the server is offline. */
	async lastPublished(
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServerVersion | null> {
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerVersion, 'version')
			.where('version.serverId = :serverId AND version.number IS NOT NULL', { serverId })
			.orderBy('version.number', 'DESC')
			.getOne();
	}

	/**
	 * Gives the version the next number of its server. A version that has a number keeps it, so a
	 * second publish of the same version does not renumber it. The caller holds the lock on the
	 * server row, and the unique index on the server and the number refuses a parallel publish.
	 */
	async assignNextNumber(
		serverId: string,
		versionId: string,
		ctx: OperationContext = {},
	): Promise<number> {
		const manager = this.table.managerFor(ctx);
		const version = await manager.findOneByOrFail(McpServerVersion, { id: versionId, serverId });
		if (version.number !== null) return version.number;
		const row = await manager
			.createQueryBuilder(McpServerVersion, 'version')
			.select('MAX(version.number)', 'max')
			.where('version.serverId = :serverId', { serverId })
			.getRawOne<{ max: string | number | null }>();
		const next = Number(row?.max ?? 0) + 1;
		// eslint-disable-next-line id-denylist -- the version number of the spec
		const unnumbered = { id: versionId, serverId, number: IsNull() };
		// eslint-disable-next-line id-denylist -- the version number of the spec
		await manager.update(McpServerVersion, unnumbered, { number: next });
		return next;
	}

	/** Sets the label of a version: the version name and the description of the publish dialog. */
	async setLabel(
		serverId: string,
		versionId: string,
		label: McpServerVersionLabel,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(McpServerVersion, { id: versionId, serverId }, label);
		return result.affected === 1;
	}

	async insertPublishEvent(
		row: Pick<McpServerPublishEvent, 'serverId' | 'versionId' | 'event' | 'userId'> &
			Partial<Pick<McpServerPublishEvent, 'dependencies'>>,
		ctx: OperationContext = {},
	): Promise<void> {
		// `dependencies` is a free-form JSON column, which QueryDeepPartialEntity cannot express.
		await this.table.managerFor(ctx).insert(McpServerPublishEvent, {
			dependencies: null,
			...row,
		} as QueryDeepPartialEntity<McpServerPublishEvent>);
	}

	async versionPage(serverId: string, draftVersionId: string, offset: number) {
		const [items, total] = await this.table.manager
			.createQueryBuilder(McpServerVersion, 'version')
			.select([
				'version.id',
				'version.number',
				'version.labelName',
				'version.labelDescription',
				'version.createdById',
				'version.createdAt',
			])
			.where('version.serverId = :serverId', { serverId })
			.orderBy('CASE WHEN version.id = :draftVersionId THEN 0 ELSE 1 END')
			.setParameter('draftVersionId', draftVersionId)
			.addOrderBy('version.createdAt', 'DESC')
			.addOrderBy('version.id', 'DESC')
			.skip(offset)
			.take(PAGE_SIZE)
			.getManyAndCount();
		return { items, total };
	}

	async publishEventPage(serverId: string, offset: number) {
		const [items, total] = await this.table.manager.findAndCount(McpServerPublishEvent, {
			select: ['id', 'versionId', 'event', 'userId', 'createdAt'],
			where: { serverId },
			order: { createdAt: 'DESC', id: 'DESC' },
			skip: offset,
			take: PAGE_SIZE,
		});
		const versions = await this.table.manager.find(McpServerVersion, {
			select: ['id', 'number', 'labelName'],
			where: { serverId, id: In(items.map((item) => item.versionId)) },
		});
		return { items, total, versions: new Map(versions.map((version) => [version.id, version])) };
	}

	/** The publish events of a server, oldest first. For test fixtures. */
	async listPublishEvents(serverId: string): Promise<McpServerPublishEvent[]> {
		return await this.table.manager.find(McpServerPublishEvent, {
			where: { serverId },
			order: { id: 'ASC' },
		});
	}

	/** The versions of a server, oldest first. For test fixtures. */
	async listByServer(serverId: string): Promise<McpServerVersion[]> {
		return await this.table.manager.find(McpServerVersion, {
			where: { serverId },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}
}
