export const MCP_AGENT_SCOPES = ['agent:read', 'agent:write', 'agent:execute'] as const;

export const MCP_SKILL_SCOPES = ['skill:read', 'skill:write'] as const;

export const MCP_PREFERENCE_SCOPES = ['aiPreference:read', 'aiPreference:write'] as const;

/**
 * OAuth scopes a user can grant to an MCP client on the consent screen for
 * the instance-level MCP server. Each scope gates a set of MCP tools; the
 * mapping lives in the MCP module (`mcp-scopes.ts` in the cli package).
 * Shared FE/BE so the consent picker and enforcement cannot drift.
 */
export const MCP_INSTANCE_SCOPES = [
	'workflow:read',
	'workflow:write',
	'workflow:execute',
	'execution:read',
	...MCP_AGENT_SCOPES,
	...MCP_SKILL_SCOPES,
	'credential:read',
	'credential:update',
	'dataTable:read',
	'dataTable:write',
	'project:read',
	'project:write',
	'tag:read',
	'communityPackage:install',
	...MCP_PREFERENCE_SCOPES,
	'breakingChanges:list',
	'breakingChanges:migrate',
	'aiGateway:token',
] as const;

export type McpScope = (typeof MCP_INSTANCE_SCOPES)[number];

/**
 * Scopes the consent screen offers only when the client names them in its
 * authorization request. A client that asks for no scopes never gets them.
 * `aiGateway:token` lets a client spend the user's Gateway credits from outside n8n.
 */
export const MCP_GATEWAY_TOKEN_SCOPE = 'aiGateway:token' satisfies McpScope;

export const MCP_REQUEST_ONLY_SCOPES = [
	MCP_GATEWAY_TOKEN_SCOPE,
] as const satisfies readonly McpScope[];

/**
 * Who can let an app outside n8n use Gateway credits through an MCP OAuth connection.
 * `admins` means users whose role has the `mcp:gatewayCredits` scope: the owner, admins
 * and custom roles that include it.
 */
export const MCP_GATEWAY_CREDITS_ACCESS = ['off', 'admins', 'everyone'] as const;

export type McpGatewayCreditsAccess = (typeof MCP_GATEWAY_CREDITS_ACCESS)[number];

export const MCP_GATEWAY_CREDITS_DEFAULT_ACCESS: McpGatewayCreditsAccess = 'admins';

/** Daily Gateway credits spend, in USD, of each user's apps outside n8n. */
export const MCP_GATEWAY_CREDITS_DEFAULT_DAILY_LIMIT_USD = 5;

/** The most redirect URIs an admin can allowlist for apps outside n8n on other servers. */
export const MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS = 20;

export type McpClientType = 'cli' | 'ide' | 'editor' | 'assistant';

/** Known client brands, used by the FE to pick the logo shown next to a client. */
export type McpClientBrandName = 'claude' | 'cursor' | 'vscode' | 'openai' | 'mistral';

/**
 * Client names are free-form (self-reported at OAuth registration), so known
 * clients are recognized by name patterns. First match wins: more specific
 * patterns (e.g. "Claude Code") must come before broader ones ("Claude").
 * Shared FE/BE so the type shown in the clients table and the server-side
 * type filter cannot drift.
 */
export const MCP_CLIENT_BRAND_MATCHERS: ReadonlyArray<{
	pattern: RegExp;
	brand: McpClientBrandName;
	type: McpClientType;
}> = [
	{ pattern: /claude[ -]?code/i, brand: 'claude', type: 'cli' },
	{ pattern: /claude/i, brand: 'claude', type: 'assistant' },
	{ pattern: /cursor/i, brand: 'cursor', type: 'ide' },
	{ pattern: /(visual studio code|vs ?code)/i, brand: 'vscode', type: 'editor' },
	{ pattern: /codex/i, brand: 'openai', type: 'cli' },
	{ pattern: /chatgpt|openai/i, brand: 'openai', type: 'assistant' },
	{ pattern: /mistral|\bvibe\b/i, brand: 'mistral', type: 'assistant' },
];

export function getMcpClientType(clientName: string): McpClientType | null {
	return MCP_CLIENT_BRAND_MATCHERS.find(({ pattern }) => pattern.test(clientName))?.type ?? null;
}

export function getMcpClientBrand(clientName: string): McpClientBrandName | null {
	return MCP_CLIENT_BRAND_MATCHERS.find(({ pattern }) => pattern.test(clientName))?.brand ?? null;
}

/**
 * Client-type buckets offered by the connected-clients filter (per design),
 * coarser than the derived brand types shown in the table rows.
 */
export const MCP_CLIENT_TYPE_FILTERS = ['ide', 'cli', 'web'] as const;

export type McpClientTypeFilter = (typeof MCP_CLIENT_TYPE_FILTERS)[number];

export const MCP_CLIENT_TYPE_FILTER_BUCKETS: Record<McpClientTypeFilter, McpClientType[]> = {
	ide: ['ide', 'editor'],
	cli: ['cli'],
	web: ['assistant'],
};

/** Date buckets for the "Connected" filter, applied to the consent's grantedAt. */
export const MCP_CLIENT_CONNECTED_PERIODS = ['last7', 'last30', 'older'] as const;

export type McpClientConnectedPeriod = (typeof MCP_CLIENT_CONNECTED_PERIODS)[number];
