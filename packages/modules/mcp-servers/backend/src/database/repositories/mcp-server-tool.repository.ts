import type {
	McpServerNodeTool,
	McpServerToolDraftSource,
	McpServerToolInputSettings,
	McpServerToolKind,
} from '@n8n/api-types';
import {
	BaseRepository,
	isUniqueConstraintError,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import { v7 as uuidv7 } from 'uuid';

import { McpServerToolNameTakenError } from '../../errors/mcp-server-tool-name-taken.error';
import type { ConnectorToolData } from '../../utils/mcp-server-connector';
import { McpServerTool } from '../entities/mcp-server-tool.entity';
import { McpServer } from '../entities/mcp-server.entity';

class McpServerToolTable extends BaseRepository<McpServerTool> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(McpServerTool, dataSource.manager, transactionRunner);
	}
}

export type NewWorkflowTool = {
	workflowId: string;
	toolName: string;
	description: string;
	draftSource?: McpServerToolDraftSource;
	toolData?: Record<string, unknown>;
};

/** A skill row. `key` fills the unique tool name column, and no tool name has its form. */
export type NewSkillItem = {
	skillId: string;
	key: string;
	description: string;
	toolData: Record<string, unknown>;
};

export type NewAgentTool = {
	agentId: string;
	toolName: string;
	description: string;
	draftSource?: McpServerToolDraftSource;
};

export type NewNodeTool = {
	toolName: string;
	description: string;
	node: McpServerNodeTool;
};

type NewToolRow = {
	targetId: string | null;
	toolName: string;
	description: string;
	draftSource?: McpServerToolDraftSource;
	toolData?: Record<string, unknown>;
};

export type McpServerToolFixtureRow = Partial<
	Pick<
		McpServerTool,
		'id' | 'kind' | 'targetId' | 'description' | 'draftSource' | 'toolData' | 'position'
	>
> &
	Pick<McpServerTool, 'serverId' | 'toolName'>;

export type McpServerToolChanges = Partial<
	Pick<McpServerTool, 'toolName' | 'description'> & {
		draftSource: McpServerToolDraftSource;
		/** The settings of the trigger inputs of a workflow tool, by input name. */
		toolData:
			| { inputs: Record<string, McpServerToolInputSettings> }
			| { node: McpServerNodeTool }
			| ConnectorToolData;
	}
>;

/** The unique index on the server and the tool name refused the write. */
function toNameConflict(error: unknown): unknown {
	return isUniqueConstraintError(error) ? new McpServerToolNameTakenError() : error;
}

