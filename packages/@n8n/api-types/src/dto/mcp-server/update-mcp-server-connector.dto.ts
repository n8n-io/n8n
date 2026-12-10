import { mcpServerConnectorSchema } from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

/** The connection and the tools of a connector. Its name stays, because its tools start with it. */
export class UpdateMcpServerConnectorDto extends Z.class(
	{ connector: mcpServerConnectorSchema.omit({ name: true }) },
	{ strict: true },
) {}
