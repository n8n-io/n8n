import { z } from 'zod';

import { mcpServerDraftVersionIdSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class McpServerHistoryQueryDto extends Z.class({
	offset: z.coerce.number().int().nonnegative().prefault(0),
}) {}

export class RestoreMcpServerVersionDto extends Z.class(
	{ draftVersionId: mcpServerDraftVersionIdSchema },
	{ strict: true },
) {}
