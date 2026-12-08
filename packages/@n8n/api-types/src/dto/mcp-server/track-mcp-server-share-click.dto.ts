import {
	mcpServerShareClickClientSchema,
	mcpServerShareClickMethodSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export class TrackMcpServerShareClickDto extends Z.class(
	{
		client: mcpServerShareClickClientSchema,
		method: mcpServerShareClickMethodSchema,
	},
	{ strict: true },
) {}
