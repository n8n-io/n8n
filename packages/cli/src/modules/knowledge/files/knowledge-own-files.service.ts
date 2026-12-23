import type {
	AgentFileDto,
	KnowledgeCollectionFileDto,
	KnowledgeFileContentDto,
} from '@n8n/api-types';
import { TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';

import { KnowledgeCollectionCatalogService } from '../collections/knowledge-collection-catalog.service';
import { KnowledgeCollectionFileService } from '../collections/knowledge-collection-file.service';
import type { KnowledgeCollection } from '../entities';
import { KnowledgeAvailabilityService } from '../knowledge-availability.service';
import type { KnowledgeConsumerScope } from '../knowledge-consumer-scope';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';
import { KnowledgeFileRepository } from '../repositories/knowledge-file.repository';
import { KnowledgeFileCleanupService } from './knowledge-file-cleanup.service';
import {
	KnowledgeFileService,
	type KnowledgeFileUploadResult,
	type KnowledgeWriteRunner,
} from './knowledge-file.service';
import { separateDatabaseContent } from './knowledge-file-store';
import { KnowledgeOwnFileReaderService } from './knowledge-own-file-reader.service';
import { KnowledgeStorageUsageService } from './knowledge-storage-usage.service';
import { cleanupUploadedTempFiles } from './knowledge-upload.middleware';
import { toKnowledgeCollectionFileDto } from './storage-naming';

/** The agent of an upload, as the first upload needs it to create the private collection. */
export interface KnowledgeOwnFilesUploader {
	/** The id of the service account of the agent. */
	identityId: string;
	agentName: string;
	/** The user who uploads. */
	createdById: string | null;
}

/** The own files of one agent. The caller checks access to the agent. */
export interface KnowledgeOwnFiles {
	list(): Promise<AgentFileDto[]>;
	/** Removes the multer temp files it was given, also when the upload is rejected. */
	upload(
		files: Express.Multer.File[],
		uploader: KnowledgeOwnFilesUploader,
		writeFence: KnowledgeWriteRunner,
	): Promise<KnowledgeFileUploadResult[]>;
	readContent(fileId: string): Promise<KnowledgeFileContentDto>;
	/** Returns false when the agent has no file with this id, so nothing was deleted. */
	delete(fileId: string, writeFence: KnowledgeWriteRunner): Promise<boolean>;
}

/**
 * Selects where the own files of an agent are. The collections flag selects only
 * where a new file goes: the private collection of the agent with collections on,
 * the `agent_files` table with collections off. List, read and delete always use
 * both places, so a change of the flag hides no file. Callers do not read the
 * collections flag themselves.
 * Retrieval reads the own files through `KnowledgeOwnFileReaderService`.
 */
@Service()
export class KnowledgeOwnFilesService {
	constructor(
		private readonly availabilityService: KnowledgeAvailabilityService,
		private readonly knowledgeFileService: KnowledgeFileService,
		private readonly catalogService: KnowledgeCollectionCatalogService,
		private readonly collectionFileService: KnowledgeCollectionFileService,
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly collectionFileRepository: KnowledgeCollectionFileRepository,
		private readonly storageUsage: KnowledgeStorageUsageService,
		private readonly ownFileReader: KnowledgeOwnFileReaderService,
		private readonly fileRepository: KnowledgeFileRepository,
		private readonly transactions: TransactionRunner,
		private readonly fileCleanupService: KnowledgeFileCleanupService,
	) {}

	async ownFiles(scope: KnowledgeConsumerScope): Promise<KnowledgeOwnFiles> {
		const ownFiles = this.privateCollectionFiles(scope);
		if (await this.availabilityService.isCollectionsEnabled()) {
			return ownFiles;
		}

		return { ...ownFiles, upload: this.agentFiles(scope).upload };
	}

	/**
	 * Deletes the files of the agent in `agent_files` and its private collection, with
	 * the stored content. It does not read the collections flag: the flag can change,
	 * so an agent can have files in both. Call it before the agent row is deleted,
	 * because the cascade removes the file rows that tell where the content is.
	 */
	async deleteAll({ agentId }: KnowledgeConsumerScope): Promise<void> {
		const filesStoredOutsideDatabase = await this.transactions.run({}, async (ctx) => {
			const agentFiles = await this.fileRepository.findByAgentId(agentId, ctx);

			// The lock makes an upload to the private collection wait, so the read below finds its file.
			const collection = await this.collectionRepository.findPrivateByAgentId(agentId, ctx);
			const isCollectionLocked = collection
				? await this.collectionRepository.lockInProject(
						collection.id,
						collection.projectId,
						'agent',
						ctx,
					)
				: false;
			const canDeleteCollection = collection !== null && isCollectionLocked;
			const collectionFiles = canDeleteCollection
				? await this.collectionFileRepository.findStorageReferencesByCollectionId(
						collection.id,
						ctx,
					)
				: [];

			const { databaseKeys, filesStoredOutsideDatabase } = separateDatabaseContent([
				...agentFiles,
				...collectionFiles,
			]);
			await this.collectionFileRepository.deleteDatabaseContent(databaseKeys, ctx);
			await this.fileRepository.deleteByAgentId(agentId, ctx);
			if (canDeleteCollection) {
				await this.collectionRepository.deletePrivateCollection(collection.id, ctx);
			}

			return filesStoredOutsideDatabase;
		});

		await this.fileCleanupService.deleteStoredFiles(filesStoredOutsideDatabase, { agentId });
	}

	private agentFiles(scope: KnowledgeConsumerScope): KnowledgeOwnFiles {
		return {
			list: async () => await this.knowledgeFileService.listFiles(scope),
			upload: async (files, _uploader, writeFence) =>
				await this.knowledgeFileService.uploadFiles(scope, files, writeFence),
			readContent: async (fileId) => {
				const content = await this.knowledgeFileService.readFileContent(scope, fileId);
				if (!content) {
					throw new NotFoundError('Knowledge file not found');
				}

				return content;
			},
			delete: async (fileId, writeFence) =>
				await this.knowledgeFileService.deleteFile(scope, fileId, writeFence),
		};
	}

	/**
	 * The first upload creates the private collection. An upload or a delete
	 * refreshes the sandbox mirror as for `agent_files`. Until the files in
	 * `agent_files` move to the private collection, this also reads them, and they
	 * count for the upload checks. Remove `agentFiles` here after the move.
	 */
	private privateCollectionFiles(scope: KnowledgeConsumerScope): KnowledgeOwnFiles {
		const { agentId } = scope;
		const agentFiles = this.agentFiles(scope);
		const findCollection = async () =>
			await this.collectionRepository.findPrivateByAgentId(agentId, {});

		return {
			// The files in `agent_files` are older, so they come first.
			list: async () => {
				const collection = await findCollection();
				const files = collection
					? await this.collectionFileRepository.findByCollectionId(collection.id, {})
					: [];
				return [
					...(await agentFiles.list()),
					...files.map((file) => toAgentFileDto(toKnowledgeCollectionFileDto(file), agentId)),
				];
			},
			upload: async (files, { identityId, agentName, createdById }, writeFence) => {
				// Not in the transaction of the file rows: a failed upload leaves an empty collection.
				let collection: KnowledgeCollection;
				let existingAgentFiles: AgentFileDto[];
				try {
					await this.storageUsage.assertAgentHasRoomForFiles(
						agentId,
						files.reduce((total, file) => total + file.size, 0),
						{},
					);
					existingAgentFiles = await agentFiles.list();
					collection = await this.catalogService.getOrCreatePrivateAgentCollection({
						agentId,
						agentName,
						identityId,
						createdById,
					});
				} catch (error) {
					await cleanupUploadedTempFiles(files);
					throw error;
				}
				const results = await this.collectionFileService.uploadPrivateFiles(collection, files, {
					createdById,
					writeFence,
					agentFiles: existingAgentFiles.map(({ fileName, fileSizeBytes }) => ({
						name: fileName,
						fileSizeBytes,
					})),
				});
				this.knowledgeFileService.scheduleMirrorSync(scope, writeFence);
				return results.map(({ file, contentHash }) => ({
					file: toAgentFileDto(file, agentId),
					contentHash,
				}));
			},
			readContent: async (fileId) => {
				const collection = await findCollection();
				if (collection) {
					try {
						return await this.collectionFileService.readPrivateFileContent(collection, fileId);
					} catch (error) {
						if (!(error instanceof NotFoundError)) {
							throw error;
						}
					}
				}

				return await agentFiles.readContent(fileId);
			},
			// The fence of the agent guards only the mirror refresh. A collection delete
			// removes the row without a fence, as on the collection routes.
			delete: async (fileId, writeFence) => {
				const collection = await findCollection();
				if (
					!collection ||
					!(await this.collectionFileService.deletePrivateFile(collection, fileId))
				) {
					return await agentFiles.delete(fileId, writeFence);
				}

				await this.knowledgeFileService.refreshMirrorAfterDelete(
					scope,
					await this.ownFileReader.hasFiles(scope.agentId),
					writeFence,
				);
				return true;
			},
		};
	}
}

/** The agent routes show a file of the private collection as a file of the agent. */
function toAgentFileDto(file: KnowledgeCollectionFileDto, agentId: string): AgentFileDto {
	return {
		id: file.id,
		agentId,
		fileName: file.fileName,
		mimeType: file.mimeType,
		fileSizeBytes: file.fileSizeBytes,
		createdAt: file.createdAt,
	};
}
