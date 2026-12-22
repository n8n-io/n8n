import {
	CUSTOM_MCP_WORKFLOW_TRIGGER_KINDS,
	MCP_SERVER_OAUTH_OUTCOMES,
	MCP_SERVER_OAUTH_STEPS,
	MCP_SERVER_REQUEST_OUTCOMES,
	MCP_SERVER_SHARE_CLICK_METHODS,
	MCP_SERVER_TOOL_ERROR_REASONS,
	MCP_SERVER_TOOL_REFUSAL_REASONS,
	mcpServerActionSourceSchema,
	mcpServerToolBrokenReasonSchema,
	mcpServerToolDraftFieldSchema,
	mcpServerToolDraftSourceSchema,
	mcpServerToolKindSchema,
} from '@n8n/api-types';
import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

/**
 * Custom MCP servers that builders make in a project. The instance MCP has its events in
 * `mcp.ts`. User-attributed backend events carry `user_id`, because PostHog drops a backend event
 * without it. Instance-level events (snapshot and hourly summary) and signed-out share page events
 * omit `user_id` and go to BigQuery only.
 */

const serverId = z.string().describe('ID of the custom MCP server');
const toolId = z.string().describe('ID of the tool on the custom MCP server');
const userId = z.string().describe('The person who did the action or made the call');
const toolKind = z
	.enum(mcpServerToolKindSchema.options)
	.describe('Kind of item on the custom MCP server: workflow, node, agent, or skill');
const toolDraftSource = z
	.enum(mcpServerToolDraftSourceSchema.options)
	.describe('Origin of the tool text: ai, defaults, or edited');
const clientName = z
	.string()
	.describe('Name of the AI client from its OAuth registration or initialize handshake');
const clientBrand = z
	.enum(['claude', 'cursor', 'vscode', 'openai', 'mistral', 'nod', 'werk'])
	.nullable()
	.describe('Client brand matched from MCP_CLIENT_BRAND_MATCHERS in @n8n/api-types, or null');
const clientType = z
	.enum(['cli', 'ide', 'editor', 'assistant'])
	.nullable()
	.describe('Client category matched from MCP_CLIENT_BRAND_MATCHERS in @n8n/api-types, or null');
const isCreator = z
	.boolean()
	.describe('True when the caller is the person who created the custom MCP server');
const clientClickMethod = z
	.enum(MCP_SERVER_SHARE_CLICK_METHODS)
	.describe(
		'What the person did: open a link, or copy an install command, a sign-in command, the URL, or a config',
	);

const workflowTrigger = z
	.enum(CUSTOM_MCP_WORKFLOW_TRIGGER_KINDS)
	.optional()
	.describe(
		'The trigger that a workflow tool starts with. Absent for an agent tool, and for a call that did not start a run',
	);

/** Builder actions come from the editor, the n8n Assistant, or the n8n MCP server. */
const builderSource = {
	source: z.enum(mcpServerActionSourceSchema.options).describe('Where the builder did the action'),
	thread_id: z
		.string()
		.optional()
		.describe('The n8n Assistant thread that did the action. Absent outside the Assistant'),
};

