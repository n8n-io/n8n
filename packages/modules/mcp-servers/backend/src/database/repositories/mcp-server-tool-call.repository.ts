import type {
	McpServerToolCallSortBy,
	McpServerToolCallSortDirection,
	McpServerToolCallStatus,
} from '@n8n/api-types';
import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { McpServerToolCall } from '../entities/mcp-server-tool-call.entity';

class McpServerToolCallTable extends BaseRepository<McpServerToolCall> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServerToolCall, dataSource.manager, transactionRunner);
	}
}

export type NewMcpServerToolCall = Pick<
	McpServerToolCall,
	| 'serverId'
	| 'toolId'
	| 'toolName'
	| 'toolKind'
	| 'targetId'
	| 'userId'
	| 'oauthClientId'
	| 'clientName'
	| 'status'
	| 'durationMs'
	| 'executionId'
	| 'errorMessage'
	| 'startedAt'
>;

export type McpServerToolCallFixtureRow = Pick<
	McpServerToolCall,
	'serverId' | 'toolName' | 'clientName' | 'status' | 'durationMs'
> &
	Partial<
		Pick<
			McpServerToolCall,
			| 'toolId'
			| 'toolKind'
			| 'targetId'
			| 'userId'
			| 'oauthClientId'
			| 'executionId'
			| 'errorMessage'
			| 'startedAt'
		>
	>;

export interface McpServerToolCallQuery {
	toolName?: string;
	userId?: string;
	status?: McpServerToolCallStatus;
	startedAfter?: Date;
	startedBefore?: Date;
	sortBy: McpServerToolCallSortBy;
	sortDirection: McpServerToolCallSortDirection;
	limit: number;
	offset: number;
}

export interface McpServerToolCallFilterOptions {
	toolNames: string[];
	userIds: string[];
}

const SORT_COLUMNS: Record<McpServerToolCallSortBy, string> = {
	startedAt: 'call.startedAt',
	durationMs: 'call.durationMs',
	toolName: 'call.toolName',
	status: 'call.status',
};

@Service()
export class McpServerToolCallRepository {
	private readonly table: McpServerToolCallTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerToolCallTable(dataSource, transactionRunner);
	}

	async insert(row: NewMcpServerToolCall, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).insert(McpServerToolCall, row);
	}

	async listByServer(
		serverId: string,
		query: McpServerToolCallQuery,
		ctx: OperationContext = {},
	): Promise<{ items: McpServerToolCall[]; total: number }> {
		const qb = this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerToolCall, 'call')
			.where('call.serverId = :serverId', { serverId });

		if (query.toolName) {
			qb.andWhere('call.toolName = :toolName', { toolName: query.toolName });
		}
		if (query.userId) {
			qb.andWhere('call.userId = :userId', { userId: query.userId });
		}
		if (query.status) {
			qb.andWhere('call.status = :status', { status: query.status });
		}
		if (query.startedAfter) {
			qb.andWhere('call.startedAt >= :startedAfter', { startedAfter: query.startedAfter });
		}
		if (query.startedBefore) {
			qb.andWhere('call.startedAt <= :startedBefore', { startedBefore: query.startedBefore });
		}

		const direction = query.sortDirection === 'asc' ? 'ASC' : 'DESC';
		const [items, total] = await qb
			.orderBy(SORT_COLUMNS[query.sortBy], direction)
			.addOrderBy('call.id', direction)
			.skip(query.offset)
			.take(query.limit)
			.getManyAndCount();

		return { items, total };
	}

	/** Distinct tool names and non-null caller user IDs present in this server's call log. */
	async listFilterOptions(
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServerToolCallFilterOptions> {
		const manager = this.table.managerFor(ctx);
		const [toolRows, userRows] = await Promise.all([
			manager
				.createQueryBuilder(McpServerToolCall, 'call')
				.select('DISTINCT call.toolName', 'toolName')
				.where('call.serverId = :serverId', { serverId })
				.getRawMany<{ toolName: string }>(),
			manager
				.createQueryBuilder(McpServerToolCall, 'call')
				.select('DISTINCT call.userId', 'userId')
				.where('call.serverId = :serverId', { serverId })
				.andWhere('call.userId IS NOT NULL')
				.getRawMany<{ userId: string }>(),
		]);

		return {
			toolNames: toolRows.map((row) => row.toolName),
			userIds: userRows.map((row) => row.userId),
		};
	}

	/** Inserts a tool call row with defaults for optional fields. For test fixtures. */
	async insertFixture(row: McpServerToolCallFixtureRow): Promise<McpServerToolCall> {
		const result = await this.table.manager.insert(McpServerToolCall, {
			toolId: null,
			toolKind: 'workflow',
			targetId: null,
			userId: null,
			oauthClientId: null,
			executionId: null,
			errorMessage: null,
			...row,
		});
		const id = Number(result.identifiers[0]?.id);
		return await this.table.manager.findOneByOrFail(McpServerToolCall, { id });
	}

	/** Lists every tool call row of one server, or across all servers. For test fixtures. */
	async findAll(serverId?: string): Promise<McpServerToolCall[]> {
		return await this.table.manager.find(McpServerToolCall, {
			...(serverId ? { where: { serverId } } : {}),
			order: { startedAt: 'DESC', id: 'DESC' },
		});
	}

	/** Deletes every tool call row. For test fixtures. */
	async deleteAll(): Promise<void> {
		await this.table.manager.delete(McpServerToolCall, {});
	}
}
