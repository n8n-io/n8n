import {
	mcpServerDraftVersionIdSchema,
	mcpServerNodeToolSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class UpdateMcpServerNodeToolDto extends Z.class(
	{
		node: mcpServerNodeToolSchema,
		/** The draft version id that the client last saw. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}
