import {
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
	type KnowledgeCollectionFileDto,
	type KnowledgeCollectionFileListResponse,
	type KnowledgeFileContentDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { isUniqueConstraintError, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { formatMbOrGb } from '@n8n/utils/number/bytes';

import type { KnowledgeFile } from '../entities';
import {
	KnowledgeFileStore,
	type KnowledgeFileStorageReference,
} from '../files/knowledge-file-store';
import {
	KnowledgeFileService,
	toTextUpload,
	type KnowledgeTextFile,
	type KnowledgeUpload,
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

/** Upload, listing, reading and deletion of the files of a knowledge collection. */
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
			await this.catalogService.getInProject(user, { projectId, collectionId }, 'agent:update');
			this.knowledgeFileService.validateUploadMetadata(files);
			this.validateFileSizes(files);

			const uploads = files.map((file) => this.toMulterUpload(file));

			return await this.storeUploads({
				user,
				projectId,
				collectionId,
				uploads,
				hash: async (index) =>
					await this.knowledgeFileService.hashUploadedFileForTelemetry(files[index]),
			});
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
		await this.catalogService.getInProject(user, { projectId, collectionId }, 'agent:update');

		const uploads = files.map(toTextUpload);
		this.knowledgeFileService.validateTextUploads(uploads);
		this.knowledgeFileService.validateUploadMetadata(uploads);
		this.validateFileSizes(uploads);

		return await this.storeUploads({
			user,
			projectId,
			collectionId,
			uploads,
			// The hash exists only for telemetry, and a seed is not user content.
			hash: async () => undefined,
		});
	}

	/** The checks of the whole batch, then one stored file after the other. A failure removes the files already stored. */
	private async storeUploads({
		user,
		projectId,
		collectionId,
		uploads,
		hash,
	}: KnowledgeCollectionRef & {
		user: User;
		uploads: KnowledgeUpload[];
		hash: (index: number) => Promise<string | undefined>;
	}): Promise<KnowledgeCollectionFileUploadResult[]> {
		const existingFiles = await this.fileRepository.findByCollectionId(collectionId, {});
		this.validateUploadBatch({ existingFiles, files: uploads });
		await this.storageUsage.assertCollectionAgentsHaveRoom(
			collectionId,
			totalUploadSize(uploads),
			{},
		);

		const uploadedFiles: KnowledgeFile[] = [];
		const results: KnowledgeCollectionFileUploadResult[] = [];
		try {
			for (const [index, file] of uploads.entries()) {
				const contentHash = await hash(index);
				const stored = await this.storeFile({ user, projectId, collectionId, file });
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
			await this.catalogService.getInProject(user, { projectId, collectionId }, 'agent:update');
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
			this.assertUniqueNames({ existingFiles, files: [file] });
			// A file of the same size or a smaller one makes room, like a delete, so no limit refuses it.
			const addedBytes = file.size - replacedFile.fileSizeBytes;
			if (addedBytes > 0) {
				this.assertWithinCollectionLimit({ existingFiles, files: [file] });
				await this.storageUsage.assertCollectionAgentsHaveRoom(collectionId, addedBytes, {});
			}

			const contentHash = await this.knowledgeFileService.hashUploadedFileForTelemetry(file);
			const stored = await this.storeFile({
				user,
				projectId,
				collectionId,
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

		const file = await this.fileRepository.findByIdAndCollectionId({ fileId, collectionId }, {});
		if (!file) {
			return;
		}

		await this.fileRepository.deleteByIdAndCollectionId({ fileId, collectionId }, {});
		await this.deleteBlob(file, { collectionId, fileId: file.id });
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
		existingFiles: KnowledgeFile[];
		files: Pick<KnowledgeUpload, 'originalname' | 'size'>[];
	}) {
		this.assertWithinCollectionLimit(batch);
		this.assertUniqueNames(batch);
	}

	/** The limit of the total size of a collection is the limit of the knowledge base of an agent. */
	private assertWithinCollectionLimit({
		existingFiles,
		files,
	}: {
		existingFiles: KnowledgeFile[];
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
		existingFiles,
		files,
	}: {
		existingFiles: KnowledgeFile[];
		files: Pick<KnowledgeUpload, 'originalname'>[];
	}) {
		const contentFileNames = new Set(
			existingFiles.map((file) => toKnowledgeContentFileName(file.name)),
		);

		for (const file of files) {
			const contentFileName = toKnowledgeContentFileName(file.originalname);
			if (contentFileNames.has(contentFileName)) {
				throw this.duplicateFileNameError(file.originalname);
			}
			contentFileNames.add(contentFileName);
		}
	}

	/**
	 * Stores the bytes of the file, then its row. The row goes in only while the
	 * project is not being deleted, so a project delete never misses a file.
	 * The row of the replaced file goes in the same transaction, because the unique
	 * index refuses the new row while the old one has the same name. Its bytes go
	 * after the commit, so a failed replace keeps the old file readable.
	 */
	private async storeFile({
		user,
		projectId,
		collectionId,
		file,
		replacedFile,
	}: {
		user: User;
		projectId: string;
		collectionId: string;
		file: KnowledgeUpload;
		replacedFile?: KnowledgeFile;
	}): Promise<KnowledgeFile> {
		const fileId = generateNanoId();
		const content = await file.readContent();

		const storageReference = await this.fileStore.write({ collectionId, fileId }, content, {
			fileName: toKnowledgeContentFileName(file.originalname),
			mimeType: file.mimetype,
		});

		let stored: KnowledgeFile;
		try {
			stored = await this.projectDeletionRepository.withWritableProject(
				projectId,
				async (ctx) => {
					// The fence covers only this project. A move that commits after the check
					// in `uploadFiles` would put the file in a project that this upload did not fence.
					if (
						!(await this.collectionRepository.lockSharedInProject(collectionId, projectId, ctx))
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
						collectionFiles.some(
							({ name }) => tryKnowledgeContentFileName(name) === contentFileName,
						)
					) {
						throw this.duplicateFileNameError(file.originalname);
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
							createdById: user.id,
						},
						ctx,
					);
				},
				{},
			);
		} catch (error) {
			await this.deleteBlob(storageReference, { collectionId, fileId });
			// The unique index decides when two uploads with the same name run together.
			if (isUniqueConstraintError(error)) {
				throw this.duplicateFileNameError(file.originalname);
			}
			throw error;
		}

		if (replacedFile) {
			await this.deleteBlob(replacedFile, { collectionId, fileId: replacedFile.id });
		}
		return stored;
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

	private duplicateFileNameError(fileName: string): KnowledgeUploadError {
		return new KnowledgeUploadError(
			`A knowledge file named "${fileName}" already exists in this collection`,
			'duplicate_name',
		);
	}
}
