import { n8nIdSchema } from '../../schemas/id.schema';
import { mcpServerUsageKindSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

/** One workflow, agent, or skill, to find the servers that use it. */
export class McpServerUsageQueryDto extends Z.class({
	kind: mcpServerUsageKindSchema,
	targetId: n8nIdSchema,
}) {}
