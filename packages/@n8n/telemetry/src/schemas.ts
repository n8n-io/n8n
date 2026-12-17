import { z } from 'zod/v4';

export const assistantSurfaceSchema = z
	.enum(['aia', 'mcp'])
	.describe('Assistant surface that acted. The settings area cannot fire this event');

/** The runtimes that run an n8n Assistant thread. */
export const ASSISTANT_RUNTIMES = ['instance-ai', 'agents'] as const;
export type AssistantRuntime = (typeof ASSISTANT_RUNTIMES)[number];
export const assistantRuntimeSchema = z
	.enum(ASSISTANT_RUNTIMES)
	.describe(
		"The runtime that runs the thread: 'instance-ai' is the current Assistant runtime, 'agents' is the Assistant agent on the Agents runtime",
	);

export const publicApiClientSchema = z
	.enum(['editor_ui', 'n8n_node', 'n8n_cli', 'other'])
	.describe(
		'Set when public_api is true. Identifies the client that made the request. "other" is the default catch-all value.',
	);
export type PublicApiClient = z.infer<typeof publicApiClientSchema>;

/** The triggers that make a process send its buffered usage counts. Add a value here for a new trigger. */
const TELEMETRY_FLUSH_REASONS = ['scheduled', 'shutdown'] as const;
export type TelemetryFlushReason = (typeof TELEMETRY_FLUSH_REASONS)[number];
export const flushReasonSchema = z
	.enum(TELEMETRY_FLUSH_REASONS)
	.optional()
	.describe(
		"Why the process sent the buffered counts. 'scheduled' is the six-hourly flush. 'shutdown' is the flush when the process stops. Absent on rows sent before this field was added.",
	);

export const publicApiFields = z.object({
	public_api: z.boolean().describe('Whether the request came through the public API'),
	public_api_client: publicApiClientSchema.optional(),
});
