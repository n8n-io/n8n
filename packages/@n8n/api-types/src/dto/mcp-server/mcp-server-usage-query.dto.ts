import { z } from 'zod';

import { mcpServerUsageKindSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

/** One workflow, agent, or skill, to find the servers that use it. */
export class McpServerUsageQueryDto extends Z.class({
	kind: mcpServerUsageKindSchema,
	targetId: z.string().min(1).max(36),
}) {}
