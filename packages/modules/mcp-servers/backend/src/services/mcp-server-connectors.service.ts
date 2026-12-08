import {
	mcpServerConnectorToolName,
	uniqueMcpServerToolName,
	type McpServerConnector,
	type McpServerToolResponse,
	type McpToolPermissions,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { createHash } from 'node:crypto';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import {
	ConnectorToolPort,
	type ConnectorTool,
	type ConnectorToolCallResult,
	type ConnectorToolRefusal,
} from '../ports/connector-tool.port';
import {
	readConnector,
	readConnectorInstructions,
	readConnectorTools,
} from '../utils/mcp-server-connector';
import { isConnectorDisconnectedLog } from '../utils/mcp-server-connector-log';

/** One tool of a connector. `name` is the name on the MCP server, `exposedName` the name for AI clients. */
export interface ExposedConnectorTool extends ConnectorTool {
	exposedName: string;
	row: McpServerTool;
	connector: McpServerConnector;
}

/** A call of a connector whose credential the project can no longer use is refused. */
export type ConnectorCallResult =
	| ConnectorToolCallResult
	| { status: 'refused'; reason: ConnectorToolRefusal };

/** The saved instructions of the MCP server of a connector. */
export interface ConnectorInstructions {
	connector: McpServerConnector;
	instructions: string;
	/** A tool of the connector, by its name on the MCP server and its name for AI clients. */
	example: { name: string; exposedName: string };
}

/** Whether a row is a tool. A skill row holds a key, and a connector row a connector name. */
export function isToolRow(row: McpServerTool): boolean {
	return row.kind !== 'skill' && row.kind !== 'connector';
}

export function isConnectorRow(row: McpServerTool): boolean {
	return row.kind === 'connector';
}

/**
 * A changed connector gets a new key, so the adapter opens a new connection for it. The title only
 * labels the connector for people, so a new title keeps the connection.
 */
function connectionKey(row: McpServerTool, connector: McpServerConnector): string {
	const { metadata, ...settings } = connector;
	const hash = createHash('sha256')
		.update(JSON.stringify({ ...settings, nodeTypeName: metadata?.nodeTypeName }))
		.digest('base64url')
		.slice(0, 16);
	return `${row.id}:${hash}`;
}

/** The permission of the tool itself, or else the permission of its category. */
function isAllowed(permissions: McpToolPermissions, tool: ConnectorTool): boolean {
	const own =
		permissions.tools && Object.hasOwn(permissions.tools, tool.name)
			? permissions.tools[tool.name]
			: undefined;
	return (own ?? permissions.categories[tool.category]) === 'always_allow';
}

/**
 * The tools that the connectors of a server give to AI clients. They come from the tool lists
 * that builders saved, so n8n connects to the MCP server of a connector only to call its tools.
 */
@Service()
export class McpServerConnectorsService {
	constructor(
		private readonly connectors: ConnectorToolPort,
		private readonly tools: McpServerToolRepository,
		private readonly toolCalls: McpServerToolCallRepository,
	) {}

	/**
	 * The tools, where each connector whose last call could not connect says when. A save after
	 * that call, for example with a new sign-in, clears it.
	 */
	async withConnectionStatus(
		serverId: string,
		tools: McpServerToolResponse[],
	): Promise<McpServerToolResponse[]> {
		const connectorIds = tools.filter(({ kind }) => kind === 'connector').map(({ id }) => id);
		if (connectorIds.length === 0) return tools;
		const lastCalls = await this.toolCalls.lastCallsOfTools(serverId, connectorIds);
		return tools.map((tool) => {
			const last = lastCalls.get(tool.id);
			const failed =
				last?.status === 'error' &&
				isConnectorDisconnectedLog(last.errorMessage) &&
				last.startedAt > new Date(tool.updatedAt);
			return failed ? { ...tool, connectorDisconnectedAt: last.startedAt.toISOString() } : tool;
		});
	}

	/** The connector tools of a server, with the same names as in its tool list. */
	async exposedToolsOfServer(server: McpServer): Promise<ExposedConnectorTool[]> {
		const rows = await this.tools.listByServer(server.id);
		return this.exposedTools(rows);
	}

	/**
	 * The allowed tools of the connector rows, in row order. A name of a tool row, or a name that
	 * an earlier connector tool took, gets a suffix.
	 */
	exposedTools(rows: McpServerTool[]): ExposedConnectorTool[] {
		const names = new Set(rows.filter(isToolRow).map((row) => row.toolName));
		return rows.filter(isConnectorRow).flatMap((row) => {
			const connector = readConnector(row.toolData);
			if (!connector) return [];
			return readConnectorTools(row.toolData)
				.filter((tool) => isAllowed(connector.toolPermissions, tool))
				.map((tool) => {
					const exposedName = uniqueMcpServerToolName(
						mcpServerConnectorToolName(connector.name, tool.name),
						names,
					);
					names.add(exposedName);
					return { ...tool, exposedName, row, connector };
				});
		});
	}

	/** The saved instructions of the connectors that give AI clients at least one tool. */
	instructionsOf(rows: McpServerTool[]): ConnectorInstructions[] {
		const exposed = this.exposedTools(rows);
		return rows.filter(isConnectorRow).flatMap((row) => {
			const instructions = readConnectorInstructions(row.toolData);
			const first = exposed.find((tool) => tool.row.id === row.id);
			if (!instructions || !first) return [];
			return [
				{
					connector: first.connector,
					instructions,
					example: { name: first.name, exposedName: first.exposedName },
				},
			];
		});
	}

	async call(
		server: McpServer,
		tool: ExposedConnectorTool,
		input: Record<string, unknown>,
	): Promise<ConnectorCallResult> {
		// The project can lose the credential after a builder saved the connector.
		const refusal = await this.connectors.unavailableReason(server.projectId, tool.connector);
		if (refusal) return { status: 'refused', reason: refusal };
		return await this.connectors.callTool(
			connectionKey(tool.row, tool.connector),
			server.projectId,
			tool.connector,
			tool.name,
			input,
		);
	}
}
