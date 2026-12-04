/**
 * Types of the n8n Connectors REST API (`/api/*`). Shared by the server and the UI.
 * All endpoints except `/api/auth/*` need a signed-in session.
 */
import type { MergeError, Provenance, RemovedItem } from './merge';
import type { Action, AuthMethod, McpBinding, ProxyConfig } from './schema';

export type IsoDate = string;

// ---- Auth -------------------------------------------------------------------

export interface UserDto {
	id: string;
	email: string;
	role: 'owner' | 'member';
}

/** GET /api/auth/status */
export interface AuthStatusDto {
	setupRequired: boolean;
	user: UserDto | null;
}

/** POST /api/auth/setup (only when setupRequired), POST /api/auth/login → UserDto */
export interface CredentialsBody {
	email: string;
	password: string;
}
// POST /api/auth/logout → 204

// ---- Registries ---------------------------------------------------------------

export interface RegistryEndpointDto {
	id: string;
	name: string;
	url: string;
	priority: number;
	enabled: boolean;
	/** The default n8n registry. It cannot be removed. */
	builtIn: boolean;
	lastFetchedAt: IsoDate | null;
	/** The error of the last fetch of the whole endpoint, for example a 404 on index.json. */
	lastError: string | null;
	/** Entries that failed to load in the last fetch. */
	entryErrors: Array<{ slug: string; message: string }>;
	entryCount: number;
}

// GET    /api/registries → RegistryEndpointDto[]
// POST   /api/registries (owner) CreateRegistryBody → RegistryEndpointDto
// PATCH  /api/registries/:id (owner) UpdateRegistryBody → RegistryEndpointDto
// DELETE /api/registries/:id (owner, not built-in) → 204
// POST   /api/registries/refresh (owner) → RegistryEndpointDto[]
export interface CreateRegistryBody {
	name: string;
	url: string;
	priority: number;
}
export type UpdateRegistryBody = Partial<CreateRegistryBody & { enabled: boolean }>;

// ---- Catalog ------------------------------------------------------------------

export interface IntegrationSummaryDto {
	slug: string;
	title: string;
	description: string;
	version: string;
	iconUrl: string | null;
	source: Provenance;
	patchedBy: Provenance[];
	actionCount: number;
	hasMcp: boolean;
	hasProxy: boolean;
}

/** GET /api/catalog */
export interface CatalogDto {
	integrations: IntegrationSummaryDto[];
	hidden: Array<{ slug: string; by: Provenance }>;
	errors: MergeError[];
}

export interface CatalogActionDto {
	name: string;
	/** Name of the tool in MCP, for example `github__list_issues`. */
	toolName: string;
	group: string;
	title: string;
	description: string;
	annotations: Action['annotations'];
	input: Action['input'];
	method: Action['request']['method'];
	path: string;
	origin: Provenance;
	change: 'original' | 'added' | 'replaced';
}

/** GET /api/catalog/:slug */
export interface IntegrationDetailDto extends IntegrationSummaryDto {
	/** `null` for an integration with only an MCP server. */
	baseUrl: string | null;
	allowedHosts: string[];
	auth: AuthMethod[];
	actions: CatalogActionDto[];
	removedActions: RemovedItem[];
	mcp: McpBinding | null;
	mcpRemovedBy: Provenance | null;
	removedMcpTools: RemovedItem[];
	proxy: (ProxyConfig & { toolName: string }) | null;
	/**
	 * Name of the credential type that n8n generates for each API key auth method.
	 * n8n generates no credential type for OAuth sign-ins.
	 */
	n8nCredentialTypes: Record<string, string>;
}

// POST /api/upstream-oauth/start StartUpstreamOAuthBody → StartUpstreamOAuthResultDto
// GET  /oauth/upstream/callback: the authorization server sends the browser here. The server
//      then redirects to `returnPath` with `?oauth=connected&connection=<id>` or `?oauthError=<message>`.
/** Starts the sign-in to a service whose MCP server uses OAuth (auth method type `mcpOAuth`). */
export interface StartUpstreamOAuthBody {
	integrationSlug: string;
	authMethodId: string;
	name?: string;
	/** Set to complete a connect link with the new connection. */
	connectLinkCode?: string;
	/** A path of the UI, for example `/connections`. */
	returnPath: string;
}

export interface StartUpstreamOAuthResultDto {
	/** Send the browser here. */
	authorizationUrl: string;
}

