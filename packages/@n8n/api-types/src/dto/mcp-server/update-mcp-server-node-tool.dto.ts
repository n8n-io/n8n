import { mcpServerNodeToolSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class UpdateMcpServerNodeToolDto extends Z.class(
	{ node: mcpServerNodeToolSchema },
	{ strict: true },
) {}
