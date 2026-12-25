import { McpServerUsageQueryDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, Query, RestController } from '@n8n/decorators';

import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServersService } from '../services/mcp-servers.service';

/** The servers of all projects, for the "MCP" tab on Overview. */
@RestController('/mcp-servers')
export class McpServersListController {
	constructor(
		private readonly service: McpServersService,
		private readonly gate: CustomMcpServersGate,
	) {}

	@Get('/')
	// The route has no project id, so the service checks `mcpServer:list` in each project.
	async list(req: AuthenticatedRequest) {
		await this.gate.assertEnabled();
		return await this.service.listForUser(req.user);
	}

	/**
	 * The servers that use one workflow, agent, or skill, for the warning before an archive or a
	 * delete.
	 */
	@Get('/used-by')
	// The route has no project id, so the service names only the servers that the user can read.
	async usedBy(req: AuthenticatedRequest, _res: unknown, @Query query: McpServerUsageQueryDto) {
		await this.gate.assertEnabled();
		return await this.service.listUsing(req.user, query.kind, query.targetId);
	}
}
