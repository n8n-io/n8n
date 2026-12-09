import { mcpServerNodeToolSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerNodeToolDto extends Z.class(
	{ node: mcpServerNodeToolSchema },
	{ strict: true },
) {}
