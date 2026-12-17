import { z } from 'zod';

import {
	MCP_SERVER_COLLECTIONS_MAX_COUNT,
	mcpServerDraftVersionIdSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerCollectionsDto extends Z.class(
	{
		/** Collection ids are at most 16 characters, as in the collection table. */
		collectionIds: z.array(z.string().min(1).max(16)).min(1).max(MCP_SERVER_COLLECTIONS_MAX_COUNT),
		draftVersionId: mcpServerDraftVersionIdSchema.optional(),
	},
	{ strict: true },
) {}
