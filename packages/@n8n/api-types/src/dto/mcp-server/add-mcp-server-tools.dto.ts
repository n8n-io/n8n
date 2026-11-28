import { z } from 'zod';

import { n8nIdSchema } from '../../schemas/id.schema';
import {
	mcpServerToolDescriptionSchema,
	mcpServerToolDraftSourceSchema,
	mcpServerToolNameSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerToolsDto extends Z.class(
	{
		workflowIds: z.array(n8nIdSchema).min(1).max(100),
		toolName: mcpServerToolNameSchema.optional(),
		description: mcpServerToolDescriptionSchema.optional(),
		draftSource: mcpServerToolDraftSourceSchema.optional(),
	},
	{ strict: true },
) {}
