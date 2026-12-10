import type {
	KnowledgeCollectionFileDto,
	KnowledgeCollectionFileListResponse,
	KnowledgeFileContentDto,
} from '@n8n/api-types';
import { TelemetryProxy } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';
import { Delete, Get, Param, Post, ProjectScope, RestController } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { Response } from 'express';
import multer from 'multer';

import { KnowledgeUploadError } from '../files/knowledge-upload.error';
import {
	KnowledgeUploadMiddleware,
	cleanupUploadedTempFiles,
	multerFailureReason,
} from '../files/knowledge-upload.middleware';
import {
	KnowledgeCollectionFileService,
	type KnowledgeCollectionFileUploadResult,
} from './knowledge-collection-file.service';

const knowledgeUploadMiddleware = Container.get(KnowledgeUploadMiddleware);
const KNOWLEDGE_FILES_FIELD = 'files';

/**
 * Collections have no scopes of their own yet, so the agent scopes of the
 * project in the URL decide. To be changed when collections have their own scopes.
 *
 * The scope check of each route runs before multer, so a user who cannot
 * change the collections of the project writes no file to the disk.
 */
@RestController('/projects/:projectId/knowledge/collections')
export class KnowledgeCollectionFilesController {
	constructor(
		private readonly fileService: KnowledgeCollectionFileService,
		private readonly telemetry: TelemetryProxy,
	) {}

	@Get('/:collectionId/files')
	@ProjectScope('agent:read')
	async listFiles(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
	): Promise<KnowledgeCollectionFileListResponse> {
		return await this.fileService.listFiles(req.user, { projectId, collectionId });
	}

	@Post('/:collectionId/files', {
		middlewares: [knowledgeUploadMiddleware.array(KNOWLEDGE_FILES_FIELD)],
	})
	@ProjectScope('agent:update')
	async uploadFiles(
		req: AuthenticatedRequest<{ projectId: string }> & {
			files?: Express.Multer.File[];
			fileUploadError?: Error;
		},
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
	): Promise<KnowledgeCollectionFileDto[]> {
		const files = req.files ?? [];
		try {
			if (req.fileUploadError) {
				const error = req.fileUploadError;
				if (error instanceof multer.MulterError) {
					const message = `File upload error: ${knowledgeUploadMiddleware.describeMulterError(error)}`;
					const reason = multerFailureReason(error, KNOWLEDGE_FILES_FIELD);
					throw reason ? new KnowledgeUploadError(message, reason) : new BadRequestError(message);
				}
				throw error;
			}

			if (files.length === 0) {
				throw new BadRequestError('No files uploaded');
			}

			const uploadedFiles = await this.fileService.uploadFiles({
				user: req.user,
				projectId,
				collectionId,
				files,
			});
			this.trackUploadedFiles(req.user.id, projectId, collectionId, uploadedFiles);
			return uploadedFiles.map(({ file }) => file);
		} catch (error) {
			// Multer wrote temp files to disk before this handler ran. The service
			// removes them when it runs, but the early bail-outs return first.
			await cleanupUploadedTempFiles(files);
			this.trackUploadFailed(req.user.id, projectId, collectionId, files.length, error);
			throw error;
		}
	}

	@Get('/:collectionId/files/:fileId/content')
	@ProjectScope('agent:read')
	async getFileContent(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
		@Param('fileId') fileId: string,
	): Promise<KnowledgeFileContentDto> {
		return await this.fileService.readFileContent({
			user: req.user,
			projectId,
			collectionId,
			fileId,
		});
	}

	@Delete('/:collectionId/files/:fileId')
	@ProjectScope('agent:update')
	async deleteFile(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('collectionId') collectionId: string,
		@Param('fileId') fileId: string,
	): Promise<{ success: true }> {
		await this.fileService.deleteFile({ user: req.user, projectId, collectionId, fileId });
		return { success: true };
	}

	private trackUploadedFiles(
		userId: string,
		projectId: string,
		collectionId: string,
		uploadedFiles: KnowledgeCollectionFileUploadResult[],
	) {
		const files = uploadedFiles.map(({ file, contentHash }) => ({
			...(contentHash === undefined ? {} : { content_hash: contentHash }),
			mime_type: file.mimeType,
			size_bytes: file.fileSizeBytes,
		}));

		this.telemetry.track(TELEMETRY_EVENT.AGENTS.USER_UPLOADED_KNOWLEDGE_COLLECTION_FILES, {
			collection_id: collectionId,
			project_id: projectId,
			user_id: userId,
			file_count: files.length,
			total_bytes: files.reduce((sum, file) => sum + file.size_bytes, 0),
			files,
		});
	}

	private trackUploadFailed(
		userId: string,
		projectId: string,
		collectionId: string,
		fileCount: number,
		error: unknown,
	) {
		// A missing collection or a missing permission is not a rejected upload.
		if (error instanceof NotFoundError || error instanceof ForbiddenError) {
			return;
		}

		this.telemetry.track(TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD, {
			stage: 'server',
			collection_id: collectionId,
			project_id: projectId,
			user_id: userId,
			file_count: fileCount,
			reason: error instanceof KnowledgeUploadError ? error.reason : 'unknown',
		});
	}
}
