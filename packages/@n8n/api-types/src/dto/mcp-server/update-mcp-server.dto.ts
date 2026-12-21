import { z } from 'zod';
import {
	mcpServerAppsSchema,
	mcpServerDescriptionSchema,
	mcpServerNameSchema,
	mcpServerPreviewAccessSchema,
	mcpServerSlugSchema,
	mcpServerDraftVersionIdSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class UpdateMcpServerDto extends Z.class(
	{
		apps: mcpServerAppsSchema.optional(),
		name: mcpServerNameSchema.optional(),
		description: mcpServerDescriptionSchema.optional(),
		slug: mcpServerSlugSchema.optional(),
		expectedSlug: mcpServerSlugSchema.optional(),
		/** The draft version id that the client last saw. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}

export class PreviewMcpServerAppDto extends Z.class(
	{
		draftVersionId: mcpServerDraftVersionIdSchema,
		appId: mcpServerSlugSchema,
		toolId: z.guid(),
		arguments: z.record(z.string(), z.unknown()),
	},
	{ strict: true },
) {}

/** Server settings apply immediately, without a draft save. */
export class UpdateMcpServerSettingsDto extends Z.class(
	{ previewAccess: mcpServerPreviewAccessSchema },
	{ strict: true },
) {}
