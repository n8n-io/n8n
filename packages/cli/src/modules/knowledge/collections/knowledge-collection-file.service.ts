import {
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
	type KnowledgeCollectionFileDto,
	type KnowledgeCollectionFileListResponse,
	type KnowledgeFileContentDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { isUniqueConstraintError, type OperationContext, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { formatMbOrGb } from '@n8n/utils/number/bytes';

import type { KnowledgeCollection, KnowledgeFile } from '../entities';
import {
	KnowledgeFileStore,
	type KnowledgeFileStorageReference,
} from '../files/knowledge-file-store';
import {
	KnowledgeFileService,
	toTextUpload,
	type KnowledgeTextFile,
	type KnowledgeUpload,
	type KnowledgeWriteRunner,
} from '../files/knowledge-file.service';
import { collectionStorageLimitError } from '../files/knowledge-storage-limit.error';
import { KnowledgeStorageUsageService } from '../files/knowledge-storage-usage.service';
import { KnowledgeUploadError } from '../files/knowledge-upload.error';
import { cleanupUploadedTempFiles } from '../files/knowledge-upload.middleware';
import {
	toKnowledgeCollectionFileDto,
	toKnowledgeContentFileName,
	tryKnowledgeContentFileName,
} from '../files/storage-naming';
import { KnowledgeConfig } from '../knowledge.config';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';
import { KnowledgeProjectDeletionRepository } from '../repositories/knowledge-project-deletion.repository';
import {
	KnowledgeCollectionCatalogService,
	type KnowledgeCollectionRef,
} from './knowledge-collection-catalog.service';

/**
 * The largest file of a collection: the size limit of a knowledge base today.
 * It also keeps the size in the range of the `int` column `knowledge_file.fileSizeBytes`.
 */
const MAX_FILE_SIZE_BYTES = MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES;

function totalUploadSize(files: Pick<KnowledgeUpload, 'size'>[]): number {
	return files.reduce((total, file) => total + file.size, 0);
}

/** A stored collection file with the telemetry hash of its original bytes. */
export interface KnowledgeCollectionFileUploadResult {
	file: KnowledgeCollectionFileDto;
	contentHash?: string;
}

/** The collection of a write, as the lock and the deletion fence read it. */
type StoredCollection = Pick<KnowledgeCollection, 'id' | 'projectId' | 'kind'>;

/** A file outside the collection that counts for the size and name checks of an upload. */
export type KnowledgeUploadCountedFile = Pick<KnowledgeFile, 'name' | 'fileSizeBytes'>;

interface StoreUploadsOptions {
	createdById: string | null;
	writeFence?: KnowledgeWriteRunner;
	agentFiles?: KnowledgeUploadCountedFile[];
}

/**
 * Upload, listing, reading and deletion of the files of a knowledge collection.
 * The methods for the private collection of an agent do not check access: the
 * agent routes check access to the agent, and the project routes do not show
 * that collection.
 */
@Service()
export class KnowledgeCollectionFileService {
	private readonly logger: Logger;

	constructor(
		private readonly catalogService: KnowledgeCollectionCatalogService,
		private readonly fileRepository: KnowledgeCollectionFileRepository,
		private readonly fileStore: KnowledgeFileStore,
		private readonly knowledgeFileService: KnowledgeFileService,
		private readonly config: KnowledgeConfig,
		private readonly projectDeletionRepository: KnowledgeProjectDeletionRepository,
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly storageUsage: KnowledgeStorageUsageService,
		logger: Logger,
	) {
		this.logger = logger.scoped('knowledge');
	}

	async listFiles(
		user: User,
		{ projectId, collectionId }: KnowledgeCollectionRef,
	): Promise<KnowledgeCollectionFileListResponse> {
		await this.catalogService.getInProject(user, { projectId, collectionId }, 'agent:read');

		const files = await this.fileRepository.findByCollectionId(collectionId, {});
		return {
			count: files.length,
			totalSizeBytes: files.reduce((total, file) => total + file.fileSizeBytes, 0),
			data: files.map(toKnowledgeCollectionFileDto),
		};
	}

	/** Removes the multer temp files it was given, also when the upload is rejected. */
	async uploadFiles({
		user,
		projectId,
		collectionId,
		files,
	}: KnowledgeCollectionRef & {
		user: User;
		files: Express.Multer.File[];
	}): Promise<KnowledgeCollectionFileUploadResult[]> {
		try {
			const collection = await this.catalogService.getInProject(
				user,
				{ projectId, collectionId },
				'agent:update',
			);
			return await this.storeMulterFiles(collection, files, { createdById: user.id });
		} finally {
			await cleanupUploadedTempFiles(files);
		}
	}

	/**
	 * Stores text documents through the same checks and storage as an upload.
	 * For callers without a multer request, such as the eval restore. Rejects a
	 * `.pdf` name: a PDF is a binary file, and these callers pass plain text only.
	 */
	async uploadTextFiles({
		user,
		projectId,
		collectionId,
		files,
	}: KnowledgeCollectionRef & {
		user: User;
		files: KnowledgeTextFile[];
	}): Promise<KnowledgeCollectionFileUploadResult[]> {
		const collection = await this.catalogService.getInProject(
			user,
			{ projectId, collectionId },
			'agent:update',
		);

		const uploads = files.map(toTextUpload);
		this.knowledgeFileService.validateTextUploads(uploads);
		this.knowledgeFileService.validateUploadMetadata(uploads);
		this.validateFileSizes(uploads);

		return await this.storeUploads(collection, uploads, {
			createdById: user.id,
			// The hash exists only for telemetry, and a seed is not user content.
			hash: async () => undefined,
		});
	}

	/**
	 * Stores files in the private collection of an agent. The deletion fence of the
	 * home project of the collection runs inside `writeFence`, the fence of the agent.
	 * `agentFiles` are the files of the agent in `agent_files`. They count for the
	 * size and name checks as files of the collection.
	 * Removes the multer temp files it was given, also when the upload is rejected.
	 */
	async uploadPrivateFiles(
		collection: KnowledgeCollection,
		files: Express.Multer.File[],
		{
			createdById,
			writeFence,
			agentFiles,
		}: {
			createdById: string | null;
			writeFence: KnowledgeWriteRunner;
			agentFiles: KnowledgeUploadCountedFile[];
		},
	): Promise<KnowledgeCollectionFileUploadResult[]> {
		try {
			return await this.storeMulterFiles(collection, files, {
				createdById,
				writeFence,
				agentFiles,
			});
		} finally {
			await cleanupUploadedTempFiles(files);
		}
	}

	private async storeMulterFiles(
		collection: StoredCollection,
		files: Express.Multer.File[],
		options: StoreUploadsOptions,
	): Promise<KnowledgeCollectionFileUploadResult[]> {
		this.knowledgeFileService.validateUploadMetadata(files);
		this.validateFileSizes(files);

		return await this.storeUploads(
			collection,
			files.map((file) => this.toMulterUpload(file)),
			{
				...options,
				hash: async (index) =>
					await this.knowledgeFileService.hashUploadedFileForTelemetry(files[index]),
			},
		);
	}

	/** The checks of the whole batch, then one stored file after the other. A failure removes the files already stored. */
	private async storeUploads(
		collection: StoredCollection,
		uploads: KnowledgeUpload[],
		{
			agentFiles = [],
			hash,
			...options
		}: StoreUploadsOptions & { hash: (index: number) => Promise<string | undefined> },
	): Promise<KnowledgeCollectionFileUploadResult[]> {
		const existingFiles = [
			...(await this.fileRepository.findByCollectionId(collection.id, {})),
			...agentFiles,
		];
		this.validateUploadBatch({ kind: collection.kind, existingFiles, files: uploads });
		await this.storageUsage.assertCollectionAgentsHaveRoom(
			collection.id,
			totalUploadSize(uploads),
			{},
		);

		const uploadedFiles: KnowledgeFile[] = [];
		const results: KnowledgeCollectionFileUploadResult[] = [];
		try {
			for (const [index, file] of uploads.entries()) {
				const contentHash = await hash(index);
				const stored = await this.storeFile({ collection, file, ...options });
				uploadedFiles.push(stored);
				results.push({ file: toKnowledgeCollectionFileDto(stored), contentHash });
			}
		} catch (error) {
			await this.cleanupFailedUploadBatch(uploadedFiles);
			throw error;
		}

		return results;
	}

	private toMulterUpload(file: Express.Multer.File): KnowledgeUpload {
		return {
			originalname: file.originalname,
			mimetype: file.mimetype,
			size: file.size,
			readOriginal: () => [],
			readContent: async () => await this.knowledgeFileService.prepareUploadContent(file),
		};
	}

	/**
	 * Swaps a file of the collection for the uploaded file. The new file gets a
	 * new id, so the sandbox mirrors copy it on the next search.
	 * Removes the multer temp file it was given, also when the upload is rejected.
	 */
	async replaceFile({
		user,
		projectId,
		collectionId,
		fileId,
		file,
	}: KnowledgeCollectionRef & {
		user: User;
		fileId: string;
		file: Express.Multer.File;
	}): Promise<KnowledgeCollectionFileUploadResult> {
		try {
			const collection = await this.catalogService.getInProject(
				user,
				{ projectId, collectionId },
				'agent:update',
			);
			this.knowledgeFileService.validateUploadMetadata([file]);
			this.validateFileSizes([file]);

			const replacedFile = await this.fileRepository.findByIdAndCollectionId(
				{ fileId, collectionId },
				{},
			);
			if (!replacedFile) {
				throw new NotFoundError('Knowledge file not found');
			}
			// Agents find a file by its stored name, so a replace must keep it.
			if (
				toKnowledgeContentFileName(file.originalname) !==
				toKnowledgeContentFileName(replacedFile.name)
			) {
				throw new BadRequestError(
					`"${file.originalname}" can't replace "${replacedFile.name}". A file can replace only a file with the same name.`,
				);
			}
			// The replaced file counts for neither the size nor the name check.
			const existingFiles = (await this.fileRepository.findByCollectionId(collectionId, {})).filter(
				({ id }) => id !== fileId,
			);
			this.assertUniqueNames({ kind: collection.kind, existingFiles, files: [file] });
			// A file of the same size or a smaller one makes room, like a delete, so no limit refuses it.
			const addedBytes = file.size - replacedFile.fileSizeBytes;
			if (addedBytes > 0) {
				this.assertWithinCollectionLimit({ existingFiles, files: [file] });
				await this.storageUsage.assertCollectionAgentsHaveRoom(collectionId, addedBytes, {});
			}

			const contentHash = await this.knowledgeFileService.hashUploadedFileForTelemetry(file);
			const stored = await this.storeFile({
				collection,
				createdById: user.id,
				file: this.toMulterUpload(file),
				replacedFile,
			});

			return { file: toKnowledgeCollectionFileDto(stored), contentHash };
		} finally {
			await cleanupUploadedTempFiles([file]);
		}
	}

	async readFileContent({
		user,
		projectId,
		collectionId,
		fileId,
	}: KnowledgeCollectionRef & { user: User; fileId: string }): Promise<KnowledgeFileContentDto> {
		await this.catalogService.getInProject(user, { projectId, collectionId }, 'agent:read');
		return await this.readContent(collectionId, fileId);
	}

	async readPrivateFileContent(
		collection: KnowledgeCollection,
		fileId: string,
	): Promise<KnowledgeFileContentDto> {
		return await this.readContent(collection.id, fileId);
	}

	private async readContent(
		collectionId: string,
		fileId: string,
	): Promise<KnowledgeFileContentDto> {
		const file = await this.fileRepository.findByIdAndCollectionId({ fileId, collectionId }, {});
		if (!file) {
			throw new NotFoundError('Knowledge file not found');
		}

		return await this.knowledgeFileService.readStoredContent(file);
	}

	/** Does nothing when the collection has no file with this id. */
	async deleteFile({
		user,
		projectId,
		collectionId,
		fileId,
	}: KnowledgeCollectionRef & { user: User; fileId: string }): Promise<void> {
		await this.catalogService.getInProject(user, { projectId, collectionId }, 'agent:update');
		await this.deleteFileOf(collectionId, fileId);
	}

	/** Returns false when the collection has no file with this id, so nothing was deleted. */
	async deletePrivateFile(collection: KnowledgeCollection, fileId: string): Promise<boolean> {
		return await this.deleteFileOf(collection.id, fileId);
	}

	private async deleteFileOf(collectionId: string, fileId: string): Promise<boolean> {
		const file = await this.fileRepository.findByIdAndCollectionId({ fileId, collectionId }, {});
		if (!file) {
			return false;
		}

		await this.fileRepository.deleteByIdAndCollectionId({ fileId, collectionId }, {});
		await this.deleteBlob(file, { collectionId, fileId: file.id });
		return true;
	}

	/** Rejects a file above the fixed limit. The configured file size limit has no upper bound. */
	private validateFileSizes(files: Pick<KnowledgeUpload, 'originalname' | 'size'>[]) {
		for (const file of files) {
			if (file.size > MAX_FILE_SIZE_BYTES) {
				throw new KnowledgeUploadError(
					`"${file.originalname}" is too large. A file can't be larger than ${formatMbOrGb(MAX_FILE_SIZE_BYTES)}.`,
					'file_size',
				);
			}
		}
	}

	/** Rejects an upload that takes the collection over its size limit or repeats a file name. */
	private validateUploadBatch(batch: {
		kind: StoredCollection['kind'];
		existingFiles: KnowledgeUploadCountedFile[];
		files: Pick<KnowledgeUpload, 'originalname' | 'size'>[];
	}) {
		this.assertWithinCollectionLimit(batch);
		this.assertUniqueNames(batch);
	}

	/**
	 * The limit of the total size of a collection is the limit of the knowledge base of an
	 * agent. The storage limit of the agent covers its private collection and refuses first.
	 */
	private assertWithinCollectionLimit({
		existingFiles,
		files,
	}: {
		existingFiles: KnowledgeUploadCountedFile[];
		files: Pick<KnowledgeUpload, 'size'>[];
	}) {
		const existingTotalSizeBytes = existingFiles.reduce(
			(total, file) => total + file.fileSizeBytes,
			0,
		);
		if (existingTotalSizeBytes + totalUploadSize(files) > this.config.maxTotalSizeBytes) {
			throw collectionStorageLimitError(this.config.maxTotalSizeBytes);
		}
	}

	/**
	 * Rejects a name that a file of the collection or of the same upload has. The check
	 * compares stored names: a PDF is stored as text, so `a.pdf` and `a.txt` cannot both
	 * be in one collection.
	 */
	private assertUniqueNames({
		kind,
		existingFiles,
		files,
	}: {
		kind: StoredCollection['kind'];
		existingFiles: KnowledgeUploadCountedFile[];
		files: Pick<KnowledgeUpload, 'originalname'>[];
	}) {
		const contentFileNames = new Set(
			existingFiles.map((file) => toKnowledgeContentFileName(file.name)),
		);

		for (const file of files) {
			const contentFileName = toKnowledgeContentFileName(file.originalname);
			if (contentFileNames.has(contentFileName)) {
				throw this.duplicateFileNameError(file.originalname, kind);
			}
			contentFileNames.add(contentFileName);
		}
	}

	/**
	 * Stores the bytes of the file, then its row. The row goes in only while the
	 * project is not being deleted, so a project delete never misses a file.
	 * `writeFence` is the fence of the consumer, when it has one. The project
	 * fence runs inside it, in the same transaction.
	 * The row of the replaced file goes in the same transaction, because the unique
	 * index refuses the new row while the old one has the same name. Its bytes go
	 * after the commit, so a failed replace keeps the old file readable.
	 */
	private async storeFile({
		collection,
		createdById,
		writeFence = async (write) => await write({}),
		file,
		replacedFile,
	}: {
		collection: StoredCollection;
		createdById: string | null;
		writeFence?: KnowledgeWriteRunner;
		file: KnowledgeUpload;
		replacedFile?: KnowledgeFile;
	}): Promise<KnowledgeFile> {
		const { id: collectionId, projectId } = collection;
		const fileId = generateNanoId();
		const content = await file.readContent();

		const storageReference = await this.fileStore.write({ collectionId, fileId }, content, {
			fileName: toKnowledgeContentFileName(file.originalname),
			mimeType: file.mimetype,
		});

		let stored: KnowledgeFile;
		try {
			stored = await this.withWritableProject(writeFence, projectId, async (ctx) => {
				// The fence covers only this project. A move that commits after the check
				// in `uploadFiles` would put the file in a project that this upload did not fence.
				if (
					!(await this.collectionRepository.lockInProject(
						collectionId,
						projectId,
						collection.kind,
						ctx,
					))
				) {
					throw new NotFoundError('Knowledge collection not found');
				}

				// A row that a concurrent delete removed is not an error: the upload then adds
				// the file, as the editor does when a replace answers not found.
				if (replacedFile) {
					await this.fileRepository.deleteByIdAndCollectionId(
						{ fileId: replacedFile.id, collectionId },
						ctx,
					);
				}

				// The unique index compares the raw names, so `a.pdf` and `a.txt` from two
				// requests that passed the first check both get in. The lock makes this check final.
				const contentFileName = toKnowledgeContentFileName(file.originalname);
				const collectionFiles = await this.fileRepository.findByCollectionId(collectionId, ctx);
				if (
					collectionFiles.some(({ name }) => tryKnowledgeContentFileName(name) === contentFileName)
				) {
					throw this.duplicateFileNameError(file.originalname, collection.kind);
				}

				return await this.fileRepository.saveUploadedFile(
					{
						id: fileId,
						knowledgeCollectionId: collectionId,
						name: file.originalname,
						storedAt: storageReference.storedAt,
						storageKey: storageReference.storageKey,
						mimeType: file.mimetype,
						fileSizeBytes: file.size,
						createdById,
					},
					ctx,
				);
			});
		} catch (error) {
			await this.deleteBlob(storageReference, { collectionId, fileId });
			// The unique index decides when two uploads with the same name run together.
			if (isUniqueConstraintError(error)) {
				throw this.duplicateFileNameError(file.originalname, collection.kind);
			}
			throw error;
		}

		if (replacedFile) {
			await this.deleteBlob(replacedFile, { collectionId, fileId: replacedFile.id });
		}
		return stored;
	}

	/** Runs the deletion fence of the project inside the fence of the consumer, in one transaction. */
	private async withWritableProject<T>(
		writeFence: KnowledgeWriteRunner,
		projectId: string,
		write: (ctx: OperationContext) => Promise<T>,
	): Promise<T> {
		return await writeFence(
			async (ctx) =>
				await this.projectDeletionRepository.withWritableProject(projectId, write, ctx),
		);
	}

	/** No row points to these bytes, so a failed delete leaves only unused bytes: it logs and continues. */
	private async deleteBlob(
		{ storedAt, storageKey }: KnowledgeFileStorageReference,
		context: { collectionId: string; fileId: string },
	): Promise<void> {
		await this.fileStore.delete([{ storedAt, storageKey }]).catch((error) => {
			this.logger.warn('Failed to delete knowledge collection file blob', {
				...context,
				error: getErrorMessage(error),
			});
		});
	}

	private async cleanupFailedUploadBatch(files: KnowledgeFile[]): Promise<void> {
		for (const file of files) {
			const context = { collectionId: file.knowledgeCollectionId, fileId: file.id };
			await this.deleteBlob(file, context);
			await this.fileRepository.deleteByIdAndCollectionId(context, {}).catch((error) => {
				this.logger.warn('Failed to delete knowledge collection file row', {
					...context,
					error: getErrorMessage(error),
				});
			});
		}
	}

	private duplicateFileNameError(
		fileName: string,
		kind: StoredCollection['kind'],
	): KnowledgeUploadError {
		const owner = kind === 'agent' ? 'for this agent' : 'in this collection';
		return new KnowledgeUploadError(
			`A knowledge file named "${fileName}" already exists ${owner}`,
			'duplicate_name',
		);
	}
}
