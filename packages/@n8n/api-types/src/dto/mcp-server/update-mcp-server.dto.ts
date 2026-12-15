import {
	mcpServerDescriptionSchema,
	mcpServerNameSchema,
	mcpServerSlugSchema,
	mcpServerDraftVersionIdSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class UpdateMcpServerDto extends Z.class(
	{
		name: mcpServerNameSchema.optional(),
		description: mcpServerDescriptionSchema.optional(),
		slug: mcpServerSlugSchema.optional(),
		expectedSlug: mcpServerSlugSchema.optional(),
		/** The draft version id that the client last saw. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}
