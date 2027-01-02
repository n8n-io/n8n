import { mcpServerDraftVersionIdSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

/** The query of a write without a body, such as a tool delete. */
export class McpServerDraftVersionQueryDto extends Z.class(
	{
		/** The draft version id that the client last saw. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}
