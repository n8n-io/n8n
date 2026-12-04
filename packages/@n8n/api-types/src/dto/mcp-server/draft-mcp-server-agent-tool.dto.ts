import { z } from 'zod';

import { n8nIdSchema } from '../../schemas/id.schema';
import {
	MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_TOOL_NAME_MAX_LENGTH,
	mcpServerToolDraftFieldSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class DraftMcpServerAgentToolDto extends Z.class(
	{
		agentId: n8nIdSchema,
		field: mcpServerToolDraftFieldSchema.exclude(['inputDescription']).optional(),
		current: z
			.object({
				toolName: z.string().max(MCP_SERVER_TOOL_NAME_MAX_LENGTH),
				description: z.string().max(MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH),
			})
			.strict()
			.optional(),
	},
	{ strict: true },
) {}