// ---- Connections ----------------------------------------------------------------

export interface ConnectionSourceRefDto {
	instanceId: string;
	instanceName: string;
	credentialId: string;
	credentialName: string;
}

export interface ConnectionDto {
	id: string;
	name: string;
	integrationSlug: string;
	authMethodId: string;
	source: 'manual' | 'n8n';
	sourceRef: ConnectionSourceRefDto | null;
	/** Values of the fields that are not secret. */
	fields: Record<string, string>;
	/** Names of the secret fields that have a value. Secret values are never returned. */
	secretFieldsSet: string[];
	lastTestedAt: IsoDate | null;
	lastTestStatus: 'ok' | 'error' | null;
	lastTestError: string | null;
	/**
	 * Tool calls use the active connection of the integration. An integration has at
	 * most one active connection. With none, its tools are turned off.
	 */
	isActive: boolean;
	createdAt: IsoDate;
}

// GET    /api/connections → ConnectionDto[]
// POST   /api/connections CreateConnectionBody → ConnectionDto
// PATCH  /api/connections/:id UpdateConnectionBody → ConnectionDto
// DELETE /api/connections/:id → 204
// POST   /api/connections/:id/test → TestResultDto
// GET    /api/connections/:id/mcp-tools → UpstreamMcpToolDto[]
export interface CreateConnectionBody {
	name: string;
	integrationSlug: string;
	authMethodId: string;
	data: Record<string, string>;
}

export interface UpdateConnectionBody {
	name?: string;
	/** `true` makes this the active connection of its integration and turns the others off. */
	isActive?: boolean;
	/** Merged into the stored data. An empty string for a secret field keeps the stored value. */
	data?: Record<string, string>;
}

export interface TestResultDto {
	ok: boolean;
	message: string | null;
}

export interface UpstreamMcpToolDto {
	/** Upstream tool name, for example `search_code`. */
	name: string;
	/** Name of the tool in MCP, for example `github__mcp__search_code`. */
	toolName: string;
	description: string;
	/** Whether the manifest's include and exclude lists expose the tool. */
	exposed: boolean;
}

// ---- n8n instances ---------------------------------------------------------------

export interface N8nInstanceDto {
	id: string;
	name: string;
	url: string;
	/** `oauth`: the user signed in to n8n and allowed access. `apiKey`: an n8n API key. */
	authType: 'apiKey' | 'oauth';
	createdAt: IsoDate;
}

// GET    /api/n8n-instances → N8nInstanceDto[]
// POST   /api/n8n-instances/start-oauth StartN8nInstanceOAuthBody → StartUpstreamOAuthResultDto
//        The browser signs in to n8n and allows access. The callback returns to
//        `returnPath` with `?oauth=connected&instance=<id>` or `?oauthError=<message>`.
// POST   /api/n8n-instances CreateN8nInstanceBody → N8nInstanceDto (with an API key)
// DELETE /api/n8n-instances/:id → 204
// POST   /api/n8n-instances/:id/test → TestResultDto
// GET    /api/n8n-instances/:id/credentials → N8nCredentialDto[]
// POST   /api/n8n-instances/:id/import ImportCredentialsBody → ImportResultDto
export interface CreateN8nInstanceBody {
	name: string;
	url: string;
	apiKey: string;
}

export interface StartN8nInstanceOAuthBody {
	url: string;
	/** Defaults to the host of the URL. */
	name?: string;
	/** Set to sign in again for an existing instance. */
	instanceId?: string;
	/** A path of the UI to return to. Defaults to `/connections`. */
	returnPath?: string;
}

/** An n8n credential whose type n8n generated from a manifest in the catalog. */
export interface N8nCredentialDto {
	id: string;
	name: string;
	type: string;
	integrationSlug: string;
	authMethodId: string;
	/** The connection that was imported from this credential, if any. */
	importedConnectionId: string | null;
}

export interface ImportCredentialsBody {
	credentialIds: string[];
}

export interface ImportResultDto {
	imported: Array<{ connection: ConnectionDto; test: TestResultDto }>;
	errors: Array<{ credentialId: string; message: string }>;
}

// ---- Tools and their switches -------------------------------------------------------

export type ToolKind = 'action' | 'mcp' | 'proxy';

