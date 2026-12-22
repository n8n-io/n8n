import { SUPPORTED_PRODUCTION_MCP_TRIGGERS } from '@n8n/api-types';
import { MANUAL_TRIGGER_NODE_TYPE } from 'n8n-workflow';

/**
 * TELEMETRY EVENTS - backend
 * Frontend events are defined in @n8n/mcp-apps package
 */
export const USER_CONNECTED_TO_MCP_EVENT = 'User connected to MCP server';
export const USER_CALLED_MCP_TOOL_EVENT = 'User called mcp tool';
export const MCP_PREVIEW_RENDER_REQUESTED_EVENT = 'MCP App preview render requested';
export const MCP_CREDENTIALS_AUTOASSIGN_EVENT = 'MCP credentials autoassign';

/**
 * Per-request `_meta` envelope keys (2026-07-28 revision, SEP-2575). The
 * `initialize` handshake is gone; clients now stamp their protocol version and
 * identity into `params._meta` on every request, keyed by these spec-defined
 * URIs. Mirrored locally rather than imported so reading them off a request
 * never eagerly loads the v2 SDK at boot — every value import of
 * `@modelcontextprotocol/server` is lazy (see mcp.controller.ts /
 * mcp.service.ts). A unit test pins these to the SDK's exported constants so
 * they can't silently drift.
 */
export const MCP_PROTOCOL_VERSION_META_KEY = 'io.modelcontextprotocol/protocolVersion';
export const MCP_CLIENT_INFO_META_KEY = 'io.modelcontextprotocol/clientInfo';

/**
 * The modern capability-discovery RPC (SEP-2575). Replaces `initialize` as the
 * point where a client probes the server's protocol version and capabilities,
 * so it's the connection-handshake analog for telemetry.
 */
export const MCP_DISCOVER_METHOD = 'server/discover';

export { MCP_SKILLS_EXTENSION_FLAG } from '@n8n/api-types';

export const MCP_EMPTY_PREFERENCES_NOTE_FLAG = '140_mcp_empty_preferences_note';
export const MCP_EMPTY_PREFERENCES_NOTE_MAX_IMPRESSIONS = 3;
export const MCP_EMPTY_PREFERENCES_NOTE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const MCP_MINIFIED_INSTRUCTIONS_FLAG = '166_minified_mcp_server_instructions';

/** Boolean, read for the instance because the consent screen has no user to read it for. */
export const MCP_CREDENTIAL_SETUP_FLAG = '177_mcp_credential_setup';

/**
 * Message constants
 */
export const UNAUTHORIZED_ERROR_MESSAGE = 'Unauthorized';
export const INTERNAL_SERVER_ERROR_MESSAGE = 'Internal server error';
export const MCP_ACCESS_DISABLED_ERROR_MESSAGE = 'MCP access is disabled';
export const MCP_INSTANCE_READ_ONLY_ERROR_MESSAGE =
	'This instance is protected. Use read-only operations or production workflow executions.';
/** Telemetry-only: the handshake reached the SDK but it answered with an error. */
export const HANDSHAKE_FAILED_ERROR_MESSAGE = 'MCP handshake failed';
/** Telemetry-only: a `server/discover` with no protocol version to negotiate on. */
export const MISSING_PROTOCOL_VERSION_ERROR_MESSAGE =
	'MCP handshake failed: no protocol version declared';

/**
 * Tool name constants
 */
export const LIST_N8N_GATEWAY_SERVICES_TOOL_NAME = 'list_n8n_gateway_services';
export const MCP_GET_USER_PREFERENCES_TOOL_NAME = 'get_user_preferences';
export const MCP_SAVE_USER_PREFERENCE_TOOL_NAME = 'save_user_preference';
export const MCP_UPDATE_USER_PREFERENCE_TOOL_NAME = 'update_user_preference';
export const MCP_UNDO_USER_PREFERENCE_TOOL_NAME = 'undo_user_preference';
export const MCP_SETUP_CREDENTIALS_TOOL_NAME = 'setup_credentials';

/**
 * Installs a vetted community package so its nodes become usable. Not in
 * `@n8n/ai-workflow-builder` with the other builder tool constants because
 * installing packages is an instance-administration action, not something the
 * code-builder agent can do.
 */
export const INSTALL_COMMUNITY_NODE_TOOL = {
	toolName: 'install_community_node',
	displayTitle: 'Install Community Node',
} as const;

/**
 * Shared by the `get_user_preferences` description and the pointer in the server instructions,
 * so the two cannot drift. Stored without a leading word; each caller supplies its own.
 */
export const MCP_USER_PREFERENCES_TRIGGER_CLAUSE =
	'you create or modify anything in n8n — a workflow, an Agent, a data table, a folder —';
export const MCP_CALL_AGENT_TOOL_NAME = 'call_agent';
export const MCP_CREATE_AGENT_TOOL_NAME = 'create_agent';

/**
 * Migration report tools. Reading needs the `breakingChanges:list` scope; a fix or a status
 * needs `breakingChanges:migrate`.
 */
export const MCP_GET_MIGRATION_REPORT_TOOL_NAME = 'get_migration_report';
export const MCP_GET_MIGRATION_FINDINGS_TOOL_NAME = 'get_migration_findings';
export const MCP_MIGRATE_WORKFLOW_TOOL_NAME = 'migrate_workflow';
export const MCP_SET_MIGRATION_FINDING_STATUS_TOOL_NAME = 'set_migration_finding_status';

/**
 * Custom MCP server tools. Reading needs `mcpServer:read`; editing and publishing need
 * `mcpServer:write`.
 */
export const MCP_LIST_CUSTOM_MCP_SERVERS_TOOL_NAME = 'list_custom_mcp_servers';
export const MCP_GET_CUSTOM_MCP_SERVER_TOOL_NAME = 'get_custom_mcp_server';
export const MCP_CREATE_CUSTOM_MCP_SERVER_TOOL_NAME = 'create_custom_mcp_server';
export const MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_NAME = 'update_custom_mcp_server';
export const MCP_PUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME = 'publish_custom_mcp_server';
export const MCP_UNPUBLISH_CUSTOM_MCP_SERVER_TOOL_NAME = 'unpublish_custom_mcp_server';
export const MCP_DELETE_CUSTOM_MCP_SERVER_TOOL_NAME = 'delete_custom_mcp_server';
export const MCP_LIST_CUSTOM_MCP_SERVER_TOOL_CANDIDATES_TOOL_NAME =
	'list_custom_mcp_server_tool_candidates';
export const MCP_ADD_CUSTOM_MCP_SERVER_WORKFLOW_TOOLS_TOOL_NAME =
	'add_custom_mcp_server_workflow_tools';
export const MCP_ADD_CUSTOM_MCP_SERVER_AGENT_TOOL_NAME = 'add_custom_mcp_server_agent_tool';
export const MCP_ADD_CUSTOM_MCP_SERVER_NODE_TOOL_NAME = 'add_custom_mcp_server_node_tool';
export const MCP_UPDATE_CUSTOM_MCP_SERVER_TOOL_ITEM_NAME = 'update_custom_mcp_server_tool';
export const MCP_REMOVE_CUSTOM_MCP_SERVER_TOOL_NAME = 'remove_custom_mcp_server_tool';

export { SUPPORTED_PRODUCTION_MCP_TRIGGERS };

/**
 * All triggers supported for MCP (production + manual mode)
 */
export const SUPPORTED_MCP_TRIGGERS = {
	...SUPPORTED_PRODUCTION_MCP_TRIGGERS,
	[MANUAL_TRIGGER_NODE_TYPE]: 'Manual Trigger',
};
