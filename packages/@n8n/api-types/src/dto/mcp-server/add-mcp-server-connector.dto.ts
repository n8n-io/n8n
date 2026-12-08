import { mcpServerConnectorSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class AddMcpServerConnectorDto extends Z.class(
	{ connector: mcpServerConnectorSchema },
	{ strict: true },
) {}