@Service()
export class McpServerToolRepository {
	private readonly table: McpServerToolTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerToolTable(dataSource, transactionRunner);
	}

	async listByServer(serverId: string, ctx: OperationContext = {}): Promise<McpServerTool[]> {
		return await this.table.managerFor(ctx).find(McpServerTool, {
			where: { serverId },
			order: { position: 'ASC', createdAt: 'ASC' },
		});
	}

	/** The items of one kind of a server, in their order. */
	async listByServerAndKind(
		serverId: string,
		kind: McpServerToolKind,
		ctx: OperationContext = {},
	): Promise<McpServerTool[]> {
		return await this.table.managerFor(ctx).find(McpServerTool, {
			where: { serverId, kind },
			order: { position: 'ASC', createdAt: 'ASC' },
		});
	}

	/** All tools belonging to non-deleted servers, for the daily instance snapshot. */
	async listByActiveServers(ctx: OperationContext = {}): Promise<McpServerTool[]> {
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerTool, 'tool')
			.innerJoin(McpServer, 'server', 'server.id = tool.serverId')
			.where('server.deletedAt IS NULL')
			.getMany();
	}

	/** The number of tools of each server. A server without tools is not in the map. */
	async countByServers(
		serverIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, number>> {
		if (serverIds.length === 0) return new Map();
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerTool, 'tool')
			.select('tool.serverId', 'serverId')
			.addSelect('COUNT(*)', 'count')
			.where('tool.serverId IN (:...serverIds)', { serverIds })
			.groupBy('tool.serverId')
			.getRawMany<{ serverId: string; count: string | number }>();
		return new Map(rows.map((row) => [row.serverId, Number(row.count)]));
	}

	/** The connector rows of the servers, in their order on each server. */
	async listConnectorsOfServers(
		serverIds: string[],
		ctx: OperationContext = {},
	): Promise<Array<Pick<McpServerTool, 'serverId' | 'toolName' | 'toolData'>>> {
		if (serverIds.length === 0) return [];
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerTool, 'tool')
			.select(['tool.serverId', 'tool.toolName', 'tool.toolData'])
			.where('tool.serverId IN (:...serverIds)', { serverIds })
			.andWhere('tool.kind = :kind', { kind: 'connector' })
			.orderBy('tool.position', 'ASC')
			.getMany();
	}

	async findInServer(
		serverId: string,
		toolId: string,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServerTool, { id: toolId, serverId });
	}

	async findByName(
		serverId: string,
		toolName: string,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServerTool, { serverId, toolName });
	}

	/** Appends the tools after the last position, with the default text. All or nothing. */
	async addWorkflowTools(
		serverId: string,
		tools: NewWorkflowTool[],
		ctx: OperationContext = {},
	): Promise<McpServerTool[]> {
		return await this.appendTools(
			serverId,
			'workflow',
			tools.map(({ workflowId, ...tool }) => ({ targetId: workflowId, ...tool })),
			ctx,
		);
	}

	/** Appends the skills after the last position. All or nothing. */
	async addSkills(
		serverId: string,
		skills: NewSkillItem[],
		ctx: OperationContext = {},
	): Promise<McpServerTool[]> {
		return await this.appendTools(
			serverId,
			'skill',
			skills.map(({ skillId, key, description, toolData }) => ({
				targetId: skillId,
				toolName: key,
				description,
				toolData,
			})),
			ctx,
		);
	}

	async addAgentTool(
		serverId: string,
		{ agentId, ...tool }: NewAgentTool,
		ctx: OperationContext = {},
	): Promise<McpServerTool> {
		const [saved] = await this.appendTools(
			serverId,
			'agent',
			[{ targetId: agentId, ...tool }],
			ctx,
		);
		return saved;
	}

	async addNodeTool(
		serverId: string,
		{ node, ...tool }: NewNodeTool,
		ctx: OperationContext = {},
	): Promise<McpServerTool> {
		const [saved] = await this.appendTools(
			serverId,
			'node',
			[{ targetId: null, ...tool, toolData: { node } }],
			ctx,
		);
		return saved;
	}

	/** Appends a connector after the last position. Its name column holds the connector name. */
	async addConnector(
		serverId: string,
		toolData: ConnectorToolData,
		ctx: OperationContext = {},
	): Promise<McpServerTool> {
		const [saved] = await this.appendTools(
			serverId,
			'connector',
			[{ targetId: null, toolName: toolData.connector.name, description: '', toolData }],
			ctx,
		);
		return saved;
	}

	private async appendTools(
		serverId: string,
		kind: McpServerToolKind,
		tools: NewToolRow[],
		ctx: OperationContext,
	): Promise<McpServerTool[]> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const last = await manager.findOne(McpServerTool, {
				where: { serverId },
				order: { position: 'DESC' },
				select: { position: true },
			});
			const start = last ? last.position + 1 : 0;
			const rows = tools.map((tool, index) =>
				manager.create(McpServerTool, {
					id: uuidv7(),
					serverId,
					kind,
					targetId: tool.targetId,
					toolName: tool.toolName,
					description: tool.description,
					draftSource: tool.draftSource ?? 'defaults',
					toolData: tool.toolData ?? null,
					position: start + index,
				}),
			);
			try {
				return await manager.save(McpServerTool, rows);
			} catch (error) {
				throw toNameConflict(error);
			}
		});
	}

	async updateInServer(
		serverId: string,
		toolId: string,
		changes: McpServerToolChanges,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		// One transaction, so a parallel delete cannot turn a saved edit into a 404.
		return await this.table.runInTransaction(ctx, async (manager) => {
			try {
				await manager.update(McpServerTool, { id: toolId, serverId }, changes);
			} catch (error) {
				throw toNameConflict(error);
			}
			return await manager.findOneBy(McpServerTool, { id: toolId, serverId });
		});
	}

	/**
	 * Reads the tool again in the transaction of the write and writes the changes that `build`
	 * returns for that row. Postgres locks the row, so a parallel edit cannot get lost.
	 */
	async updateInServerFromCurrent(
		serverId: string,
		toolId: string,
		build: (current: McpServerTool) => McpServerToolChanges,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const current = await manager.findOne(McpServerTool, {
				where: { id: toolId, serverId },
				lock:
					manager.connection.options.type === 'postgres'
						? { mode: 'pessimistic_write' }
						: undefined,
			});
			if (!current) return null;
			try {
				await manager.update(McpServerTool, { id: toolId, serverId }, build(current));
			} catch (error) {
				throw toNameConflict(error);
			}
			return await manager.findOneBy(McpServerTool, { id: toolId, serverId });
		});
	}

	async deleteInServer(
		serverId: string,
		toolId: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table.managerFor(ctx).delete(McpServerTool, { id: toolId, serverId });
		return (result.affected ?? 0) > 0;
	}

	/** Inserts a tool row with only the given columns, so database defaults apply. For test fixtures. */
	async insertFixture(row: McpServerToolFixtureRow): Promise<McpServerTool> {
		const id = row.id ?? uuidv7();
		// `toolData` is a free-form JSON column, which QueryDeepPartialEntity cannot express.
		await this.table.manager.insert(McpServerTool, {
			kind: 'workflow',
			...row,
			id,
		} as QueryDeepPartialEntity<McpServerTool>);
		return await this.table.manager.findOneByOrFail(McpServerTool, { id });
	}

	/** Deletes every tool row. For test fixtures. */
	async deleteAll(): Promise<void> {
		await this.table.manager.delete(McpServerTool, {});
	}
}
