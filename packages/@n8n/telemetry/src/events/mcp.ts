import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

/**
 * Brand and category resolved from the client's self-registered name by the
 * shared matchers, so a revoke can be segmented the same way the connect
 * dialog's client slug is. Null when the name matches no known brand.
 */
const clientBrand = z
	.enum(['claude', 'cursor', 'vscode', 'openai', 'mistral', 'nod'])
	.nullable()
	.describe('Client brand, mirroring MCP_CLIENT_BRAND_MATCHERS in @n8n/api-types');

const clientType = z.enum(['cli', 'ide', 'editor', 'assistant']).nullable();

/** Which JSON action opened the MCP nudge modal. */
const nudgeSurface = z
	.enum(['export', 'import_file', 'import_url', 'copy', 'paste'])
	.describe(
		'The action that opened the nudge: the Export JSON menu item, Import from file, Import from URL, copying nodes, or pasting workflow JSON onto the canvas',
	);

const requestClient = {
	user_id: z.string(),
	client_brand: clientBrand,
	client_type: clientType,
	protocol_version: z.string().optional().describe('Protocol version declared on this request'),
	client_capabilities: z
		.string()
		.optional()
		.describe('JSON array of known capability labels. Absent if not reported'),
	conversation_key: z
		.string()
		.optional()
		.describe('Scoped hash of an optional client conversation UUID. Not an MCP session ID'),
};

const caller = {
	...requestClient,
	user_kind: z.string().describe('Person or service account'),
	auth_type: z
		.enum(['api_key', 'oauth'])
		.optional()
		.describe('Authentication method for this request'),
};

