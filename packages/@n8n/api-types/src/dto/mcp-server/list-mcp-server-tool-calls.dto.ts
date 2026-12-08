import { z } from 'zod';

import {
	MCP_SERVER_TOOL_NAME_MAX_LENGTH,
	mcpServerToolCallSortBySchema,
	mcpServerToolCallSortDirectionSchema,
	mcpServerToolCallStatusSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

export const MCP_SERVER_TOOL_CALLS_DEFAULT_LIMIT = 25;
export const MCP_SERVER_TOOL_CALLS_MAX_LIMIT = 100;
/** Paging reaches the first 10,000 matching calls in the chosen sort order. `total` stops here too. */
export const MCP_SERVER_TOOL_CALLS_MAX_ROWS = 10_000;

export class ListMcpServerToolCallsDto extends Z.class({
	toolName: z.string().trim().min(1).max(MCP_SERVER_TOOL_NAME_MAX_LENGTH).optional(),
	/** The calls of one connector, by the id of its row. */
	connectorId: z.string().uuid().optional(),
	userId: z.string().uuid().optional(),
	status: mcpServerToolCallStatusSchema.optional(),
	startedAfter: z.string().datetime({ offset: true }).optional(),
	startedBefore: z.string().datetime({ offset: true }).optional(),
	sortBy: mcpServerToolCallSortBySchema.default('startedAt'),
	sortDirection: mcpServerToolCallSortDirectionSchema.default('desc'),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(MCP_SERVER_TOOL_CALLS_MAX_LIMIT)
		.default(MCP_SERVER_TOOL_CALLS_DEFAULT_LIMIT),
	offset: z.coerce.number().int().min(0).max(MCP_SERVER_TOOL_CALLS_MAX_ROWS).default(0),
}) {}
