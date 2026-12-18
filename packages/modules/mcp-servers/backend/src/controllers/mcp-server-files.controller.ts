import { MCP_SERVER_ACTION_SCOPES } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Delete, Get, Post, ProjectScope, RestController } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { RequestHandler } from 'express';

import { McpServerFilePort } from '../ports/file.port';
import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerFilesService } from '../services/mcp-server-files.service';

type FilesRequest = AuthenticatedRequest<{ projectId: string; serverId: string }>;
type FileRequest = AuthenticatedRequest<{ projectId: string; serverId: string; fileId: string }>;

/** The adapter reads the upload. It resolves on each request, after the module set the port. */
const readUpload: RequestHandler = (req, res, next) => {
	void Container.get(McpServerFilePort).uploadMiddleware()(req, res, next);
};

/** The files that a server serves to AI clients. A change needs `update`, a read needs `read`. */
@RestController('/projects/:projectId/mcp-servers/:serverId/files')
export class McpServerFilesController {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly files: McpServerFilesService,
	) {}

	@Get('/')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.listFiles)
	async list(req: FilesRequest) {
		await this.gate.assertEnabled();
		return await this.files.list(req.params.projectId, req.params.serverId);
	}

	@Post('/', { middlewares: [readUpload] })
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.uploadFiles)
	async upload(req: FilesRequest) {
		try {
			await this.gate.assertEnabled();
			return await this.files.upload(req.params.projectId, req.params.serverId, req.user.id, req);
		} catch (error) {
			// The middleware wrote the files before the checks. A refused upload removes them.
			await this.files.discardUpload(req);
			throw error;
		}
	}

	@Get('/:fileId/content')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.readFile)
	async read(req: FileRequest) {
		await this.gate.assertEnabled();
		const { file, content, truncated } = await this.files.read(
			req.params.projectId,
			req.params.serverId,
			req.params.fileId,
		);
		return { file, content, truncated };
	}

	@Delete('/:fileId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.deleteFile)
	async delete(req: FileRequest) {
		await this.gate.assertEnabled();
		await this.files.delete(req.params.projectId, req.params.serverId, req.params.fileId);
		return { success: true };
	}
}
