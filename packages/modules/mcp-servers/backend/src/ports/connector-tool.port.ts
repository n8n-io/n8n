import type { McpServerConnector, McpServerConnectorConnection } from '@n8n/api-types';
import type { User } from '@n8n/db';

export type ConnectorToolRefusal = 'credential_unavailable';

export type ConnectorToolCheck = { ok: true } | { ok: false; message: string };

/** The JSON schema of a tool input, as the MCP server sends it. */
export type ConnectorToolInputSchema = { type: 'object'; [key: string]: unknown };

/** One tool of the MCP server of a connector, with its name, text, and schema on that server. */
export interface ConnectorTool {
	name: string;
	description: string;
	inputSchema: ConnectorToolInputSchema;
	/** The MCP annotations of the tool, as the MCP server sends them. */
	annotations?: Record<string, unknown>;
	/** From the annotations of the tool, or else from words in its name such as `get`. */
	category: 'read' | 'write';
}

/** Every tool of an MCP server and its instructions for AI clients, or why n8n could not connect. */
export type ConnectorDiscovery =
	| { status: 'connected'; tools: ConnectorTool[]; instructions?: string }
	| { status: 'disconnected'; message: string };

/** The result of the MCP server. The runtime gives it to the AI client as it is. */
export interface ConnectorToolResult {
	content: unknown[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
}

export type ConnectorToolCallResult =
	| { status: 'success'; result: ConnectorToolResult }
	| { status: 'unknown_tool' }
	/** n8n could not connect to the MCP server, for example because the sign-in expired. */
	| { status: 'disconnected'; message: string }
	| { status: 'error'; message: string };

/**
 * Calls the tools of a connector. `key` names a connection that the adapter can keep open
 * between requests. A connector that changes gets a new key, and so a new connection.
 */
export abstract class ConnectorToolPort {
	/** Whether `user` can add the connector to a server of the project. */
	abstract check(
		user: User,
		projectId: string,
		connector: McpServerConnector,
	): Promise<ConnectorToolCheck>;

	abstract unavailableReason(
		projectId: string,
		connector: McpServerConnector,
	): Promise<ConnectorToolRefusal | null>;

	/** The name of the credential of the connector, if the project can use it. */
	abstract credentialName(projectId: string, connector: McpServerConnector): Promise<string | null>;

	/**
	 * Connects once and lists every tool of the MCP server, with the instructions that the server
	 * sends to AI clients. `user` must be able to use the credential. The connection does not stay
	 * open.
	 */
	abstract discover(
		user: User,
		projectId: string,
		connection: McpServerConnectorConnection,
	): Promise<ConnectorDiscovery>;

	/** Calls a tool by its name on the MCP server. A tool that the permissions block does not run. */
	abstract callTool(
		key: string,
		projectId: string,
		connector: McpServerConnector,
		toolName: string,
		input: Record<string, unknown>,
	): Promise<ConnectorToolCallResult>;
}
