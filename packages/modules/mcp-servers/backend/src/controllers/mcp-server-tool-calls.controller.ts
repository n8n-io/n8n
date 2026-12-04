import { ListMcpServerToolCallsDto, MCP_SERVER_ACTION_SCOPES } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, ProjectScope, Query, RestController } from '@n8n/decorators';

import { CustomMcpServersFlagGate } from '../services/custom-mcp-servers-flag-gate';
import { McpServerToolCallsService } from '../services/mcp-server-tool-calls.service';

type ServerRequest = AuthenticatedRequest<{ projectId: string; serverId: string }>;

/** Tool call log of a custom MCP server. */
@RestController('/projects/:projectId/mcp-servers/:serverId')
export class McpServerToolCallsController {
	constructor(
		private readonly flagGate: CustomMcpServersFlagGate,
		private readonly toolCalls: McpServerToolCallsService,
	) {}

	@Get('/tool-calls')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.listToolCalls)
	async list(req: ServerRequest, _res: unknown, @Query dto: ListMcpServerToolCallsDto) {
		await this.flagGate.assertEnabled();
		return await this.toolCalls.list(req.params.projectId, req.params.serverId, dto);
	}
}