export const MCP_TELEMETRY = defineTelemetryEvents({
	USER_CONNECTED_TO_MCP_SERVER: {
		name: 'User connected to MCP server',
		description:
			'An authenticated instance MCP client attempted initialize or server/discover. A client can repeat the handshake.',
		properties: z.object({
			...caller,
			mcp_connection_status: z
				.enum(['success', 'error'])
				.describe('Transport outcome of the handshake'),
			http_status: z.number().int().optional().describe('HTTP status for a failed handshake'),
		}),
	},
	USER_CALLED_MCP_TOOL: {
		name: 'User called mcp tool',
		description:
			'An authenticated instance MCP tools/call handler finished. Includes failed and cancelled attempts. Does not measure workflow runs.',
		properties: z.object({
			...caller,
			tool_name: z.string().describe('Logical operation, or the protocol tool if unresolved'),
			wire_tool_name: z.string().describe('MCP tool from the catalog, or unknown'),
			risk: z
				.enum(['read', 'write', 'destructive', 'admin'])
				.optional()
				.describe('Risk of the protocol tool'),
			outcome: z.enum(['success', 'error', 'cancelled']).describe('MCP call outcome'),
			results: z
				.object({ success: z.boolean() })
				.describe('Legacy success flag. False includes cancellations'),
			duration_ms: z
				.number()
				.int()
				.nonnegative()
				.describe('Handler time through result formatting, before audit and network delivery'),
			intent: z.string().describe('Client category or the logical operation. Never a prompt'),
			intent_source: z.enum(['client', 'operation']).describe('Source of the intent label'),
			missing_capability: z
				.string()
				.optional()
				.describe('Category explicitly reported by the client, not inferred from errors'),
			input_actions: z
				.string()
				.optional()
				.describe('JSON array of input response actions. No content or identifiers'),
			discovery_total: z
				.number()
				.int()
				.optional()
				.describe('Matches across all pages of a discovery search'),
			discovered_names: z
				.string()
				.optional()
				.describe('JSON array of catalog names on this page or in the requested schema'),
		}),
	},
	UNAVAILABLE_TOOL_REQUESTED: {
		name: 'MCP client requested unavailable tool',
		description:
			'The instance MCP server rejected a request for a tool that was not registered for this client. No tool handler ran. This does not confirm that the client had an outdated tool list.',
		properties: z.object({
			user_id: z.string(),
			client_brand: clientBrand,
			client_type: clientType,
			tool_name: z.string().describe('Tool name from the n8n catalog, or unknown for other names'),
		}),
	},
	TOOLS_LISTED: {
		name: 'MCP client listed tools',
		description:
			'The instance MCP server returned a tool list. This includes initial discovery and automatic or manual refreshes. It does not confirm that the client applied the list.',
		properties: z.object({
			...requestClient,
			listed_tool_names: z
				.string()
				.optional()
				.describe('JSON array of protocol tools in this response after permission checks'),
			tool_count: z.number().int().nonnegative().describe('Number of tools in this response'),
		}),
	},
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	DISCOVERY_EXPOSED: {
		name: 'User entered MCP discovery experiment',
		description:
			'A user passed the durable personal eligibility check and received a live PostHog variant. Includes control and treatment, independently of clicks.',
		properties: z.looseObject({
			variant: z.enum(['control', 'variant']),
			eligible_at: z
				.number()
				.optional()
				.describe(
					'The user first login plus the configured delay. Eligibility can be saved later.',
				),
			concurrent_experiments: z.record(z.string(), z.string()),
		}),
	},
	DISCOVERY_ENTRY_VIEWED: {
		name: 'User viewed MCP discovery entry point',
		description:
			'A treatment entry point became visible on screen. Recorded once per placement per editor session.',
		properties: z.looseObject({
			variant: z.enum(['control', 'variant']),
			surface: z.enum(['canvas', 'sidebar', 'footer', 'create_menu']),
			cta_stage: z.enum(['build', 'connect', 'prompt', 'build_in_claude']),
		}),
	},
	DISCOVERY_ENTRY_CLICKED: {
		name: 'User clicked MCP discovery entry point',
		description:
			'A user clicked an experiment entry point to open MCP settings or a new Claude browser tab.',
		properties: z.looseObject({
			variant: z.enum(['control', 'variant']),
			surface: z.enum(['canvas', 'sidebar', 'footer', 'create_menu']),
			cta_stage: z.enum(['build', 'connect', 'prompt', 'build_in_claude']),
		}),
	},
	// EOF Experiment cleanup
	PREFERENCES_ENTRY_POINT_CLICKED: {
		name: 'User clicked MCP preferences entry point',
		description:
			'A user in experiment 150 clicked a link to the preferences page from the MCP settings page or the connect-client dialog. The click opens the preferences page.',
		properties: z.looseObject({
			variant: z.enum(['banner', 'connection_row']),
			entry_point: z
				.enum(['banner', 'connection_row', 'connect_dialog'])
				.describe(
					'The banner at the top of the page, the row in Connection details, or the link at the end of the connect-client dialog',
				),
		}),
	},
	PREFERENCES_PROMPT_COPIED: {
		name: 'User copied MCP preferences prompt',
		description:
			'A user in experiment 150 copied the prompt in the connect-client dialog that asks the client to interview them and save the answers as preferences.',
		properties: z.looseObject({
			variant: z.enum(['banner', 'connection_row']),
			client: z.string().describe('The client selected in the dialog, for example `claude-ai`'),
		}),
	},
	PREFERENCES_BANNER_DISMISSED: {
		name: 'User dismissed MCP preferences banner',
		description:
			'A user in the banner arm of experiment 150 closed the preferences banner on the MCP settings page. The banner then stays hidden in this browser.',
		properties: z.looseObject({
			variant: z.enum(['banner']),
		}),
	},
	MCP_NUDGE_VIEWED: {
		name: 'User viewed MCP nudge',
		description:
			'The MCP nudge modal opened after the user exported a workflow as JSON, imported one from a file or URL, copied nodes, or pasted workflow JSON onto the canvas. Fires only when the modal opens, so a trigger that the flag, the two-impression cap, an opt-out, or instance-level MCP access suppresses emits nothing. Each fire consumes one impression.',
		properties: z.object({
			surface: nudgeSurface,
		}),
	},
	MCP_NUDGE_CONNECT_CLICKED: {
		name: 'User clicked connect in MCP nudge',
		description:
			'The user clicked "Connect n8n" in the MCP nudge. The app navigates to the MCP settings page and abandons the export or import that opened the nudge. Kept separate from the skip and dismiss events so the connect-to-export click ratio stays computable.',
		properties: z.object({
			surface: nudgeSurface,
		}),
	},
	MCP_NUDGE_SKIPPED: {
		name: 'User skipped MCP nudge',
		description:
			'The user clicked "Skip" in the MCP nudge. The export or import that opened the nudge completes unchanged. Closing with × or Escape is "User dismissed MCP nudge" instead.',
		properties: z.object({
			surface: nudgeSurface,
		}),
	},
	MCP_NUDGE_DISMISSED: {
		name: 'User dismissed MCP nudge',
		description:
			'The user closed the MCP nudge with × or Escape without choosing an action. The export or import that opened the nudge completes unchanged.',
		properties: z.object({
			surface: nudgeSurface,
		}),
	},
	MCP_NUDGE_OPTED_OUT: {
		name: 'User opted out of MCP nudge',
		description:
			'The user checked "Don\'t show this again" in the MCP nudge. Fires when the checkbox is checked, independent of which button later closes the modal. The nudge never shows again for this user.',
		properties: z.object({
			surface: nudgeSurface,
		}),
	},
	USER_GAVE_MCP_ACCESS_TO_WORKFLOW: {
		name: 'User gave MCP access to workflow',
		description: 'A workflow was exposed over MCP.',
		properties: z.object({
			workflow_id: z.string(),
		}),
	},
	USER_TOGGLED_MCP_ACCESS: {
		name: 'User toggled MCP access',
		description:
			'An admin turned instance-level MCP access on or off. Reports the resulting state.',
		properties: z.object({
			state: z.boolean().describe('Resulting state of MCP access, not the prior one'),
		}),
	},
	USER_CLICKED_CONNECT_CLIENT: {
		name: 'User clicked connect MCP client',
		description:
			'A user opened the connect-client dialog. Heads the client setup funnel: sessions carrying this event without a follow-up copy or token fetch are the ones abandoning the one-click setup.',
		properties: z.object({
			source: z
				.enum(['settings'])
				.describe(
					'Where the dialog was opened from; the MCP settings page is the only entry point today',
				),
		}),
	},
	USER_VIEWED_ALL_MCP_CLIENTS: {
		name: 'User viewed all MCP clients',
		description:
			"An admin switched the connected-clients page from their own consents to the whole instance's. Only the switch is reported, so landing on the page emits nothing.",
		properties: z.object({}),
	},
	USER_REVOKED_MCP_CLIENT_ACCESS: {
		name: 'User revoked MCP client access',
		description:
			"A connected client's MCP access was revoked from the connected-clients page. Fires once the revoke succeeds, so opening the confirmation dialog and cancelling emits nothing.",
		properties: z.object({
			client_id: z
				.string()
				.describe(
					'OAuth client whose consent was revoked. Dynamically registered, so it is unique per user and client pair rather than a segmentable dimension: use client_brand for that',
				),
			client_brand: clientBrand,
			client_type: clientType,
			revoked_for_other: z
				.boolean()
				.describe("Whether an admin revoked another user's grant rather than their own"),
		}),
	},
	AUTO_EXPOSE_NEW_WORKFLOWS_TOGGLED: {
		name: 'User toggled auto-expose new workflows to MCP',
		description:
			'An admin turned the "MCP access for new workflows" setting on or off. Reports the resulting state so enabling and disabling are distinguishable.',
		properties: z.object({
			enabled: z.boolean().describe('Resulting state of the setting, not the prior one'),
			source: z
				.enum(['settings', 'expose_all'])
				.describe(
					'Where the toggle came from: "settings" for the manual MCP settings switch, "expose_all" when enabled automatically as part of exposing all workflows',
				),
		}),
	},
	// Experiment cleanup (158_build_manually_by_default)
	EMPTY_CANVAS_CONNECT_OPTION_CLICKED: {
		name: 'User clicked MCP connect option on empty canvas',
		description:
			'A user in the canvas-composer variant of experiment 158 clicked an option in the "or connect" row under the empty canvas composer. Claude opens the MCP settings page with the connect dialog. Other assistants opens the MCP settings page.',
		properties: z.object({
			variant: z.literal('canvas-composer'),
			'$feature/158_build_manually_by_default': z.literal('canvas-composer'),
			client: z.enum(['claude', 'other_assistants']).describe('The option the user clicked'),
		}),
	},
	// EOF Experiment cleanup
});
