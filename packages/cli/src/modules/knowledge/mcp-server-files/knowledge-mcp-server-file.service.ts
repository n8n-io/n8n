import {
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
	type KnowledgeFileContentDto,
	type McpServerFileDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { isUniqueConstraintError } from '@n8n/db';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import { formatMbOrGb } from '@n8n/utils/number/bytes';

import type { KnowledgeMcpServerFile } from '../entities';
import { KnowledgeFileCleanupService } from '../files/knowledge-file-cleanup.service';
import { KnowledgeFileStore, separateDatabaseContent } from '../files/knowledge-file-store';
import { KnowledgeFileService } from '../files/knowledge-file.service';
import { KnowledgeUploadError } from '../files/knowledge-upload.error';
import { cleanupUploadedTempFiles } from '../files/knowledge-upload.middleware';
import { toKnowledgeContentFileName } from '../files/storage-naming';
import { KnowledgeConfig } from '../knowledge.config';
import { KnowledgeCollectionFileRepository } from '../repositories/knowledge-collection-file.repository';
import { KnowledgeMcpServerFileRepository } from '../repositories/knowledge-mcp-server-file.repository';
import { KnowledgeProjectDeletionRepository } from '../repositories/knowledge-project-deletion.repository';

/** The largest file: the size limit of a knowledge base. It also fits the `int` size column. */
const MAX_FILE_SIZE_BYTES = MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES;

/** The server of a call. The caller checks that the user can see or change the server. */
export interface KnowledgeMcpServerRef {
	projectId: string;
	serverId: string;
}

export function toMcpServerFileDto(file: KnowledgeMcpServerFile): McpServerFileDto {
	return {
		id: file.id,
		fileName: file.name,
		mimeType: file.mimeType,
		fileSizeBytes: file.fileSizeBytes,
		createdAt: file.createdAt.toISOString(),
	};
}

/**
 * Upload, listing, reading and deletion of the files of a custom MCP server. A server
 * reads the stored text and needs no sandbox. This module does not check the server or
 * the user: the mcp-servers module does, before it calls.
 */
@Service()
export class KnowledgeMcpServerFileService {
	private readonly logger: Logger;

	constructor(
		private readonly fileRepository: KnowledgeMcpServerFileRepository,
		private readonly collectionFileRepository: KnowledgeCollectionFileRepository,
		private readonly fileStore: KnowledgeFileStore,
		private readonly knowledgeFileService: KnowledgeFileService,
		private readonly fileCleanupService: KnowledgeFileCleanupService,
		private readonly config: KnowledgeConfig,
		private readonly projectDeletionRepository: KnowledgeProjectDeletionRepository,
		logger: Logger,
	) {
		this.logger = logger.scoped('knowledge');
	}

	async listFiles({ serverId }: KnowledgeMcpServerRef): Promise<McpServerFileDto[]> {
		const files = await this.fileRepository.findByServerId(serverId, {});
		return files.map(toMcpServerFileDto);
	}

	/** The number of files of each server, for the server list. A server without files is not in the map. */
	async countFiles(serverIds: string[]): Promise<Map<string, number>> {
		return await this.fileRepository.countByServerIds(serverIds, {});
	}

	/** Returns null when the server has no file with this id. */
	async readFile({
		serverId,
		fileId,
	}: KnowledgeMcpServerRef & { fileId: string }): Promise<
		(KnowledgeFileContentDto & { file: McpServerFileDto }) | null
	> {
		const file = await this.fileRepository.findByIdAndServerId({ fileId, serverId }, {});
		if (!file) return null;
		const content = await this.knowledgeFileService.readStoredContent(file);
		return { ...content, file: toMcpServerFileDto(file) };
	}

	/** Removes the multer temp files it was given, also when the upload is rejected. */
	async uploadFiles({
		projectId,
		serverId,
		userId,
		files,
	}: KnowledgeMcpServerRef & {
		userId: string;
		files: Express.Multer.File[];
	}): Promise<McpServerFileDto[]> {
		try {
			this.knowledgeFileService.validateUploadMetadata(files);
			this.validateFileSizes(files);
			await this.validateUploadBatch(serverId, files);

			const stored: KnowledgeMcpServerFile[] = [];
			try {
				for (const file of files) {
					stored.push(await this.storeFile({ projectId, serverId, userId, file }));
				}
			} catch (error) {
				await this.deleteFilesAndContent(serverId, stored);
				throw error;
			}
			return stored.map(toMcpServerFileDto);
		} finally {
			await cleanupUploadedTempFiles(files);
		}
	}

	/** Returns false when the server has no file with this id, so nothing was deleted. */
	async deleteFile({
		serverId,
		fileId,
	}: KnowledgeMcpServerRef & { fileId: string }): Promise<boolean> {
		const file = await this.fileRepository.findByIdAndServerId({ fileId, serverId }, {});
		if (!file) return false;
		await this.deleteFilesAndContent(serverId, [file]);
		return true;
	}

	/**
	 * Deletes every file of the server, then the content. A server delete keeps the server row,
	 * so the database cascade never runs for it. A failed content delete only leaves unused
	 * content, so the rows go first.
	 */
	async deleteAll({ projectId, serverId }: KnowledgeMcpServerRef): Promise<void> {
		const files = await this.fileRepository.findByServerId(serverId, {});
		if (files.length === 0) return;
		await this.fileRepository.deleteByServerId(serverId, {});
		const { databaseKeys, filesStoredOutsideDatabase } = separateDatabaseContent(files);
		await this.collectionFileRepository.deleteDatabaseContent(databaseKeys, {}).catch((error) => {
			this.logger.warn('Failed to delete MCP server file content', {
				serverId,
				error: getErrorMessage(error),
			});
		});
		await this.fileCleanupService.deleteStoredFiles(filesStoredOutsideDatabase, {
			projectId,
			serverId,
		});
	}

	private validateFileSizes(files: Express.Multer.File[]) {
		for (const file of files) {
			if (file.size > MAX_FILE_SIZE_BYTES) {
				throw new KnowledgeUploadError(
					`"${file.originalname}" is too large. A file can't be larger than ${formatMbOrGb(MAX_FILE_SIZE_BYTES)}.`,
					'file_size',
				);
			}
		}
	}

	/**
	 * Rejects an upload that takes the server above the total size limit of a knowledge base,
	 * then a name that a file of the server or of the same upload has. Names are compared as
	 * stored: a PDF is stored as text, so `a.pdf` and `a.txt` cannot both be on one server.
	 */
	private async validateUploadBatch(serverId: string, files: Express.Multer.File[]) {
		const existingFiles = await this.fileRepository.findByServerId(serverId, {});
		const existingTotal = existingFiles.reduce((total, file) => total + file.fileSizeBytes, 0);
		const uploadTotal = files.reduce((total, file) => total + file.size, 0);
		if (existingTotal + uploadTotal > this.config.maxTotalSizeBytes) {
			throw new KnowledgeUploadError(
				`File limit reached. The files of a server can't be larger than ${formatMbOrGb(this.config.maxTotalSizeBytes)} in total.`,
				'total_limit',
			);
		}

		const names = new Set(existingFiles.map((file) => toKnowledgeContentFileName(file.name)));
		for (const file of files) {
			const name = toKnowledgeContentFileName(file.originalname);
			if (names.has(name)) throw this.duplicateFileNameError(file.originalname);
			names.add(name);
		}
	}

	/**
	 * Stores the bytes, then the row. The row goes in only while the project is not being
	 * deleted, so a project delete never misses a file.
	 */
	private async storeFile({
		projectId,
		serverId,
		userId,
		file,
	}: KnowledgeMcpServerRef & {
		userId: string;
		file: Express.Multer.File;
	}): Promise<KnowledgeMcpServerFile> {
		const fileId = generateNanoId();
		const content = await this.knowledgeFileService.prepareUploadContent(file);
		const storageReference = await this.fileStore.write(
			{ mcpServerId: serverId, fileId },
			content,
			{
				fileName: toKnowledgeContentFileName(file.originalname),
				mimeType: file.mimetype,
			},
		);

		try {
			return await this.projectDeletionRepository.withWritableProject(
				projectId,
				async (ctx) =>
					await this.fileRepository.saveUploadedFile(
						{
							id: fileId,
							mcpServerId: serverId,
							projectId,
							name: file.originalname,
							storedAt: storageReference.storedAt,
							storageKey: storageReference.storageKey,
							mimeType: file.mimetype,
							fileSizeBytes: file.size,
							createdById: userId,
						},
						ctx,
					),
				{},
			);
		} catch (error) {
			await this.fileStore.delete([storageReference]).catch((deleteError) => {
				this.logger.warn('Failed to delete MCP server file content', {
					serverId,
					fileId,
					error: getErrorMessage(deleteError),
				});
			});
			// The unique index decides when two uploads with the same name run together.
			if (isUniqueConstraintError(error)) throw this.duplicateFileNameError(file.originalname);
			throw error;
		}
	}

	/** Deletes the rows, then the content. A failed content delete only leaves unused content. */
	private async deleteFilesAndContent(serverId: string, files: KnowledgeMcpServerFile[]) {
		for (const file of files) {
			await this.fileRepository.deleteByIdAndServerId({ fileId: file.id, serverId }, {});
			await this.fileStore
				.delete([{ storedAt: file.storedAt, storageKey: file.storageKey }])
				.catch((error) => {
					this.logger.warn('Failed to delete MCP server file content', {
						serverId,
						fileId: file.id,
						error: getErrorMessage(error),
					});
				});
		}
	}

	private duplicateFileNameError(fileName: string): KnowledgeUploadError {
		return new KnowledgeUploadError(
			`A file named "${fileName}" already exists on this server`,
			'duplicate_name',
		);
	}
}