export interface IntegrationToolDto {
	/** `action:<name>`, `mcp:<name>` or `proxy`. Unique in the integration. */
	key: string;
	/** Name of the tool for agents, for example `github__list_issues`. */
	toolName: string;
	kind: ToolKind;
	title: string;
	description: string;
	/** `null` when unknown, for example for an upstream MCP tool known only by name. */
	readOnly: boolean | null;
	enabled: boolean;
	/** `false` for upstream MCP tools known only by name, because the service is not connected. */
	detailsKnown: boolean;
}

export interface IntegrationToolsDto {
	integrationSlug: string;
	/** `true` when the integration has an active connection. */
	connected: boolean;
	activeConnectionId: string | null;
	/** All connections of the integration, active or not. */
	connectionCount: number;
	tools: IntegrationToolDto[];
	/** Why the upstream MCP tools could not be listed, if they could not. */
	mcpError: string | null;
}

// GET /api/tools?integration=<slug> → IntegrationToolsDto
// PUT /api/tools/settings UpdateToolSettingsBody → IntegrationToolsDto
export interface UpdateToolSettingsBody {
	integrationSlug: string;
	changes: Array<{ key: string; enabled: boolean }>;
}

// ---- Connect links --------------------------------------------------------------------

/** A link that an agent gives to the user, to connect a service in the browser. */
export interface ConnectLinkDto {
	integrationSlug: string;
	integrationTitle: string;
	iconUrl: string | null;
	expiresAt: IsoDate;
	status: 'pending' | 'used' | 'expired';
	/** The active connection that a new connection from this link replaces. */
	activeConnectionName: string | null;
}

// GET  /api/connect-links/:code → ConnectLinkDto (the link must belong to the signed-in user)
// POST /api/connect-links/:code/complete CompleteConnectLinkBody → CompleteConnectLinkResultDto
export type CompleteConnectLinkBody =
	| { mode: 'manual'; name?: string; authMethodId: string; data: Record<string, string> }
	| { mode: 'n8n'; instanceId: string; credentialId: string };

export interface CompleteConnectLinkResultDto {
	connection: ConnectionDto;
	test: TestResultDto;
}

// ---- Agents: MCP endpoint, OAuth and personal tokens --------------------------------------

/** GET /api/mcp-info */
export interface McpInfoDto {
	/** The URL to add to an agent. */
	mcpUrl: string;
}

/** A pending OAuth authorization, shown on the approve page. */
export interface OAuthRequestDto {
	id: string;
	clientName: string;
	redirectUri: string;
	expiresAt: IsoDate;
}

// GET  /api/oauth/requests/:id → OAuthRequestDto
// POST /api/oauth/requests/:id/approve → OAuthDecisionDto
// POST /api/oauth/requests/:id/deny → OAuthDecisionDto
export interface OAuthDecisionDto {
	/** Send the browser here to finish the flow in the agent. */
	redirectUrl: string;
}

/** An agent (OAuth client) with active tokens for the user. */
export interface AgentDto {
	clientId: string;
	name: string;
	redirectUris: string[];
	connectedAt: IsoDate;
	lastUsedAt: IsoDate | null;
}

// GET    /api/agents → AgentDto[]
// DELETE /api/agents/:clientId → 204 (deletes the agent's tokens for the user)

export interface PersonalTokenDto {
	id: string;
	name: string;
	/** The first characters of the token, to recognize it. */
	prefix: string;
	createdAt: IsoDate;
	lastUsedAt: IsoDate | null;
}

export interface CreatedPersonalTokenDto extends PersonalTokenDto {
	/** The plain token. It is shown only once. */
	token: string;
}

// GET    /api/personal-tokens → PersonalTokenDto[]
// POST   /api/personal-tokens CreatePersonalTokenBody → CreatedPersonalTokenDto
// DELETE /api/personal-tokens/:id → 204
export interface CreatePersonalTokenBody {
	name: string;
}

// ---- Activity -----------------------------------------------------------------------

export interface ToolCallDto {
	id: string;
	/** The OAuth client name, or "Token: <name>" for a personal access token. */
	agentName: string;
	tool: string;
	integrationSlug: string | null;
	connectionId: string | null;
	status: 'success' | 'error';
	durationMs: number;
	error: string | null;
	createdAt: IsoDate;
}

// GET /api/activity?agent=&status=&limit= → ToolCallDto[] (newest first, default limit 100)

/** The body of every error response. */
export interface ApiErrorDto {
	message: string;
}
