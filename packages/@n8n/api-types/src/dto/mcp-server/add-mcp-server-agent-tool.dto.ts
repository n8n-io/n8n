import { n8nIdSchema } from '../../schemas/id.schema';
import {
	mcpServerToolDescriptionSchema,
	mcpServerToolDraftSourceSchema,
	mcpServerToolNameSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerAgentToolDto extends Z.class(
	{
		agentId: n8nIdSchema,
		toolName: mcpServerToolNameSchema.optional(),
		description: mcpServerToolDescriptionSchema.optional(),
		draftSource: mcpServerToolDraftSourceSchema.optional(),
	},
	{ strict: true },
) {}
