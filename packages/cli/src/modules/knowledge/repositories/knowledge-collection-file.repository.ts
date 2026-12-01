import { BaseRepository, BinaryDataFile, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

import { KnowledgeCollection, KnowledgeFile } from '../entities';
import type { KnowledgeFileStorageReference } from '../files/knowledge-file-store';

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

	/** Deletes the file rows of the collections that the project owns. The collections stay. */
	async deleteByProjectId(projectId: string, ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		const collections = await manager.find(KnowledgeCollection, {
			select: { id: true },
			where: { projectId },
		});

		const collectionIds = collections.map((collection) => collection.id);

		for (let start = 0; start < collectionIds.length; start += DELETE_BATCH_SIZE) {
			const batch = collectionIds.slice(start, start + DELETE_BATCH_SIZE);
			await manager.delete(KnowledgeFile, { knowledgeCollectionId: In(batch) });
		}
	}
}
