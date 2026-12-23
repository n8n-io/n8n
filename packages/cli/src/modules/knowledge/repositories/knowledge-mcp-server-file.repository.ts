import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { KnowledgeMcpServerFile } from '../entities';
import type { KnowledgeFileStorageReference } from '../files/knowledge-file-store';

class KnowledgeMcpServerFileTable extends BaseRepository<KnowledgeMcpServerFile> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(KnowledgeMcpServerFile, dataSource.manager, transactionRunner);
	}
}

/** The files of custom MCP servers. */
@Service()
export class KnowledgeMcpServerFileRepository {
	private readonly table: KnowledgeMcpServerFileTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new KnowledgeMcpServerFileTable(dataSource, transactionRunner);
	}

	/** The files of the server, in upload order. */
	async findByServerId(serverId: string, ctx: OperationContext): Promise<KnowledgeMcpServerFile[]> {
		return await this.table.managerFor(ctx).find(KnowledgeMcpServerFile, {
			where: { mcpServerId: serverId },
			// The id sort keeps the order stable when the files of one upload share createdAt.
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}

	async findByIdAndServerId(
		{ fileId, serverId }: { fileId: string; serverId: string },
		ctx: OperationContext,
	): Promise<KnowledgeMcpServerFile | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(KnowledgeMcpServerFile, { id: fileId, mcpServerId: serverId });
	}

	async saveUploadedFile(
		file: Pick<
			KnowledgeMcpServerFile,
			| 'id'
			| 'mcpServerId'
			| 'projectId'
			| 'name'
			| 'storedAt'
			| 'storageKey'
			| 'mimeType'
			| 'fileSizeBytes'
			| 'createdById'
		>,
		ctx: OperationContext,
	): Promise<KnowledgeMcpServerFile> {
		const manager = this.table.managerFor(ctx);
		return await manager.save(KnowledgeMcpServerFile, manager.create(KnowledgeMcpServerFile, file));
	}

	async deleteByIdAndServerId(
		{ fileId, serverId }: { fileId: string; serverId: string },
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.delete(KnowledgeMcpServerFile, { id: fileId, mcpServerId: serverId });
	}

	async deleteByServerId(serverId: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(KnowledgeMcpServerFile, { mcpServerId: serverId });
	}

	/** The number of files of each server. A server without files is not in the map. */
	async countByServerIds(serverIds: string[], ctx: OperationContext): Promise<Map<string, number>> {
		if (serverIds.length === 0) return new Map();
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(KnowledgeMcpServerFile, 'file')
			.select('file.mcpServerId', 'serverId')
			.addSelect('COUNT(*)', 'count')
			.where('file.mcpServerId IN (:...serverIds)', { serverIds })
			.groupBy('file.mcpServerId')
			.getRawMany<{ serverId: string; count: string | number }>();
		return new Map(rows.map((row) => [row.serverId, Number(row.count)]));
	}

	/** Where the content of each file of the servers of the project is stored. */
	async findStorageReferencesByProjectId(
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeFileStorageReference[]> {
		return await this.table.managerFor(ctx).find(KnowledgeMcpServerFile, {
			select: { storedAt: true, storageKey: true },
			where: { projectId },
		});
	}
}
