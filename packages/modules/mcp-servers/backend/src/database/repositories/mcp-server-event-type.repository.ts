import {
	BaseRepository,
	isUniqueConstraintError,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { DataSource, In } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { McpServerEventType } from '../entities/mcp-server-event-type.entity';
import { McpServer } from '../entities/mcp-server.entity';

class McpServerEventTypeTable extends BaseRepository<McpServerEventType> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServerEventType, dataSource.manager, transactionRunner);
	}
}

export type NewMcpServerEventType = Pick<
	McpServerEventType,
	| 'serverId'
	| 'name'
	| 'description'
	| 'source'
	| 'builtinKind'
	| 'filters'
	| 'payloadExample'
	| 'workflowId'
	| 'triggerNodeType'
	| 'triggerNodeName'
>;

export type McpServerEventTypeChanges = Partial<
	Pick<McpServerEventType, 'description' | 'filters' | 'payloadExample'>
>;

@Service()
export class McpServerEventTypeRepository {
	private readonly table: McpServerEventTypeTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerEventTypeTable(dataSource, transactionRunner);
	}

	async create(
		row: NewMcpServerEventType,
		ctx: OperationContext = {},
	): Promise<McpServerEventType> {
		const manager = this.table.managerFor(ctx);
		const id = uuidv7();
		try {
			await manager.insert(McpServerEventType, { ...row, id });
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				throw new ConflictError(`This server already has an event with the name "${row.name}".`);
			}
			throw error;
		}
		return await manager.findOneByOrFail(McpServerEventType, { id });
	}

	async listByServer(serverId: string, ctx: OperationContext = {}): Promise<McpServerEventType[]> {
		return await this.table
			.managerFor(ctx)
			.find(McpServerEventType, { where: { serverId }, order: { createdAt: 'ASC', id: 'ASC' } });
	}

	async countByServer(serverId: string, ctx: OperationContext = {}): Promise<number> {
		return await this.table.managerFor(ctx).countBy(McpServerEventType, { serverId });
	}

	async findById(
		serverId: string,
		eventTypeId: string,
		ctx: OperationContext = {},
	): Promise<McpServerEventType | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(McpServerEventType, { id: eventTypeId, serverId });
	}

	async findByName(
		serverId: string,
		name: string,
		ctx: OperationContext = {},
	): Promise<McpServerEventType | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServerEventType, { serverId, name });
	}

	/**
	 * The built-in event types of one kind on the servers of a project that are not deleted.
	 * n8n reads them when it sends a built-in event.
	 */
	async listBuiltinInProject(
		projectId: string,
		builtinKind: NonNullable<McpServerEventType['builtinKind']>,
		ctx: OperationContext = {},
	): Promise<McpServerEventType[]> {
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerEventType, 'eventType')
			.innerJoin(McpServer, 'server', 'server.id = eventType.serverId')
			.where('server.projectId = :projectId', { projectId })
			.andWhere('server.deletedAt IS NULL')
			.andWhere('eventType.builtinKind = :builtinKind', { builtinKind })
			.getMany();
	}

	async listBuiltinByServers(
		serverIds: string[],
		builtinKind: NonNullable<McpServerEventType['builtinKind']>,
		ctx: OperationContext = {},
	): Promise<McpServerEventType[]> {
		if (serverIds.length === 0) return [];
		return await this.table
			.managerFor(ctx)
			.findBy(McpServerEventType, { serverId: In(serverIds), builtinKind });
	}

	async update(
		serverId: string,
		eventTypeId: string,
		changes: McpServerEventTypeChanges,
		ctx: OperationContext = {},
	): Promise<McpServerEventType | null> {
		const manager = this.table.managerFor(ctx);
		const where = { id: eventTypeId, serverId };
		const result = await manager.update(McpServerEventType, where, {
			...changes,
			updatedAt: new Date(),
		});
		if (!result.affected) return null;
		return await manager.findOneBy(McpServerEventType, where);
	}

	async delete(
		serverId: string,
		eventTypeId: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.delete(McpServerEventType, { id: eventTypeId, serverId });
		return result.affected === 1;
	}
}
