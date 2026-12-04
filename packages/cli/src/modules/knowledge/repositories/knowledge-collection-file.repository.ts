import { BaseRepository, BinaryDataFile, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { KnowledgeCollection, KnowledgeFile } from '../entities';
import type { KnowledgeFileStorageReference } from '../files/knowledge-file-store';
import type { KnowledgeFileTotals } from './knowledge-file.repository';

/** Stays far below the bind parameter limits of SQLite and PostgreSQL. */
const DELETE_BATCH_SIZE = 500;

class KnowledgeCollectionFileTable extends BaseRepository<KnowledgeFile> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(KnowledgeFile, dataSource.manager, transactionRunner);
	}
}

@Service()
export class KnowledgeCollectionFileRepository {
	private readonly table: KnowledgeCollectionFileTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new KnowledgeCollectionFileTable(dataSource, transactionRunner);
	}

	async findByCollectionId(collectionId: string, ctx: OperationContext): Promise<KnowledgeFile[]> {
		return await this.table.managerFor(ctx).find(KnowledgeFile, {
			where: { knowledgeCollectionId: collectionId },
			// The id sort keeps the order stable when the files of one upload
			// share the same createdAt timestamp.
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}

	/** The files of the collections, grouped by collection and in upload order. */
	async findByCollectionIds(
		collectionIds: string[],
		ctx: OperationContext,
	): Promise<KnowledgeFile[]> {
		if (collectionIds.length === 0) {
			return [];
		}

		return await this.table.managerFor(ctx).find(KnowledgeFile, {
			where: { knowledgeCollectionId: In(collectionIds) },
			order: { knowledgeCollectionId: 'ASC', createdAt: 'ASC', id: 'ASC' },
		});
	}

	async findByIdAndCollectionId(
		{ fileId, collectionId }: { fileId: string; collectionId: string },
		ctx: OperationContext,
	): Promise<KnowledgeFile | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(KnowledgeFile, { id: fileId, knowledgeCollectionId: collectionId });
	}

	async saveUploadedFile(
		file: Pick<
			KnowledgeFile,
			| 'id'
			| 'knowledgeCollectionId'
			| 'name'
			| 'storedAt'
			| 'storageKey'
			| 'mimeType'
			| 'fileSizeBytes'
			| 'createdById'
		>,
		ctx: OperationContext,
	): Promise<KnowledgeFile> {
		const manager = this.table.managerFor(ctx);
		const knowledgeFile = manager.create(KnowledgeFile, file);
		return await manager.save(KnowledgeFile, knowledgeFile);
	}

	async deleteByIdAndCollectionId(
		{ fileId, collectionId }: { fileId: string; collectionId: string },
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.delete(KnowledgeFile, { id: fileId, knowledgeCollectionId: collectionId });
	}

	/** The files of the private collection of the agent, in upload order. */
	async findByAgentId(agentId: string, ctx: OperationContext): Promise<KnowledgeFile[]> {
		return await this.privateCollectionFilesQuery(agentId, ctx)
			.orderBy('file.createdAt', 'ASC')
			.addOrderBy('file.id', 'ASC')
			.getMany();
	}

	async hasFilesByAgentId(agentId: string, ctx: OperationContext): Promise<boolean> {
		return await this.privateCollectionFilesQuery(agentId, ctx).getExists();
	}

	async findByIdAndAgentId(
		{ fileId, agentId }: { fileId: string; agentId: string },
		ctx: OperationContext,
	): Promise<KnowledgeFile | null> {
		return await this.privateCollectionFilesQuery(agentId, ctx)
			.andWhere('file.id = :fileId', { fileId })
			.getOne();
	}

	/**
	 * Deletes nothing when the file is not in the private collection of the agent.
	 * The read and the delete need no transaction: a file never changes collection,
	 * so a concurrent delete between them deletes nothing twice.
	 */
	async deleteByIdAndAgentId(
		{ fileId, agentId }: { fileId: string; agentId: string },
		ctx: OperationContext,
	): Promise<void> {
		const file = await this.findByIdAndAgentId({ fileId, agentId }, ctx);

		if (file) {
			await this.deleteByIdAndCollectionId(
				{ fileId, collectionId: file.knowledgeCollectionId },
				ctx,
			);
		}
	}

	/**
	 * Returns one entry for each file in the private collection of the agent.
	 * Each entry tells where the file content is (`db`, `fs`, `s3` or `az`) and its key there.
	 */
	async findStorageReferencesByAgentId(
		agentId: string,
		ctx: OperationContext,
	): Promise<KnowledgeFileStorageReference[]> {
		return await this.privateCollectionFilesQuery(agentId, ctx)
			.select('file.storedAt', 'storedAt')
			.addSelect('file.storageKey', 'storageKey')
			.getRawMany<KnowledgeFileStorageReference>();
	}

	/**
	 * The file count and total size of the private collection of each agent.
	 * An agent without a private collection, or with an empty one, is not in the map.
	 */
	async getTotalsByAgentIds(
		agentIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, KnowledgeFileTotals>> {
		if (agentIds.length === 0) {
			return new Map();
		}

		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(KnowledgeFile, 'file')
			.innerJoin(KnowledgeCollection, 'collection', 'collection.id = file.knowledgeCollectionId')
			.select('collection.agentId', 'agentId')
			.addSelect('COUNT(file.id)', 'fileCount')
			.addSelect('SUM(file.fileSizeBytes)', 'totalBytes')
			.where('collection.agentId IN (:...agentIds)', { agentIds })
			.groupBy('collection.agentId')
			.getRawMany<{ agentId: string; fileCount: number | string; totalBytes: number | string }>();

		// PostgreSQL returns COUNT and SUM as strings.
		return new Map(
			rows.map((row) => [
				row.agentId,
				{ fileCount: Number(row.fileCount), totalBytes: Number(row.totalBytes) },
			]),
		);
	}

	/** `agentId` is set on private collections only, so no kind filter is needed. */
	private privateCollectionFilesQuery(agentId: string, ctx: OperationContext) {
		return this.table
			.managerFor(ctx)
			.createQueryBuilder(KnowledgeFile, 'file')
			.innerJoin(
				KnowledgeCollection,
				'collection',
				'collection.id = file.knowledgeCollectionId AND collection.agentId = :agentId',
				{ agentId },
			);
	}

	/**
	 * Returns one entry for each file in the collection. Each entry tells where the
	 * file content is (`db`, `fs`, `s3` or `az`) and its key there.
	 */
	async findStorageReferencesByCollectionId(
		collectionId: string,
		ctx: OperationContext,
	): Promise<KnowledgeFileStorageReference[]> {
		return await this.table.managerFor(ctx).find(KnowledgeFile, {
			select: { storedAt: true, storageKey: true },
			where: { knowledgeCollectionId: collectionId },
		});
	}

	/**
	 * Returns one entry for each file in the collections that the project owns.
	 * Each entry tells where the file content is (`db`, `fs`, `s3` or `az`) and its key there.
	 */
	async findStorageReferencesByProjectId(
		projectId: string,
		ctx: OperationContext,
	): Promise<KnowledgeFileStorageReference[]> {
		return await this.table
			.managerFor(ctx)
			.createQueryBuilder(KnowledgeFile, 'file')
			.innerJoin(KnowledgeCollection, 'collection', 'collection.id = file.knowledgeCollectionId')
			.select('file.storedAt', 'storedAt')
			.addSelect('file.storageKey', 'storageKey')
			.where('collection.projectId = :projectId', { projectId })
			.getRawMany<KnowledgeFileStorageReference>();
	}

	/** Deletes the file content that the database stores, in the `binary_data` table. */
	async deleteDatabaseContent(storageKeys: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (let start = 0; start < storageKeys.length; start += DELETE_BATCH_SIZE) {
			const batch = storageKeys.slice(start, start + DELETE_BATCH_SIZE);
			await manager.delete(BinaryDataFile, { fileId: In(batch) });
		}
	}
}
