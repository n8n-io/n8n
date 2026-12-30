import { n8nIdSchema } from '../../schemas/id.schema';
import {
	mcpServerToolDescriptionSchema,
	mcpServerToolDraftSourceSchema,
	mcpServerToolNameSchema,
	mcpServerDraftVersionIdSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerAgentToolDto extends Z.class(
	{
		agentId: n8nIdSchema,
		toolName: mcpServerToolNameSchema.optional(),
		description: mcpServerToolDescriptionSchema.optional(),
		draftSource: mcpServerToolDraftSourceSchema.optional(),
		/** The draft version id that the client last saw. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}
