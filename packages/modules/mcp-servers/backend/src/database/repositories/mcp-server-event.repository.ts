import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, MoreThan } from '@n8n/typeorm';

import { McpServerEvent } from '../entities/mcp-server-event.entity';

class McpServerEventTable extends BaseRepository<McpServerEvent> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServerEvent, dataSource.manager, transactionRunner);
	}
}

export type NewMcpServerEvent = Pick<
	McpServerEvent,
	| 'serverId'
	| 'eventTypeId'
	| 'name'
	| 'eventId'
	| 'data'
	| 'recipientUserIds'
	| 'source'
	| 'workflowId'
	| 'executionId'
>;

export interface McpServerEventStats {
	eventTypeId: string;
	count: number;
	lastOccurredAt: Date | null;
}

/** The event log of the servers. A row ID is the position that a client resumes from. */
@Service()
export class McpServerEventRepository {
	private readonly table: McpServerEventTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerEventTable(dataSource, transactionRunner);
	}

	async insert(row: NewMcpServerEvent, ctx: OperationContext = {}): Promise<McpServerEvent> {
		const manager = this.table.managerFor(ctx);
		const result = await manager.insert(McpServerEvent, { ...row, createdAt: new Date() });
		const id = Number(result.identifiers[0]?.id);
		return await manager.findOneByOrFail(McpServerEvent, { id });
	}

	/** The newest position of the log of a server. `0` for an empty log. */
	async head(serverId: string, ctx: OperationContext = {}): Promise<number> {
		const row = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerEvent, 'event')
			.select('MAX(event.id)', 'head')
			.where('event.serverId = :serverId', { serverId })
			.getRawOne<{ head: number | string | null }>();
		return Number(row?.head ?? 0);
	}

	/** The occurrences of one event name after a position, oldest first. */
	async listAfter(
		serverId: string,
		name: string,
		afterId: number,
		limit: number,
		ctx: OperationContext = {},
	): Promise<McpServerEvent[]> {
		return await this.table.managerFor(ctx).find(McpServerEvent, {
			where: { serverId, name, id: MoreThan(afterId) },
			order: { id: 'ASC' },
			take: limit,
		});
	}

	async addDelivery(id: number, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).increment(McpServerEvent, { id }, 'deliveryCount', 1);
	}

	async findById(id: number, ctx: OperationContext = {}): Promise<McpServerEvent | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServerEvent, { id });
	}

	/** One page of the log of a server, newest first, and the number of matching rows. */
	async listByServer(
		serverId: string,
		query: { name?: string; limit: number; offset: number },
		ctx: OperationContext = {},
	): Promise<{ items: McpServerEvent[]; total: number }> {
		const where = { serverId, ...(query.name && { name: query.name }) };
		const [items, total] = await this.table.managerFor(ctx).findAndCount(McpServerEvent, {
			where,
			order: { id: 'DESC' },
			take: query.limit,
			skip: query.offset,
		});
		return { items, total };
	}

	/** The number of occurrences and the time of the last one, for each event type of a server. */
	async statsByServer(
		serverId: string,
		ctx: OperationContext = {},
	): Promise<Map<string, McpServerEventStats>> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerEvent, 'event')
			.select('event.eventTypeId', 'eventTypeId')
			.addSelect('COUNT(*)', 'count')
			.addSelect('MAX(event.id)', 'lastId')
			.where('event.serverId = :serverId', { serverId })
			.andWhere('event.eventTypeId IS NOT NULL')
			.groupBy('event.eventTypeId')
			.getRawMany<{ eventTypeId: string; count: number | string; lastId: number | string }>();
		const stats = new Map<string, McpServerEventStats>();
		for (const row of rows) {
			const last = await this.findById(Number(row.lastId), ctx);
			stats.set(row.eventTypeId, {
				eventTypeId: row.eventTypeId,
				count: Number(row.count),
				lastOccurredAt: last?.createdAt ?? null,
			});
		}
		return stats;
	}

	/** The newest occurrence of an event type. n8n derives the payload schema from it. */
	async findLatestOfType(
		eventTypeId: string,
		ctx: OperationContext = {},
	): Promise<McpServerEvent | null> {
		return await this.table
			.managerFor(ctx)
			.findOne(McpServerEvent, { where: { eventTypeId }, order: { id: 'DESC' } });
	}
}
