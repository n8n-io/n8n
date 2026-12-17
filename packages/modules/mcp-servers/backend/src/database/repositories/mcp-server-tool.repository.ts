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
import { DataSource, In } from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import { v7 as uuidv7 } from 'uuid';

import { McpServerToolNameTakenError } from '../../errors/mcp-server-tool-name-taken.error';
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

export type NewCollectionItem = {
	collectionId: string;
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
		'id' | 'key' | 'kind' | 'targetId' | 'description' | 'draftSource' | 'toolData' | 'position'
	>
> &
	Pick<McpServerTool, 'serverId' | 'versionId' | 'toolName'>;

/** The version that a write changes, and its server. */
export type McpServerToolScope = { serverId: string; versionId: string };

export type McpServerToolChanges = Partial<
	Pick<McpServerTool, 'toolName' | 'description'> & {
		draftSource: McpServerToolDraftSource;
		/** The settings of the trigger inputs of a workflow tool, by input name. */
		toolData: { inputs: Record<string, McpServerToolInputSettings> } | { node: McpServerNodeTool };
	}
>;

/** The unique index on the server and the tool name refused the write. */
function toNameConflict(error: unknown): unknown {
	return isUniqueConstraintError(error) ? new McpServerToolNameTakenError() : error;
}

/**
 * The tool rows of server versions. The API calls the `key` of a row the tool id, so the methods
 * take a key and a version.
 */
@Service()
export class McpServerToolRepository {
	private readonly table: McpServerToolTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new McpServerToolTable(dataSource, transactionRunner);
	}

	async listByVersion(versionId: string, ctx: OperationContext = {}): Promise<McpServerTool[]> {
		return await this.table.managerFor(ctx).find(McpServerTool, {
			where: { versionId },
			order: { position: 'ASC', createdAt: 'ASC' },
		});
	}

	/** The items of one kind of a version, in their order. */
	async listByVersionAndKind(
		versionId: string,
		kind: McpServerToolKind,
		ctx: OperationContext = {},
	): Promise<McpServerTool[]> {
		return await this.table.managerFor(ctx).find(McpServerTool, {
			where: { versionId, kind },
			order: { position: 'ASC', createdAt: 'ASC' },
		});
	}

	/** The tools of the drafts of all non-deleted servers, for the daily instance snapshot. */
	async listByActiveServers(ctx: OperationContext = {}): Promise<McpServerTool[]> {
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerTool, 'tool')
			.innerJoin(McpServer, 'server', 'server.draftVersionId = tool.versionId')
			.where('server.deletedAt IS NULL')
			.getMany();
	}

	/** The number of tools of each version. A version without tools is not in the map. */
	async countByVersions(
		versionIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, number>> {
		if (versionIds.length === 0) return new Map();
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(McpServerTool, 'tool')
			.select('tool.versionId', 'versionId')
			.addSelect('COUNT(*)', 'count')
			.where('tool.versionId IN (:...versionIds)', { versionIds })
			.groupBy('tool.versionId')
			.getRawMany<{ versionId: string; count: string | number }>();
		return new Map(rows.map((row) => [row.versionId, Number(row.count)]));
	}

	/**
	 * The stable key of each tool row. The tools API names a tool by its key, a call log row by
	 * the row id of the version that ran. A deleted row is not in the map.
	 */
	async keysByRowIds(rowIds: string[], ctx: OperationContext = {}): Promise<Map<string, string>> {
		const ids = [...new Set(rowIds)];
		if (ids.length === 0) return new Map();
		const rows = await this.table
			.managerFor(ctx)
			.find(McpServerTool, { select: { id: true, key: true }, where: { id: In(ids) } });
		return new Map(rows.map((row) => [row.id, row.key]));
	}

	async findInVersion(
		versionId: string,
		key: string,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServerTool, { versionId, key });
	}

	async findByName(
		versionId: string,
		toolName: string,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		return await this.table.managerFor(ctx).findOneBy(McpServerTool, { versionId, toolName });
	}

	/**
	 * Copies the tool rows of one version to another, with new row ids. Each copy keeps its key,
	 * its text, its settings, its position, and its dates.
	 */
	async copyVersion(
		serverId: string,
		fromVersionId: string,
		toVersionId: string,
		ctx: OperationContext = {},
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		const rows = await manager.findBy(McpServerTool, { versionId: fromVersionId, serverId });
		if (rows.length === 0) return;
		// `toolData` is a free-form JSON column, which QueryDeepPartialEntity cannot express.
		await manager.insert(
			McpServerTool,
			rows.map(
				(row) =>
					({
						...row,
						id: uuidv7(),
						versionId: toVersionId,
					}) as QueryDeepPartialEntity<McpServerTool>,
			),
		);
	}

	/** Appends the tools after the last position, with the default text. All or nothing. */
	async addWorkflowTools(
		scope: McpServerToolScope,
		tools: NewWorkflowTool[],
		ctx: OperationContext = {},
	): Promise<McpServerTool[]> {
		return await this.appendTools(
			scope,
			'workflow',
			tools.map(({ workflowId, ...tool }) => ({ targetId: workflowId, ...tool })),
			ctx,
		);
	}

	/** Appends the skills after the last position. All or nothing. */
	async addSkills(
		scope: McpServerToolScope,
		skills: NewSkillItem[],
		ctx: OperationContext = {},
	): Promise<McpServerTool[]> {
		return await this.appendTools(
			scope,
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

	async addCollections(
		scope: McpServerToolScope,
		collections: NewCollectionItem[],
		ctx: OperationContext = {},
	): Promise<McpServerTool[]> {
		return await this.appendTools(
			scope,
			'collection',
			collections.map(({ collectionId, key, description, toolData }) => ({
				targetId: collectionId,
				toolName: key,
				description,
				toolData,
			})),
			ctx,
		);
	}

	async addAgentTool(
		scope: McpServerToolScope,
		{ agentId, ...tool }: NewAgentTool,
		ctx: OperationContext = {},
	): Promise<McpServerTool> {
		const [saved] = await this.appendTools(scope, 'agent', [{ targetId: agentId, ...tool }], ctx);
		return saved;
	}

	async addNodeTool(
		scope: McpServerToolScope,
		{ node, ...tool }: NewNodeTool,
		ctx: OperationContext = {},
	): Promise<McpServerTool> {
		const [saved] = await this.appendTools(
			scope,
			'node',
			[{ targetId: null, ...tool, toolData: { node } }],
			ctx,
		);
		return saved;
	}

	/** A new tool gets a new key. Its first row id is the key. */
	private async appendTools(
		{ serverId, versionId }: McpServerToolScope,
		kind: McpServerToolKind,
		tools: NewToolRow[],
		ctx: OperationContext,
	): Promise<McpServerTool[]> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const last = await manager.findOne(McpServerTool, {
				where: { versionId },
				order: { position: 'DESC' },
				select: { position: true },
			});
			const start = last ? last.position + 1 : 0;
			const rows = tools.map((tool, index) => {
				const id = uuidv7();
				return manager.create(McpServerTool, {
					id,
					key: id,
					serverId,
					versionId,
					kind,
					targetId: tool.targetId,
					toolName: tool.toolName,
					description: tool.description,
					draftSource: tool.draftSource ?? 'defaults',
					toolData: tool.toolData ?? null,
					position: start + index,
				});
			});
			try {
				return await manager.save(McpServerTool, rows);
			} catch (error) {
				throw toNameConflict(error);
			}
		});
	}

	async updateInVersion(
		versionId: string,
		key: string,
		changes: McpServerToolChanges,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			try {
				await manager.update(McpServerTool, { versionId, key }, changes);
			} catch (error) {
				throw toNameConflict(error);
			}
			return await manager.findOneBy(McpServerTool, { versionId, key });
		});
	}

	/**
	 * Reads the tool again in the transaction of the write and writes the changes that `build`
	 * returns for that row. Postgres locks the row, so a parallel edit cannot get lost.
	 */
	async updateInVersionFromCurrent(
		versionId: string,
		key: string,
		build: (current: McpServerTool) => McpServerToolChanges,
		ctx: OperationContext = {},
	): Promise<McpServerTool | null> {
		return await this.table.runInTransaction(ctx, async (manager) => {
			const current = await manager.findOne(McpServerTool, {
				where: { versionId, key },
				lock:
					manager.connection.options.type === 'postgres'
						? { mode: 'pessimistic_write' }
						: undefined,
			});
			if (!current) return null;
			try {
				await manager.update(McpServerTool, { versionId, key }, build(current));
			} catch (error) {
				throw toNameConflict(error);
			}
			return await manager.findOneBy(McpServerTool, { versionId, key });
		});
	}

	async deleteInVersion(
		versionId: string,
		key: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const result = await this.table.managerFor(ctx).delete(McpServerTool, { versionId, key });
		return (result.affected ?? 0) > 0;
	}

	/** Inserts a tool row with only the given columns, so database defaults apply. For test fixtures. */
	async insertFixture(row: McpServerToolFixtureRow): Promise<McpServerTool> {
		const id = row.id ?? uuidv7();
		// `toolData` is a free-form JSON column, which QueryDeepPartialEntity cannot express.
		await this.table.manager.insert(McpServerTool, {
			kind: 'workflow',
			key: id,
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
