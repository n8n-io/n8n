import type { IconName } from '@n8n/design-system';

export const MCP_ENDPOINT = 'mcp-server/http';
export const MCP_DOCS_PAGE_URL = 'https://docs.n8n.io/connect/connect-to-n8n-mcp-server';
/** ChatGPT page where a user adds a custom MCP server as a plugin. */
export const CHATGPT_PLUGINS_URL = 'https://chatgpt.com/plugins';

// The consent picker uses the resource part of `instance:resource:action`.
export const MCP_SCOPE_GROUPS: Array<{ key: string; resources: readonly string[] }> = [
	{ key: 'workflows', resources: ['workflow', 'tag', 'workflowTags'] },
	{ key: 'executions', resources: ['execution', 'executionTags', 'testRun'] },
	{ key: 'agents', resources: ['agent'] },
	{ key: 'apps', resources: ['app'] },
	{ key: 'knowledge', resources: ['knowledge'] },
	{ key: 'skills', resources: ['skill'] },
	{ key: 'mcpServers', resources: ['mcpServer'] },
	{ key: 'credentials', resources: ['credential'] },
	{ key: 'dataTables', resources: ['dataTable', 'dataTableRow', 'dataTableColumn'] },
	{ key: 'projectsAndFolders', resources: ['project', 'folder'] },
	{ key: 'usersAndRoles', resources: ['user', 'role', 'roleMappingRule'] },
	{ key: 'environments', resources: ['sourceControl', 'promotions', 'variable'] },
	{
		key: 'administration',
		resources: [
			'securityAudit',
			'securitySettings',
			'saml',
			'oidc',
			'otel',
			'ldap',
			'eventBusDestination',
			'insights',
			'modelUsage',
			'workersView',
			'nodeTypePolicy',
			'credentialTypePolicy',
			'executionLimit',
		],
	},
	{ key: 'communityNodes', resources: ['communityPackage'] },
	{ key: 'preferences', resources: ['aiPreference'] },
	{ key: 'migrationReport', resources: ['breakingChanges'] },
];

/** Icons per scope resource prefix, shown in the client details modal. */
export const MCP_SCOPE_RESOURCE_ICONS: Record<string, IconName> = {
	workflow: 'workflow',
	execution: 'history',
	agent: 'robot',
	skill: 'graduation-cap',
	mcpServer: 'mcp',
	credential: 'key-round',
	dataTable: 'table',
	project: 'folder',
	tag: 'tags',
	communityPackage: 'package-open',
	aiPreference: 'sliders-horizontal',
	breakingChanges: 'list-checks',
};
export const MCP_SETTINGS_VIEW = 'McpSettings';
export const MCP_CLIENTS_VIEW = 'McpSettingsClients';
export const MCP_STORE = 'mcp';

export const LOADING_INDICATOR_TIMEOUT = 200;
export const MCP_TOOLTIP_DELAY = 100;

/** How many of the user's own connected clients the settings overview previews inline. */
export const MCP_CLIENTS_PREVIEW_LIMIT = 3;

export const MCP_CONNECT_POPOVER_WIDTH = 460;

export const UNKNOWN_COUNT_VALUE = '—';
