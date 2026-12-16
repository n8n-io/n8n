import { z } from 'zod';

import {
	MCP_SERVER_EVENT_NAME_MAX_LENGTH,
	mcpServerBuiltinEventKindSchema,
	mcpServerEventDescriptionSchema,
	mcpServerEventFiltersSchema,
	mcpServerEventNameSchema,
	mcpServerEventPayloadSchema,
	mcpServerEventSourceSchema,
	mcpServerEventTriggerNodeSchema,
} from '../../schemas/mcp-server-event.schema';
import { Z } from '../../zod-class';

/**
 * Adds an event type to a server. `source` decides which fields count:
 * - `workflow`: `name`, `description`, `filters`, `payloadExample`.
 * - `trigger`: the same fields and `node`, the trigger node that n8n keeps a workflow for.
 * - `builtin`: only `builtinKind`. n8n sets the other fields.
 */
export class CreateMcpServerEventDto extends Z.class(
	{
		source: mcpServerEventSourceSchema,
		name: mcpServerEventNameSchema.optional(),
		description: mcpServerEventDescriptionSchema.optional(),
		filters: mcpServerEventFiltersSchema.optional(),
		payloadExample: mcpServerEventPayloadSchema.nullable().optional(),
		node: mcpServerEventTriggerNodeSchema.optional(),
		builtinKind: mcpServerBuiltinEventKindSchema.optional(),
	},
	{ strict: true },
) {}

/** The name of an event type does not change, because subscriptions of clients use it. */
export class UpdateMcpServerEventDto extends Z.class(
	{
		description: mcpServerEventDescriptionSchema.optional(),
		filters: mcpServerEventFiltersSchema.optional(),
		payloadExample: mcpServerEventPayloadSchema.nullable().optional(),
	},
	{ strict: true },
) {}

/** Sends one occurrence of the event type to its subscribers, from the editor. */
export class SendTestMcpServerEventDto extends Z.class(
	{ data: mcpServerEventPayloadSchema.optional() },
	{ strict: true },
) {}

export const MCP_SERVER_EVENT_OCCURRENCES_DEFAULT_LIMIT = 25;
export const MCP_SERVER_EVENT_OCCURRENCES_MAX_LIMIT = 100;

export class ListMcpServerEventOccurrencesDto extends Z.class({
	name: z.string().trim().min(1).max(MCP_SERVER_EVENT_NAME_MAX_LENGTH).optional(),
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(MCP_SERVER_EVENT_OCCURRENCES_MAX_LIMIT)
		.prefault(MCP_SERVER_EVENT_OCCURRENCES_DEFAULT_LIMIT),
	offset: z.coerce.number().int().min(0).max(10_000).prefault(0),
}) {}
