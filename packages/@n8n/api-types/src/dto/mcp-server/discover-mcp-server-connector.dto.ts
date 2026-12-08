import { mcpServerConnectorConnectionSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class DiscoverMcpServerConnectorDto extends Z.class(
	{ connection: mcpServerConnectorConnectionSchema },
	{ strict: true },
) {}
