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
	/** The calls of the tools of one row, for example all the tools of a connector. */
	toolId?: string;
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
const STATUS_ORDER: McpServerToolCallStatus[] = ['error', 'unfinished', 'success'];

type TableManager = ReturnType<McpServerToolCallTable['managerFor']>;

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
		let items: McpServerToolCall[] = [];
		if (pageSize > 0) {
			items =
				query.sortBy === 'status'
					? await this.pageByStatus(manager, serverId, query, direction, pageSize)
					: await this.whereMatches(
							manager.createQueryBuilder(McpServerToolCall, 'call'),
							serverId,
							query,
						)
							.orderBy(SORT_COLUMNS[query.sortBy], direction)
							.addOrderBy('call.id', direction)
							.offset(query.offset)
							.limit(pageSize)
							.getMany();
		}

		return { items, total: await this.cappedCount(manager, serverId, query) };
	}

	/**
	 * The status order is not alphabetical. Each status group is read in turn through the
	 * `(serverId, status, id)` index, so a page never sorts every row of the server.
	 */
	private async pageByStatus(
		manager: TableManager,
		serverId: string,
		query: McpServerToolCallQuery,
		direction: 'ASC' | 'DESC',
		pageSize: number,
	): Promise<McpServerToolCall[]> {
		const order = direction === 'ASC' ? STATUS_ORDER : [...STATUS_ORDER].reverse();
		const statuses = query.status ? order.filter((status) => status === query.status) : order;
		const items: McpServerToolCall[] = [];
		let skip = query.offset;
		for (const status of statuses) {
			const remaining = pageSize - items.length;
			if (remaining <= 0) break;
			const groupQuery = { ...query, status };
			const groupSize = await this.cappedCount(manager, serverId, groupQuery);
			if (skip >= groupSize) {
				skip -= groupSize;
				continue;
			}
			items.push(
				...(await this.whereMatches(
					manager.createQueryBuilder(McpServerToolCall, 'call'),
					serverId,
					groupQuery,
				)
					.orderBy('call.id', direction)
					.offset(skip)
					.limit(remaining)
					.getMany()),
			);
			skip = 0;
		}
		return items;
	}

	/** The number of matching calls, counted up to `MCP_SERVER_TOOL_CALLS_MAX_ROWS`. */
	private async cappedCount(
		manager: TableManager,
		serverId: string,
		query: McpServerToolCallQuery,
	): Promise<number> {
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
		return Number(counted?.count ?? 0);
	}

	private whereMatches<T extends SelectQueryBuilder<McpServerToolCall>>(
		qb: T,
		serverId: string,
		query: McpServerToolCallQuery,
	): T {
		qb.where('call.serverId = :serverId', { serverId });
		if (query.toolId) {
			qb.andWhere('call.toolId = :toolId', { toolId: query.toolId });
		}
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

	/** The last call of each tool, by tool id. A tool without a call is not in the result. */
	async lastCallsOfTools(
		serverId: string,
		toolIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, Pick<McpServerToolCall, 'status' | 'errorMessage' | 'startedAt'>>> {
		if (toolIds.length === 0) return new Map();
		const manager = this.table.managerFor(ctx);
		const latest = manager
			.createQueryBuilder(McpServerToolCall, 'latest')
			.select('MAX(latest.id)')
			.where('latest.serverId = :serverId', { serverId })
			.andWhere('latest.toolId IN (:...toolIds)', { toolIds })
			.groupBy('latest.toolId');
		const calls = await manager
			.createQueryBuilder(McpServerToolCall, 'call')
			.select(['call.toolId', 'call.status', 'call.errorMessage', 'call.startedAt'])
			.where(`call.id IN (${latest.getQuery()})`)
			.setParameters(latest.getParameters())
			.getMany();
		return new Map(
			calls.flatMap(({ toolId, status, errorMessage, startedAt }) =>
				toolId ? [[toolId, { status, errorMessage, startedAt }]] : [],
			),
		);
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
