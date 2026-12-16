import { z } from 'zod';

import { isoDateTime } from './iso-date-time.schema';
import { jsonValueSchema } from './json-value.schema';
import { mcpServerNodeToolSchema, mcpServerPersonSchema } from './mcp-server.schema';

/** The MCP Events extension. A server with at least one event type declares it. */
export const MCP_EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events';

export const MCP_SERVER_EVENT_NAME_MAX_LENGTH = 64;
export const MCP_SERVER_EVENT_DESCRIPTION_MAX_LENGTH = 2000;
export const MCP_SERVER_EVENT_FILTERS_MAX_COUNT = 10;
/** The most event types that one server holds. */
export const MCP_SERVER_EVENTS_MAX_COUNT = 50;
/** The largest payload of one event, in bytes of JSON. Events carry facts to triage, not full content. */
export const MCP_SERVER_EVENT_PAYLOAD_MAX_BYTES = 65_536;

/** For example `incident.opened`. Clients subscribe by this name. It does not change after the add. */
export const mcpServerEventNameSchema = z
	.string()
	.trim()
	.min(1)
	.max(MCP_SERVER_EVENT_NAME_MAX_LENGTH)
	.regex(
		/^[a-z0-9]+([._][a-z0-9]+)*$/,
		'Use lowercase letters and numbers, with dots or underscores between them.',
	);

export const mcpServerEventDescriptionSchema = z
	.string()
	.trim()
	.max(MCP_SERVER_EVENT_DESCRIPTION_MAX_LENGTH);

/**
 * Where the occurrences of an event type come from:
 * - `workflow`: a workflow or an agent sends them with the "Send MCP Event" node.
 * - `trigger`: a trigger node that the server owns. n8n keeps a workflow for it.
 * - `builtin`: n8n sends them from its own data.
 */
export const mcpServerEventSourceSchema = z.enum(['workflow', 'trigger', 'builtin']);
export type McpServerEventSource = z.infer<typeof mcpServerEventSourceSchema>;

export const mcpServerBuiltinEventKindSchema = z.enum(['workflow_failed', 'tool_run_finished']);
export type McpServerBuiltinEventKind = z.infer<typeof mcpServerBuiltinEventKindSchema>;

/**
 * One field of the payload that a client can filter on when it subscribes. A filter matches when
 * the field of the payload equals the value of the client. `options` lists the known values.
 */
export const mcpServerEventFilterSchema = z
	.object({
		name: z
			.string()
			.trim()
			.min(1)
			.max(64)
			.regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Use letters, numbers, and underscores.'),
		description: z.string().trim().max(500).prefault(''),
		options: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
	})
	.strict();
export type McpServerEventFilter = z.infer<typeof mcpServerEventFilterSchema>;

export const mcpServerEventFiltersSchema = z
	.array(mcpServerEventFilterSchema)
	.max(MCP_SERVER_EVENT_FILTERS_MAX_COUNT)
	.refine(
		(filters) => new Set(filters.map((filter) => filter.name)).size === filters.length,
		'Each filter needs a different name.',
	);

export const mcpServerEventPayloadSchema = z.record(z.string(), jsonValueSchema);
export type McpServerEventPayload = z.infer<typeof mcpServerEventPayloadSchema>;

/** The built-in event types. A builder adds one to a server with one click. */
export const MCP_SERVER_BUILTIN_EVENTS: Record<
	McpServerBuiltinEventKind,
	{
		name: string;
		description: string;
		filters: McpServerEventFilter[];
		payloadExample: McpServerEventPayload;
	}
> = {
	workflow_failed: {
		name: 'workflow.failed',
		description:
			'Fires when a production execution of a workflow in the project of this server fails. The payload identifies the workflow, the execution, and the node that failed.',
		filters: [
			{ name: 'workflowId', description: 'Only failures of the workflow with this ID' },
			{ name: 'workflowName', description: 'Only failures of the workflow with this name' },
		],
		payloadExample: {
			workflowId: 'aBcDeFgHiJkLmNoP',
			workflowName: 'Sync orders to the warehouse',
			executionId: '1042',
			failedNode: 'Create shipment',
			errorMessage: 'The service refused the connection',
			mode: 'trigger',
		},
	},
	tool_run_finished: {
		name: 'tool_run.finished',
		description:
			'Fires when a tool run that was still running, or that waited for a person, at the end of your tool call finishes. Only the person who made the call gets the event. The payload has the result of the run.',
		filters: [
			{
				name: 'executionId',
				description: 'Only the run with this execution ID, from the result of the tool call',
			},
			{ name: 'toolName', description: 'Only runs of this tool' },
		],
		payloadExample: {
			executionId: '1042',
			toolName: 'request_refund_approval',
			status: 'success',
			output: [{ approved: true }],
		},
	},
};

