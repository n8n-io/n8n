import { mcpServerSchema, type McpServerEventLogEntry } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';

@Service()
export class McpServerEventOccurrencesService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly events: McpServerEventRepository,
	) {}

	async list(projectId: string, serverId: string): Promise<McpServerEventLogEntry[]> {
		if (!mcpServerSchema.shape.id.safeParse(serverId).success) throw new McpServerNotFoundError();
		const server = await this.servers.findInProject(projectId, serverId);
		if (!server) throw new McpServerNotFoundError();
		return await this.events.recent(server.id);
	}
}
