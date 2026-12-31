import { mcpServerSchema, type McpServerFileDto } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { Request } from 'express';

import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerFilePort, type McpServerFileContent } from '../ports/file.port';

/**
 * The files of a server. Each call first checks that the server exists in the project of the
 * URL; the routes check the scope of the user. The knowledge module stores the files.
 */
@Service()
export class McpServerFilesService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly files: McpServerFilePort,
	) {}

	async list(projectId: string, serverId: string): Promise<McpServerFileDto[]> {
		await this.assertServer(projectId, serverId);
		return await this.files.list({ projectId, serverId });
	}

	async upload(
		projectId: string,
		serverId: string,
		userId: string,
		req: Request,
	): Promise<McpServerFileDto[]> {
		await this.assertServer(projectId, serverId);
		const uploaded = await this.files.upload({ projectId, serverId, userId }, req);
		// A server delete that ran during the upload missed these files, so they go now.
		if (!(await this.servers.findInProject(projectId, serverId))) {
			await this.files.deleteAll({ projectId, serverId });
			throw new McpServerNotFoundError();
		}
		return uploaded;
	}

	/** Removes the temp files of an upload that a check refused. */
	async discardUpload(req: Request): Promise<void> {
		await this.files.discardUpload(req);
	}

	async read(projectId: string, serverId: string, fileId: string): Promise<McpServerFileContent> {
		await this.assertServer(projectId, serverId);
		const file = await this.files.read({ projectId, serverId, fileId });
		if (!file) throw new NotFoundError('File not found');
		return file;
	}

	/** Does nothing when the server has no file with this id. */
	async delete(projectId: string, serverId: string, fileId: string): Promise<void> {
		await this.assertServer(projectId, serverId);
		await this.files.delete({ projectId, serverId, fileId });
	}

	/** Files need the knowledge module. Without it, the routes answer as for a missing server. */
	private async assertServer(projectId: string, serverId: string) {
		if (!this.files.isAvailable()) throw new NotFoundError('Files are not available');
		// An id that is not a UUID cannot exist, and Postgres refuses it in a uuid column.
		const server = mcpServerSchema.shape.id.safeParse(serverId).success
			? await this.servers.findInProject(projectId, serverId)
			: null;
		if (!server) throw new McpServerNotFoundError();
	}
}
