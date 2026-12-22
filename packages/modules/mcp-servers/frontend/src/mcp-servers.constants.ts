export const MCP_SERVERS_LIST_VIEW = 'McpServersListView';
export const PROJECT_MCP_SERVERS = 'ProjectMcpServers';
export const MCP_SERVER_VIEW = 'McpServerView';
export const MCP_SERVER_CONNECTIONS_VIEW = 'McpServerConnectionsView';
export const MCP_SERVER_LOGS_VIEW = 'McpServerLogsView';
export const MCP_SERVER_APP_VIEW = 'McpServerAppView';
export const MCP_SERVER_SHARE_VIEW = 'McpServerShareView';
export const MCP_SERVERS_SETTINGS_VIEW = 'McpServersSettings';

/** The share page of a server is `<editor>/mcp-share/<slug>`. Anyone with the link can open it. */
export const MCP_SERVER_SHARE_PATH = '/mcp-share';

/**
 * The settings page of the instance MCP. A module cannot import another module, so this
 * repeats the route name of `@n8n/frontend-module-mcp`.
 */
export const MCP_SETTINGS_ROUTE = 'McpSettings';

/** Per-user callout key for the dismissible built-in n8n MCP banner on the MCP list. */
export const BUILT_IN_MCP_BANNER_CALLOUT = 'mcpServersBuiltInBanner';

/** Documentation link shown in the Help control of the server header. */
export const MCP_SERVERS_DOCS_URL = 'https://docs.n8n.io/connect/connect-to-n8n-mcp-server';
