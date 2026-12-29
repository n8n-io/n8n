import type { McpServerFileDto } from '@n8n/api-types';
import {
	McpServerFilePort,
	type McpServerFileContent,
	type McpServerFileRef,
} from '@n8n/backend-module-mcp-servers';
import { Logger } from '@n8n/backend-common';
import { MCP_ATTR, traceMcpStep } from '@n8n/backend-services/observability';
import { Container, Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import type { Request, RequestHandler } from 'express';

import { KnowledgeAvailabilityService } from '@/modules/knowledge/knowledge-availability.service';

/** The multipart field of the files, as on the agent and collection upload routes. */
const FILES_FIELD = 'files';

type UploadRequest = Request & { files?: Express.Multer.File[]; fileUploadError?: Error };

/**
 * The files of custom MCP servers, stored by the knowledge module. A server reads the stored
 * text, so it needs no sandbox.
 *
 * The knowledge module can be off (`N8N_DISABLED_MODULES=knowledge`). Then its entities are not
 * registered, so this adapter loads its services lazily and reports that files are not available.
 */
@Service()
export class FileAdapter extends McpServerFilePort {
	constructor(
		private readonly knowledgeAvailability: KnowledgeAvailabilityService,
		private readonly logger: Logger,
	) {
		super();
	}

	isAvailable(): boolean {
		return this.knowledgeAvailability.isModuleActive();
	}

	uploadMiddleware(): RequestHandler {
		return (req, res, next) => {
			// Without the knowledge module, the route refuses the upload, so nothing is read.
			if (!this.isAvailable()) {
				next();
				return;
			}
			void import('@/modules/knowledge/files/knowledge-upload.middleware.js')
				.then(({ KnowledgeUploadMiddleware }) => {
					void Container.get(KnowledgeUploadMiddleware).array(FILES_FIELD)(req, res, next);
				})
				.catch(next);
		};
	}

	async discardUpload(req: Request): Promise<void> {
		const { files = [] } = req as UploadRequest;
		if (files.length === 0) return;
		const { cleanupUploadedTempFiles } = await import(
			'@/modules/knowledge/files/knowledge-upload.middleware.js'
		);
		await cleanupUploadedTempFiles(files);
	}

	async upload(
		ref: McpServerFileRef & { userId: string },
		req: Request,
	): Promise<McpServerFileDto[]> {
		const { files = [], fileUploadError } = req as UploadRequest;
		const [{ default: multer }, uploadModule] = await Promise.all([
			import('multer'),
			import('@/modules/knowledge/files/knowledge-upload.middleware.js'),
		]);
		try {
			if (fileUploadError) {
				if (fileUploadError instanceof multer.MulterError) {
					const description = Container.get(
						uploadModule.KnowledgeUploadMiddleware,
					).describeMulterError(fileUploadError);
					throw new BadRequestError(`File upload error: ${description}`);
				}
				throw fileUploadError;
			}
			if (files.length === 0) throw new BadRequestError('No files uploaded');
			return await (await this.service()).uploadFiles({ ...ref, files });
		} catch (error) {
			// Multer wrote temp files before the route ran. The service removes them when it runs.
			await uploadModule.cleanupUploadedTempFiles(files);
			throw error;
		}
	}

	async countByServers(serverIds: string[]): Promise<Map<string, number>> {
		if (!this.isAvailable() || serverIds.length === 0) return new Map();
		return await (await this.service()).countFiles(serverIds);
	}

	async list(ref: McpServerFileRef): Promise<McpServerFileDto[]> {
		if (!this.isAvailable()) return [];
		return await traceMcpStep(
			{
				name: 'file list',
				attributes: { [MCP_ATTR.FILE_OPERATION]: 'list' },
				resultAttributes: (files) => ({ [MCP_ATTR.FILE_COUNT]: files.length }),
			},
			async () => await (await this.service()).listFiles(ref),
		);
	}

	async read(ref: McpServerFileRef & { fileId: string }): Promise<McpServerFileContent | null> {
		if (!this.isAvailable()) return null;
		return await traceMcpStep(
			{
				name: 'file read',
				attributes: { [MCP_ATTR.FILE_OPERATION]: 'read', [MCP_ATTR.FILE_ID]: ref.fileId },
				resultAttributes: (read) =>
					read
						? {
								[MCP_ATTR.FILE_TEXT_SIZE]: Buffer.byteLength(read.content),
								[MCP_ATTR.FILE_TRUNCATED]: read.truncated,
							}
						: {},
			},
			async () => await (await this.service()).readFile(ref),
		);
	}

	async delete(ref: McpServerFileRef & { fileId: string }): Promise<boolean> {
		if (!this.isAvailable()) return false;
		return await (await this.service()).deleteFile(ref);
	}

	async deleteAll(ref: McpServerFileRef): Promise<void> {
		if (!this.isAvailable()) return;
		try {
			await (await this.service()).deleteAll(ref);
		} catch (error) {
			// The server is already deleted. Its files stay hidden, and the project delete removes them.
			this.logger.warn('Failed to delete the files of a custom MCP server', {
				serverId: ref.serverId,
				error,
			});
		}
	}

	private async service() {
		const { KnowledgeMcpServerFileService } = await import(
			'@/modules/knowledge/mcp-server-files/knowledge-mcp-server-file.service.js'
		);
		return Container.get(KnowledgeMcpServerFileService);
	}
}
