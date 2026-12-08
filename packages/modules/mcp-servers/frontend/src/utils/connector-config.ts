import {
	isReservedMcpServerToolName,
	MCP_SERVER_CONNECTOR_NAME_MAX_LENGTH,
	MCP_SERVER_CONNECTOR_TITLE_MAX_LENGTH,
	mcpServerConnectorToolName,
	mcpServerToolNameFromTitle,
	uniqueMcpServerToolName,
	type AgentJsonMcpServerConfig,
	type McpRegistryServerResponse,
	type McpServerConnector,
	type McpServerConnectorConnection,
	type McpServerConnectorTool,
	type McpServerToolResponse,
	type McpToolPermissions,
} from '@n8n/api-types';
import type {
	SlotMcpToolPermissionsTool,
	SlotNodeToolSettingsProps,
} from '@n8n/frontend-module-sdk';

type INode = SlotNodeToolSettingsProps['initialNode'];

/** A new connector allows its read-only tools and blocks the tools that can change data. */
export const NEW_CONNECTOR_PERMISSIONS: McpToolPermissions = {
	categories: { read: 'always_allow', write: 'blocked' },
};

const FALLBACK_CONNECTOR_NAME = 'connector';

/**
 * The connector name for a title, for example `notion` for "Notion". AI clients see it in front
 * of each tool of the connector. A taken name gets `_2`, `_3`, and so on.
 */