/** One event type of a server. */
export const mcpServerEventTypeSchema = z.object({
	id: z.guid(),
	serverId: z.guid(),
	name: z.string(),
	description: z.string(),
	source: mcpServerEventSourceSchema,
	builtinKind: mcpServerBuiltinEventKindSchema.nullable(),
	filters: z.array(mcpServerEventFilterSchema),
	/** An example of the payload. Clients get a schema that n8n derives from it. */
	payloadExample: mcpServerEventPayloadSchema.nullable(),
	/** For a `trigger` event: the workflow that n8n keeps for the trigger. */
	workflowId: z.string().nullable(),
	/** For a `trigger` event: the node type of the trigger. */
	triggerNodeType: z.string().nullable(),
	/** For a `trigger` event: the name of the trigger node. */
	triggerNodeName: z.string().nullable(),
	/** For a `trigger` event with a webhook or a form: the URL that starts the trigger. */
	triggerUrl: z.string().nullable(),
	/** `false` when the workflow of a `trigger` event is gone or not published. */
	active: z.boolean(),
	occurrenceCount: z.number().int().nonnegative(),
	lastOccurredAt: isoDateTime().nullable(),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});
export type McpServerEventTypeResponse = z.infer<typeof mcpServerEventTypeSchema>;

/** Where one occurrence came from. `test`: a builder sent it from the editor. */
export const mcpServerEventOccurrenceSourceSchema = z.enum(['workflow', 'builtin', 'test']);
export type McpServerEventOccurrenceSource = z.infer<typeof mcpServerEventOccurrenceSourceSchema>;

/** One occurrence in the event log of a server. */
export const mcpServerEventOccurrenceSchema = z.object({
	id: z.number().int(),
	eventTypeId: z.guid().nullable(),
	name: z.string(),
	eventId: z.string(),
	data: mcpServerEventPayloadSchema,
	/** The people who can receive the occurrence. `null`: every subscriber. */
	recipients: z.array(mcpServerPersonSchema).nullable(),
	source: mcpServerEventOccurrenceSourceSchema,
	workflowId: z.string().nullable(),
	workflowName: z.string().nullable(),
	executionId: z.string().nullable(),
	/** The number of subscriptions that n8n delivered the occurrence to. */
	deliveryCount: z.number().int().nonnegative(),
	createdAt: isoDateTime(),
});
export type McpServerEventOccurrenceResponse = z.infer<typeof mcpServerEventOccurrenceSchema>;

export const mcpServerEventOccurrencesResponseSchema = z.object({
	items: z.array(mcpServerEventOccurrenceSchema),
	total: z.number().int().nonnegative(),
});
export type McpServerEventOccurrencesResponse = z.infer<
	typeof mcpServerEventOccurrencesResponseSchema
>;

export const mcpServerEventDeliveryModeSchema = z.enum(['push', 'poll']);
export type McpServerEventDeliveryMode = z.infer<typeof mcpServerEventDeliveryModeSchema>;

/**
 * One subscription that n8n sees now. The client owns its subscriptions, so n8n only knows the
 * ones with an open stream or a recent poll.
 */
export const mcpServerEventSubscriptionSchema = z.object({
	id: z.string(),
	eventName: z.string(),
	arguments: z.record(z.string(), jsonValueSchema),
	mode: mcpServerEventDeliveryModeSchema,
	person: mcpServerPersonSchema.nullable(),
	clientName: z.string(),
	since: isoDateTime(),
	lastActivityAt: isoDateTime(),
	deliveredCount: z.number().int().nonnegative(),
});
export type McpServerEventSubscriptionResponse = z.infer<typeof mcpServerEventSubscriptionSchema>;

/** The node of a `trigger` event: a trigger node with its parameters and credentials. */
export const mcpServerEventTriggerNodeSchema = mcpServerNodeToolSchema;
export type McpServerEventTriggerNode = z.infer<typeof mcpServerEventTriggerNodeSchema>;

/** What a call of `POST /events/:eventId/test` answers. */
export const mcpServerEventTestResponseSchema = z.object({
	occurrence: mcpServerEventOccurrenceSchema,
});
export type McpServerEventTestResponse = z.infer<typeof mcpServerEventTestResponseSchema>;
