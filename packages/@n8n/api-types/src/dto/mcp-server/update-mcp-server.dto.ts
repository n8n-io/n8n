import {
	mcpServerDescriptionSchema,
	mcpServerEventDefinitionSchema,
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
		/** Replace all events. Omit the ID for a new event. Requires `draftVersionId`. */
		events: mcpServerEventDefinitionSchema
			.partial({ id: true })
			.strict()
			.array()
			.max(50)
			.refine(
				(events) => new Set(events.map(({ name }) => name)).size === events.length,
				'Event names must be unique.',
			)
			.optional(),
		/** The draft version id that the client last saw. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}
