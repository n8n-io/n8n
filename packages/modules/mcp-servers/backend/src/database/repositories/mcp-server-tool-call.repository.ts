import {
	MCP_SERVER_TOOL_CALLS_MAX_ROWS,
	type McpServerToolCallSortBy,
	type McpServerToolCallSortDirection,
	type McpServerToolCallStatus,
} from '@n8n/api-types';
import {
	BaseRepository,
	isForeignKeyConstraintError,
	TransactionRunner,
	User,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, type SelectQueryBuilder } from '@n8n/typeorm';

import { McpServerToolCall } from '../entities/mcp-server-tool-call.entity';
import { McpServerTool } from '../entities/mcp-server-tool.entity';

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

/** Status order for the sort: errors, then unfinished runs, then successes. */
const STATUS_RANK = "CASE call.status WHEN 'error' THEN 0 WHEN 'unfinished' THEN 1 ELSE 2 END";

const SORT_COLUMNS: Record<Exclude<McpServerToolCallSortBy, 'status'>, string> = {
	startedAt: 'call.startedAt',
	durationMs: 'call.durationMs',
	toolName: 'call.toolName',
};

/** Max recent calls inspected when deriving filter options so cost stays bounded as history grows. */
const FILTER_OPTIONS_WINDOW = 1000;

@Service()
export class McpServerToolCallRepository {
	private readonly table: McpServerToolCallTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerToolCallTable(dataSource, transactionRunner);
	}

	async insert(row: NewMcpServerToolCall, ctx: OperationContext = {}): Promise<void> {
		const manager = this.table.managerFor(ctx);
		try {
			await manager.insert(McpServerToolCall, row);
		} catch (error) {
			if (
				ctx.trx ||
				!isForeignKeyConstraintError(error) ||
				(row.toolId === null && row.userId === null && row.oauthClientId === null)
			) {
				throw error;
			}
			// A tool, user, or OAuth client can be deleted while a call is in flight; keep the log row
			// while preserving every foreign-key reference that still exists.
			const [toolExists, userExists] = await Promise.all([
				row.toolId !== null ? manager.existsBy(McpServerTool, { id: row.toolId }) : true,
				row.userId !== null ? manager.existsBy(User, { id: row.userId }) : true,
			]);
			const next: NewMcpServerToolCall = {
				...row,
				toolId: toolExists ? row.toolId : null,
				userId: userExists ? row.userId : null,
			};
			if (next.toolId !== row.toolId || next.userId !== row.userId) {
				try {
					await manager.insert(McpServerToolCall, next);
					return;
				} catch (retryError) {
					if (!isForeignKeyConstraintError(retryError) || next.oauthClientId === null) {
						throw retryError;
					}
				}
			}
			if (next.oauthClientId === null) {
				throw error;
			}
			await manager.insert(McpServerToolCall, {
				...next,
				oauthClientId: null,
			});
		}
	}

	/**
	 * One page of the server's calls, and the number of matching calls. The count stops at
	 * `MCP_SERVER_TOOL_CALLS_MAX_ROWS`, so a long history does not make each page load slow.
	 */
	async listByServer(
		serverId: string,
		query: McpServerToolCallQuery,
		ctx: OperationContext = {},
	): Promise<{ items: McpServerToolCall[]; total: number }> {
		const manager = this.table.managerFor(ctx);
		const direction = query.sortDirection === 'asc' ? 'ASC' : 'DESC';
		// A page stops at the same cap as the count, so paging never goes past `total`.
		const pageSize = Math.min(query.limit, MCP_SERVER_TOOL_CALLS_MAX_ROWS - query.offset);
		const items =
			pageSize > 0
				? await this.pageQuery(manager, serverId, query, direction)
						.offset(query.offset)
						.limit(pageSize)
						.getMany()
				: [];

		const counted = await manager
			.createQueryBuilder()
			.select('COUNT(*)', 'count')
			.from(
				(sub) =>
					this.whereMatches(
						sub.select('call.id').from(McpServerToolCall, 'call'),
						serverId,
						query,
					).limit(MCP_SERVER_TOOL_CALLS_MAX_ROWS),
				'capped',
			)
			.getRawOne<{ count: number | string }>();

		return { items, total: Number(counted?.count ?? 0) };
	}

	private pageQuery(
		manager: ReturnType<McpServerToolCallTable['managerFor']>,
		serverId: string,
		query: McpServerToolCallQuery,
		direction: 'ASC' | 'DESC',
	) {
		const qb = this.whereMatches(
			manager.createQueryBuilder(McpServerToolCall, 'call'),
			serverId,
			query,
		);
		if (query.sortBy === 'status') {
			qb.addSelect(STATUS_RANK, 'status_rank').orderBy('status_rank', direction);
		} else {
			qb.orderBy(SORT_COLUMNS[query.sortBy], direction);
		}
		return qb.addOrderBy('call.id', direction);
	}

	private whereMatches<T extends SelectQueryBuilder<McpServerToolCall>>(
		qb: T,
		serverId: string,
		query: McpServerToolCallQuery,
	): T {
		qb.where('call.serverId = :serverId', { serverId });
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
		return qb;
	}

	/** Distinct tool names and non-null caller user IDs from the server's most recent calls. */
	async listFilterOptions(
		serverId: string,
		ctx: OperationContext = {},
	): Promise<McpServerToolCallFilterOptions> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerToolCall, 'call')
			.select('call.toolName', 'toolName')
			.addSelect('call.userId', 'userId')
			.where('call.serverId = :serverId', { serverId })
			.orderBy('call.startedAt', 'DESC')
			.addOrderBy('call.id', 'DESC')
			.limit(FILTER_OPTIONS_WINDOW)
			.getRawMany<{ toolName: string; userId: string | null }>();

		const toolNames = new Set<string>();
		const userIds = new Set<string>();
		for (const row of rows) {
			toolNames.add(row.toolName);
			if (row.userId !== null) userIds.add(row.userId);
		}

		return {
			toolNames: [...toolNames],
			userIds: [...userIds],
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
