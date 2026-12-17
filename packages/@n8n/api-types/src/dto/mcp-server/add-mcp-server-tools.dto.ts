import { z } from 'zod';

import { n8nIdSchema } from '../../schemas/id.schema';
import {
	mcpServerToolDescriptionSchema,
	mcpServerToolDraftSourceSchema,
	mcpServerToolInputDescriptionSchema,
	mcpServerToolNameSchema,
	mcpServerDraftVersionIdSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerToolsDto extends Z.class(
	{
		workflowIds: z.array(n8nIdSchema).min(1).max(100),
		toolName: mcpServerToolNameSchema.optional(),
		description: mcpServerToolDescriptionSchema.optional(),
		draftSource: mcpServerToolDraftSourceSchema.optional(),
		/** The description of each trigger input, by input name, from the draft of the add step. */
		inputDescriptions: z.record(z.string(), mcpServerToolInputDescriptionSchema).optional(),
		/** The draft version id that the client last saw. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}