export const CUSTOM_MCP_SERVERS_TELEMETRY = defineTelemetryEvents({
	USER_TOGGLED_CUSTOM_MCP_SERVERS: {
		name: 'User toggled custom MCP servers',
		description:
			'An admin turned custom MCP servers on or off on Settings. The editor sends it after the save succeeds. Reports the resulting state.',
		properties: z.object({
			state: z.boolean().describe('Resulting state of the switch, not the prior one'),
		}),
	},
	USER_VIEWED_CUSTOM_MCP_SERVERS_TAB: {
		name: 'User viewed custom MCP servers tab',
		description:
			'A person opened the custom MCP servers tab on Overview or in a project. The editor sends it once the list loads.',
		properties: z.object({
			project_id: z
				.string()
				.optional()
				.describe('Project ID of the tab. Absent when opened from Overview'),
			server_count: z
				.number()
				.int()
				.min(0)
				.describe('Number of custom MCP servers listed on the tab'),
		}),
	},
	USER_COPIED_CUSTOM_MCP_SERVER_URL: {
		name: 'User copied custom MCP server URL',
		description:
			'A builder copied the server URL or the share link of a custom MCP server. Events before the link and source properties came only from the URL copy on the server page.',
		properties: z.object({
			server_id: serverId,
			link: z
				.enum(['url', 'share_link'])
				.optional()
				.describe('url: the MCP server URL. share_link: the link to the share page'),
			source: z
				.enum(['server_page', 'server_menu', 'list_card', 'connections_tab'])
				.optional()
				.describe(
					'Where the builder clicked: the button on the server page, the menu of the server page, the menu of the card in the list, or the Connections tab',
				),
		}),
	},
	USER_OPENED_ASSISTANT_ON_CUSTOM_MCP_SERVER_PAGE: {
		name: 'User opened Assistant on custom MCP server page',
		description: 'A builder clicked the Assistant button on a custom MCP server page.',
		properties: z.object({
			server_id: serverId,
		}),
	},
	USER_CREATED_CUSTOM_MCP_SERVER: {
		name: 'User created custom MCP server',
		description: 'A builder created a custom MCP server in a project.',
		properties: z.object({
			server_id: serverId,
			project_id: z.string().describe('Project ID that owns the custom MCP server'),
			user_id: userId,
			...builderSource,
		}),
	},
	USER_UPDATED_CUSTOM_MCP_SERVER: {
		name: 'User updated custom MCP server',
		description:
			'A builder changed the name or the description of a custom MCP server. A URL change sends "User changed custom MCP server URL"; a save that changes both sends both events.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			fields: z
				.array(z.enum(['name', 'description']))
				.min(1)
				.describe('Server fields changed in this save'),
			...builderSource,
		}),
	},
	USER_ADDED_TOOL_TO_CUSTOM_MCP_SERVER: {
		name: 'User added tool to custom MCP server',
		description: 'A builder added a tool to a custom MCP server. Fires once per added tool.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			tool_kind: toolKind,
			draft_source: toolDraftSource,
			workflow_trigger: workflowTrigger,
			...builderSource,
		}),
	},
	USER_UPDATED_CUSTOM_MCP_SERVER_TOOL: {
		name: 'User updated custom MCP server tool',
		description: 'A builder saved edits to a tool on a custom MCP server.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			tool_kind: toolKind,
			fields: z
				.array(z.enum(['tool_name', 'description', 'inputs']))
				.min(1)
				.describe('Tool fields changed in this save'),
			draft_source: toolDraftSource.describe(
				'Resulting origin of the tool text after the save: ai, defaults, or edited',
			),
			...builderSource,
		}),
	},
	USER_REMOVED_TOOL_FROM_CUSTOM_MCP_SERVER: {
		name: 'User removed tool from custom MCP server',
		description: 'A builder removed a tool or skill from a custom MCP server.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			tool_kind: toolKind,
			tool_age_seconds: z
				.number()
				.int()
				.min(0)
				.describe('Seconds elapsed between adding the tool and removing it'),
			...builderSource,
		}),
	},
	USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER: {
		name: 'User started adding tool to custom MCP server',
		description:
			'A builder opened step 2 of the add modal of a custom MCP server. The editor sends it. With "User added tool to custom MCP server", it shows how many adds the builder does not finish.',
		properties: z.object({
			server_id: serverId,
			tool_kind: toolKind,
			method: z
				.enum(['setup', 'create_workflow'])
				.describe(
					'setup: the builder clicked Set up on a row. create_workflow: the builder made a new workflow from the sample',
				),
		}),
	},
	USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER: {
		name: 'User drafted tool of custom MCP server',
		description:
			'The n8n Assistant wrote the text of a tool, or tried to. Fires once per draft call: when step 2 of the add modal opens, after an add by the Assistant, or for a "Generate" click.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			field: z
				.enum([...mcpServerToolDraftFieldSchema.options, 'both'])
				.describe(
					'both for the first draft of a tool. One field for a "Generate" click. inputDescription: the "Generate" click of one input',
				),
			stage: z
				.enum(['add_step', 'tool'])
				.optional()
				.describe(
					'add_step: step 2 of the add modal, before the tool exists, also when the builder goes back and adds nothing. tool: a draft for a saved tool. Absent in events from before this property',
				),
			status: z
				.enum(['drafted', 'invalid_answer', 'model_failed', 'no_credits', 'not_available'])
				.describe(
					'drafted: the tool has the new text. invalid_answer: the answer broke the rules. model_failed: the model call failed. no_credits: the person has no Assistant credits left, so no model call ran. not_available: the Assistant cannot write drafts',
				),
			duration_ms: z
				.number()
				.int()
				.min(0)
				.describe('Time from the start of the draft call to its outcome, in milliseconds'),
			...builderSource,
		}),
	},
	USER_CONNECTED_TO_CUSTOM_MCP_SERVER: {
		name: 'User connected to custom MCP server',
		description:
			'A person connected an AI client to a custom MCP server. Fires on the first authorized request of each person and client.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: clientBrand,
			client_type: clientType,
			is_creator: isCreator,
			target: z
				.enum(['published', 'preview'])
				.describe(
					'The URL that the client connected to. published: the server URL ("Production URL"). preview: the preview URL ("Test URL"), which serves the draft. One client that connects to both URLs fires once for each',
				),
		}),
	},
	USER_CALLED_CUSTOM_MCP_SERVER_TOOL: {
		name: 'User called custom MCP server tool',
		description: 'An AI client called a tool of a custom MCP server. Fires once per call.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			client_name: clientName,
			client_brand: clientBrand,
			client_type: clientType,
			is_creator: isCreator,
			tool_kind: toolKind,
			version_number: z
				.number()
				.int()
				.positive()
				.nullable()
				.describe(
					'Number of the published version that answered the call. Null for a call to the preview URL, which serves the draft',
				),
			is_preview: z
				.boolean()
				.describe(
					'True when the call came to the preview URL ("Test URL"). Workflow tools then run the saved draft as a manual run, and agent tools call the agent draft',
				),
			workflow_trigger: workflowTrigger,
			status: z
				.enum(['success', 'error', 'unfinished'])
				.describe(
					'success: tool returned a result. unfinished: run exceeded the 50 s wait window. error: call failed, was refused, or server was busy',
				),
			error_reason: z
				.enum(MCP_SERVER_TOOL_ERROR_REASONS)
				.optional()
				.describe(
					'Reason the call did not succeed: invalid_input, busy, refused, not_found, run_error, still_running, or unexpected. Absent on success. not_found: the tool has no target any more. A target that the workflow or agent reports as gone is refused, with refusal_reason not_found or moved, so count all three for "target gone"',
				),
			refusal_reason: z
				.enum(MCP_SERVER_TOOL_REFUSAL_REASONS)
				.optional()
				.describe('Specific target refusal reason when error_reason is refused. Absent otherwise'),
			duration_ms: z.number().describe('Time from the call to the result, in milliseconds'),
			result_bytes: z
				.number()
				.int()
				.min(0)
				.optional()
				.describe(
					'UTF-8 byte length of the text content of the MCP tool result that went back to the client. Absent when no result was built',
				),
			app_id: z
				.string()
				.optional()
				.describe(
					'ID of the MCP App that the call opened, or that made the call. The builder chooses it, and it is unique only within its server. Absent when the call has no link to an app',
				),
			app_event: z
				.enum(['opened', 'called'])
				.optional()
				.describe(
					'opened: the call opened an MCP App, in a client that shows apps. called: an open MCP App made the call. Absent when the call has no link to an app',
				),
		}),
	},
	USER_READ_CUSTOM_MCP_SERVER_SKILL: {
		name: 'User read custom MCP server skill',
		description:
			'An AI client read the SKILL.md of a skill of a custom MCP server. Fires once per read.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: clientBrand,
			client_type: clientType,
			skill_id: z.string().describe('ID of the skill that was read'),
		}),
	},
	USER_READ_CUSTOM_MCP_SERVER_FILE: {
		name: 'User read custom MCP server file',
		description:
			'An AI client read a file of a custom MCP server, as a resource or through the read_resource tool. Fires once per read.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: clientBrand,
			client_type: clientType,
			file_id: z.string().describe('ID of the file that was read'),
			via: z
				.enum(['resource', 'tool'])
				.describe('How the client read the file: resources/read or the read_resource tool'),
		}),
	},
	CUSTOM_MCP_SERVER_AGENT_RUN_STOPPED: {
		name: 'Custom MCP server agent run stopped',
		description:
			'An agent tool run on a custom MCP server hit the 5 minute hard stop (AGENT_MAX_RUN_MS) after the tool call returned.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			tool_id: toolId,
			duration_ms: z
				.number()
				.int()
				.min(0)
				.describe(
					'Time elapsed from starting the agent run until the hard stop aborted it, in milliseconds',
				),
		}),
	},
	CUSTOM_MCP_CLIENT_INITIALIZED: {
		name: 'Custom MCP client initialized',
		description:
			'An AI client sent an authorized MCP initialize request to a custom MCP server. Records protocol version, client identity, capability keys, and extension IDs without capability values.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			client_name: clientName,
			client_brand: clientBrand,
			client_type: clientType,
			client_version: z
				.string()
				.optional()
				.describe('Client version reported in clientInfo.version. Absent when not sent'),
			protocol_version: z
				.string()
				.describe('MCP protocolVersion sent in the initialize request params'),
			capabilities: z
				.array(z.string())
				.describe('Sorted top-level keys of the client capabilities object; values are never sent'),
			extensions: z
				.array(z.string())
				.describe('Sorted extension IDs from capabilities.extensions; values are never sent'),
		}),
	},
	USER_BLOCKED_PERSON_FROM_CUSTOM_MCP_SERVER: {
		name: 'User blocked person from custom MCP server',
		description:
			'A builder blocked a person, so all clients of the person lose access to the server.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			blocked_user_id: z.string().describe('ID of the person who was blocked'),
			...builderSource,
		}),
	},
	USER_RESTORED_ACCESS_TO_CUSTOM_MCP_SERVER: {
		name: 'User restored access to custom MCP server',
		description: 'A builder removed the block of a person, so the person can connect again.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			restored_user_id: z.string().describe('ID of the person whose access was restored'),
			...builderSource,
		}),
	},
	USER_VIEWED_MCP_SERVER_SHARE_PAGE: {
		name: 'User viewed MCP server share page',
		description:
			'A person opened the share page of a custom MCP server. The backend sends it once per page load, also for a link that finds no server. Without a sign-in the event has no user_id, so PostHog drops it and only the warehouse has it.',
		userIdOptional: true,
		properties: z.object({
			server_id: serverId.optional().describe('Absent when the link finds no server'),
			user_id: z
				.string()
				.optional()
				.describe('The person who opened the page. Absent without a sign-in'),
			signed_in: z.boolean().describe('True when the person had an n8n session'),
			can_connect: z
				.boolean()
				.describe('True when the person can connect, so the page shows the tools'),
			result: z
				.enum(['found', 'not_found'])
				.describe('not_found: an unknown or deleted server, or the feature flag is off'),
		}),
	},
	USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE: {
		name: 'User clicked client on MCP server share page',
		description:
			'A person used a client button on the share page of a custom MCP server. Signed-in clicks come from the editor; signed-out clicks come from the public share click endpoint with signed_in: false and no user_id (warehouse only). Connect-modal clicks use "User clicked client in custom MCP server Connect modal".',
		userIdOptional: true,
		properties: z.object({
			server_id: serverId,
			client: z
				.string()
				.describe(
					'Client id from the share page, e.g. "claude-ai" or "cursor". "any" (old events only) the URL at the top of the page. "other" (old events only) the steps for any other client',
				),
			method: clientClickMethod,
			signed_in: z
				.boolean()
				.optional()
				.describe(
					'Whether the person was signed in. Absent on old events, which were all signed in',
				),
			surface: z
				.enum(['share_page', 'connect_modal'])
				.optional()
				.meta({ deprecated: true })
				.describe(
					'Deprecated: connect_modal clicks now use "User clicked client in custom MCP server Connect modal". Kept optional for backward compatibility',
				),
		}),
	},
	USER_CLICKED_CLIENT_IN_CUSTOM_MCP_SERVER_CONNECT_MODAL: {
		name: 'User clicked client in custom MCP server Connect modal',
		description:
			'A builder used a client setup button in the Connect modal on a custom MCP server page.',
		properties: z.object({
			server_id: serverId,
			client: z.string().describe('Client id from the setup picker, e.g. "claude-ai" or "cursor"'),
			method: clientClickMethod,
		}),
	},
	USER_CHANGED_CUSTOM_MCP_SERVER_URL: {
		name: 'User changed custom MCP server URL',
		description:
			'A builder changed the URL of a custom MCP server, which ended its active connections.',
		properties: z.object({
			server_id: serverId,
			user_id: userId,
			connection_count: z
				.number()
				.int()
				.min(0)
				.describe('Number of active connections that ended when the URL changed'),
			...builderSource,
		}),
	},
	USER_PUBLISHED_CUSTOM_MCP_SERVER: {
		name: 'User published custom MCP server',
		description:
			'A builder published the draft of a custom MCP server as its next version. The server URL serves this version from now on.',
		properties: z.object({
			server_id: serverId,
			project_id: z.string().describe('Project ID that owns the custom MCP server'),
			user_id: userId,
			version_number: z.number().int().min(1).describe('Number of the published version: 1, 2, 3'),
			capability_count: z
				.number()
				.int()
				.min(0)
				.describe('Number of capabilities (tools and skills) of the published version'),
			changed_capability_count: z
				.number()
				.int()
				.min(0)
				.describe('Number of capabilities that the publish added, changed, or removed'),
			first_publish: z.boolean().describe('Whether this is the first publish of the server'),
			...builderSource,
		}),
	},
	USER_UNPUBLISHED_CUSTOM_MCP_SERVER: {
		name: 'User unpublished custom MCP server',
		description:
			'A builder unpublished a custom MCP server. The server URL no longer serves the published version.',
		properties: z.object({
			server_id: serverId,
			project_id: z.string().describe('Project ID that owns the custom MCP server'),
			user_id: userId,
			version_number: z
				.number()
				.int()
				.min(1)
				.describe('Number of the version the builder unpublished'),
			...builderSource,
		}),
	},
	USER_DELETED_CUSTOM_MCP_SERVER: {
		name: 'User deleted custom MCP server',
		description: 'A builder deleted a custom MCP server.',
		properties: z.object({
			server_id: serverId,
			project_id: z.string().describe('Project ID that owned the custom MCP server'),
			user_id: userId,
			server_age_seconds: z
				.number()
				.int()
				.min(0)
				.describe('Seconds elapsed between creating the server and deleting it'),
			tool_count: z
				.number()
				.int()
				.min(0)
				.describe('Number of tools and skills attached to the server when deleted'),
			...builderSource,
		}),
	},
	CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED: {
		name: 'Custom MCP server builder action failed',
		description:
			'A builder action on a custom MCP server failed in the backend service. Covers editor, n8n Assistant, and n8n MCP server actions. Excludes controller DTO validation, read-only calls, and tool drafts.',
		properties: z.object({
			action: z
				.enum([
					'create_server',
					'update_server',
					'change_url',
					'delete_server',
					'add_tool',
					'update_tool',
					'remove_tool',
				])
				.describe('Builder action that failed'),
			error_reason: z
				.enum(['validation', 'conflict', 'not_found', 'permission', 'unexpected'])
				.describe(
					'Error category mapped from the error base class: validation (BadRequestError), conflict (ConflictError), not_found (NotFoundError), permission (ForbiddenError), or unexpected (any other error)',
				),
			error_name: z
				.string()
				.describe(
					'Class name of the error, for example McpServerToolNameTakenError. Never the error message',
				),
			server_id: serverId
				.optional()
				.describe(
					'ID of the custom MCP server. Absent when the server does not exist yet (create_server)',
				),
			tool_kind: toolKind
				.optional()
				.describe(
					'Kind of item on the custom MCP server: workflow, node, agent, or skill. Only for tool actions, when known',
				),
			user_id: userId,
			...builderSource,
		}),
	},
	CUSTOM_MCP_SERVERS_SNAPSHOT: {
		name: 'Custom MCP servers snapshot',
		description:
			'Daily instance-wide snapshot of custom MCP server adoption and health. Sent once a day per instance to BigQuery only (no user_id). Each event carries current totals, not increments.',
		userIdOptional: true,
		properties: z.object({
			enabled: z.boolean().describe('True when both the rollout flag and the admin switch are on'),
			server_count: z
				.number()
				.int()
				.min(0)
				.describe('Number of non-deleted custom MCP servers on this instance'),
			project_count: z
				.number()
				.int()
				.min(0)
				.describe('Number of distinct projects with at least one non-deleted custom MCP server'),
			servers_without_tools: z
				.number()
				.int()
				.min(0)
				.describe('Number of non-deleted custom MCP servers that have no tools or skills'),
			tool_count_by_kind: z
				.partialRecord(toolKind, z.number().int().min(0))
				.describe('Count of tools across non-deleted custom MCP servers, keyed by tool kind'),
			broken_tool_count_by_reason: z
				.partialRecord(z.enum(mcpServerToolBrokenReasonSchema.options), z.number().int().min(0))
				.describe(
					'Count of broken tools across non-deleted custom MCP servers, keyed by broken reason',
				),
			active_connection_count: z
				.number()
				.int()
				.min(0)
				.describe(
					'Count of non-blocked AI client connections across non-deleted custom MCP servers',
				),
			blocked_person_count: z
				.number()
				.int()
				.min(0)
				.describe('Count of blocked person records across non-deleted custom MCP servers'),
		}),
	},
	CUSTOM_MCP_SERVER_REQUESTS_SUMMARY: {
		name: 'Custom MCP server requests summary',
		description:
			'Hourly summary of custom MCP server runtime requests and OAuth sign-in steps per main process. Sent to BigQuery only (no user_id), and omitted for hours with no activity. Each main process sends its own event: add up the counts across events, but do not add up or average the percentiles or the server count',
		userIdOptional: true,
		properties: z.object({
			requests: z
				.string()
				.describe(
					`JSON text. One row for each MCP method, outcome and JSON-RPC error code: [{"method": "tools/call", "outcome": "ok", "count": 12}, {"method": "tools/call", "outcome": "rpc_error", "code": -32602, "count": 2}]. The method is a known MCP method, "other" or "unknown". Outcomes: ${MCP_SERVER_REQUEST_OUTCOMES.join(', ')}. no_credential and expired are part of a healthy sign-in. forbidden is a valid token of a person who has no access (blocked or not a member). unknown_tool and rpc_error are JSON-RPC errors in a 200 response, and their rows have the JSON-RPC error code in "code" (for example -32601 method not found, -32602 invalid params, -32603 internal error). A code outside the JSON-RPC range -32768 to -32000 is 0`,
				),
			durations: z
				.string()
				.describe(
					'JSON text. One row for each MCP method, for this main process and this hour: [{"method": "tools/call", "count": 12, "p50": 40, "p95": 900, "max": 1200}]. Durations in milliseconds. For tool call latency across processes, use "User called custom MCP server tool"',
				),
			oauth: z
				.string()
				.describe(
					`JSON text. One row for each OAuth step and outcome of custom MCP server resources: [{"step": "token", "outcome": "ok", "count": 3}]. Steps: ${MCP_SERVER_OAUTH_STEPS.join(', ')}. Outcomes: ${MCP_SERVER_OAUTH_OUTCOMES.join(', ')}. The consent step uses approved, denied and refused`,
				),
			server_count_with_requests: z
				.number()
				.int()
				.min(0)
				.describe(
					'Number of distinct custom MCP servers that got at least one request on this main process in this hour. Do not add up across events. For distinct servers, use "User called custom MCP server tool"',
				),
		}),
	},
});