export function connectorName(title: string, taken: ReadonlySet<string>): string {
	const base =
		mcpServerToolNameFromTitle(title)
			.slice(0, MCP_SERVER_CONNECTOR_NAME_MAX_LENGTH)
			.replace(/_+$/, '') || FALLBACK_CONNECTOR_NAME;
	const isTaken = (name: string) => taken.has(name) || isReservedMcpServerToolName(name);
	if (!isTaken(base)) return base;
	for (let n = 2; ; n++) {
		const suffix = `_${n}`;
		const candidate = `${base.slice(0, MCP_SERVER_CONNECTOR_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
		if (!isTaken(candidate)) return candidate;
	}
}

/**
 * The connector of an MCP server from the connector setup of the agent builder. The setup also
 * sends fields of an agent, such as a connection timeout. A connector does not keep them.
 */
export function toConnector(name: string, server: AgentJsonMcpServerConfig): McpServerConnector {
	const nodeTypeName = server.metadata?.nodeTypeName;
	const title = connectorTitle(server.name);
	return {
		name,
		url: server.url,
		transport: server.transport,
		authentication: server.authentication,
		...(server.credential && { credential: server.credential }),
		...((nodeTypeName || title) && {
			metadata: { ...(nodeTypeName && { nodeTypeName }), ...(title && { title }) },
		}),
		toolPermissions: server.toolPermissions ?? NEW_CONNECTOR_PERMISSIONS,
	};
}

/** The title that the builder typed, as a connector keeps it. Empty when there is none. */
export function connectorTitle(typed: string): string {
	return typed.trim().slice(0, MCP_SERVER_CONNECTOR_TITLE_MAX_LENGTH).trim();
}

/** The first credential type of the server. The connector setup asks for the credential itself. */
export function defaultAuthentication(server: McpRegistryServerResponse): string {
	return server.credentials[0]?.credentialType ?? 'none';
}

/** The MCP Client node. Its form sets the connection of a connector that is not in the registry. */
export const MCP_CLIENT_NODE_TYPE = '@n8n/n8n-nodes-langchain.mcpClientTool';

/** The connector keeps the tool permissions and the timeout itself, so the form does not show them. */
export const MCP_CLIENT_HIDDEN_PARAMETERS = ['include', 'includeTools', 'excludeTools', 'options'];

/** The credential type of each authentication of the MCP Client node. */
const CREDENTIAL_TYPES: Record<string, string> = {
	bearerAuth: 'httpBearerAuth',
	headerAuth: 'httpHeaderAuth',
	multipleHeadersAuth: 'httpMultipleHeadersAuth',
	mcpOAuth2Api: 'mcpOAuth2Api',
	oAuth2Api: 'oAuth2Api',
};

function credentialType(authentication: string): string | undefined {
	return CREDENTIAL_TYPES[authentication];
}

function stringParameter(node: INode, name: string): string {
	const value = node.parameters[name];
	return typeof value === 'string' ? value.trim() : '';
}

/** The MCP Client node that the form of a connector shows. */
export function connectionToNode(
	connection: McpServerConnectorConnection,
	name: string,
	typeVersion: number,
): INode {
	const type = credentialType(connection.authentication);
	return {
		id: name,
		name,
		type: MCP_CLIENT_NODE_TYPE,
		typeVersion,
		position: [0, 0],
		parameters: {
			endpointUrl: connection.url,
			serverTransport: connection.transport === 'sse' ? 'sse' : 'httpStreamable',
			authentication: connection.authentication,
		},
		...(type &&
			connection.credential && {
				credentials: { [type]: { id: connection.credential, name: connection.credential } },
			}),
	};
}

/** The connection of the MCP Client node. Only the credential of the selected authentication counts. */
export function nodeToConnection(node: INode): McpServerConnectorConnection {
	const authentication = stringParameter(node, 'authentication') || 'none';
	const type = credentialType(authentication);
	const credential = type ? node.credentials?.[type]?.id : undefined;
	return {
		url: stringParameter(node, 'endpointUrl'),
		transport: node.parameters.serverTransport === 'sse' ? 'sse' : 'streamableHttp',
		authentication,
		...(credential && { credential }),
	};
}

/** Whether the connection has what n8n needs to connect: a fixed URL, and a credential if needed. */
export function isConnectionComplete(connection: McpServerConnectorConnection): boolean {
	if (!connection.url || connection.url.startsWith('=')) return false;
	return credentialType(connection.authentication) === undefined || Boolean(connection.credential);
}

export function sameConnection(
	a: McpServerConnectorConnection,
	b: McpServerConnectorConnection,
): boolean {
	return (
		a.url === b.url &&
		a.transport === b.transport &&
		a.authentication === b.authentication &&
		(a.credential ?? null) === (b.credential ?? null)
	);
}

/**
 * A title for the MCP server at `url`, from its host name without the `www`, `mcp` and `api`
 * labels: "Linear" for `https://mcp.linear.app/mcp`.
 */
export function titleFromUrl(url: string): string {
	let hostname: string;
	try {
		hostname = new URL(url).hostname;
	} catch {
		return '';
	}
	// An IP address names no service.
	if (/^[\d.]+$/.test(hostname) || hostname.startsWith('[')) return '';
	const labels = hostname.split('.');
	const label = labels.find((part, index) =>
		index < labels.length - 1 ? !['www', 'mcp', 'api'].includes(part) : true,
	);
	if (!label) return '';
	return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The tools of the MCP server, as the tool permission editor lists them. */
export function toPermissionTools(tools: McpServerConnectorTool[]): SlotMcpToolPermissionsTool[] {
	return tools.map(({ name, description, category }) => ({
		id: name,
		name,
		description,
		category,
	}));
}

/** Whether the permissions allow a tool: its own permission, or else the one of its category. */
export function isConnectorToolAllowed(
	permissions: McpToolPermissions,
	tool: McpServerConnectorTool,
): boolean {
	const own =
		permissions.tools && Object.hasOwn(permissions.tools, tool.name)
			? permissions.tools[tool.name]
			: undefined;
	return (own ?? permissions.categories[tool.category]) === 'always_allow';
}

/** The tools of a connector that its permissions allow, from the tool list of its last save. */
export function allowedConnectorTools(tool: McpServerToolResponse): McpServerConnectorTool[] {
	const permissions = tool.connector?.toolPermissions;
	if (!permissions) return [];
	return (tool.connectorTools ?? []).filter((item) => isConnectorToolAllowed(permissions, item));
}

/** The names of a group of tools that AI clients see. A group without `connector` is the server's. */
export interface ExposedToolGroup {
	connector?: string;
	/** The title that the builder gave the connector. */
	title?: string;
	names: string[];
}

/**
 * The names of the tools that AI clients see: the tools of the server, then the allowed tools of
 * each connector. The names follow the rules of `tools/list`, so a taken name gets a suffix.
 * Skills are resources, not tools.
 */
export function exposedToolGroups(tools: McpServerToolResponse[]): ExposedToolGroup[] {
	const ownNames = tools
		.filter((tool) => tool.kind !== 'skill' && tool.kind !== 'connector')
		.map((tool) => tool.toolName);
	const taken = new Set(ownNames);
	const groups: ExposedToolGroup[] = ownNames.length > 0 ? [{ names: ownNames }] : [];
	for (const tool of tools) {
		const connector = tool.connector;
		if (tool.kind !== 'connector' || !connector) continue;
		const names = allowedConnectorTools(tool).map((item) => {
			const name = uniqueMcpServerToolName(
				mcpServerConnectorToolName(connector.name, item.name),
				taken,
			);
			taken.add(name);
			return name;
		});
		const title = connector.metadata?.title;
		if (names.length > 0)
			groups.push({ connector: connector.name, ...(title && { title }), names });
	}
	return groups;
}

/**
 * The apps that the Connectors row of a server without connectors offers first, in this order.
 * The MCP registry changes over time, so only the apps that it has now show.
 */
export const POPULAR_CONNECTOR_SLUGS = [
	'notion',
	'linear',
	'git-hub',
	'atlassian',
	'airtable',
	'click-up',
] as const;

const QUICK_PICK_COUNT = 5;

/** The servers of the registry with the popular apps first, in their order, then the others. */
export function popularFirst(servers: McpRegistryServerResponse[]): McpRegistryServerResponse[] {
	const rank = (slug: string) => {
		const index = POPULAR_CONNECTOR_SLUGS.findIndex((popular) => popular === slug);
		return index === -1 ? POPULAR_CONNECTOR_SLUGS.length : index;
	};
	return [...servers].sort((a, b) => rank(a.slug) - rank(b.slug));
}

export function popularConnectorServers(
	servers: McpRegistryServerResponse[],
): McpRegistryServerResponse[] {
	return POPULAR_CONNECTOR_SLUGS.flatMap((slug) => {
		const server = servers.find((candidate) => candidate.slug === slug);
		return server ? [server] : [];
	}).slice(0, QUICK_PICK_COUNT);
}
