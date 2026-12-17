import { MCP_SERVER_ACTION_SCOPES } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, ProjectScope, RestController } from '@n8n/decorators';

import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerEventOccurrencesService } from '../services/mcp-server-event-occurrences.service';

type ServerRequest = AuthenticatedRequest<{ projectId: string; serverId: string }>;

@RestController('/projects/:projectId/mcp-servers/:serverId')
export class McpServerEventOccurrencesController {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly occurrences: McpServerEventOccurrencesService,
	) {}

	@Get('/event-occurrences')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.listEventOccurrences)
	async list(req: ServerRequest) {
		await this.gate.assertEnabled();
		return await this.occurrences.list(req.params.projectId, req.params.serverId);
	}
}
