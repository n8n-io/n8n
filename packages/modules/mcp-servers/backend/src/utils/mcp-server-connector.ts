import {
	mcpServerConnectorSchema,
	type McpServerConnector,
	type McpServerConnectorConnection,
	type McpServerConnectorTool,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod';

import type { ConnectorTool } from '../ports/connector-tool.port';

/**
 * The most characters of the instructions of an MCP server that a connector keeps. AI clients
 * read the instructions of every connector of a server when they connect.
 */
export const CONNECTOR_INSTRUCTIONS_MAX_LENGTH = 4_000;

/**
 * What a connector row keeps. `tools` and `instructions` are what the MCP server sent when a
 * builder last saved the connector. AI clients see only these, so a change on the MCP server
 * reaches them only after a builder reviews it and saves the connector again. It is a type, not
 * an interface, so that it fits the JSON column of the row.
 */
export type ConnectorToolData = {
	connector: McpServerConnector;
	tools: ConnectorTool[];
	instructions?: string;
};

const savedToolSchema = z.object({
	name: z.string().min(1),
	description: z.string(),
	inputSchema: z.record(z.unknown()),
	annotations: z.record(z.unknown()).optional(),
	category: z.enum(['read', 'write']),
});

export function readConnector(toolData: unknown): McpServerConnector | null {
	if (!isRecord(toolData)) return null;
	const parsed = mcpServerConnectorSchema.strip().safeParse(toolData.connector);
	return parsed.success ? parsed.data : null;
}

/** The saved tools of a connector row. A tool that does not parse is left out. */
export function readConnectorTools(toolData: unknown): ConnectorTool[] {
	if (!isRecord(toolData) || !Array.isArray(toolData.tools)) return [];
	return toolData.tools.flatMap((item: unknown) => {
		const parsed = savedToolSchema.safeParse(item);
		if (!parsed.success) return [];
		return [
			{ ...parsed.data, inputSchema: { ...parsed.data.inputSchema, type: 'object' as const } },
		];
	});
}

export function readConnectorInstructions(toolData: unknown): string | undefined {
	if (!isRecord(toolData) || typeof toolData.instructions !== 'string') return undefined;
	return toolData.instructions || undefined;
}

export function connectionOf(connector: McpServerConnector): McpServerConnectorConnection {
	const { name: _name, toolPermissions: _permissions, ...connection } = connector;
	return connection;
}

export function connectorToolData(
	connector: McpServerConnector,
	tools: ConnectorTool[],
	instructions?: string,
): ConnectorToolData {
	const text = instructions?.trim().slice(0, CONNECTOR_INSTRUCTIONS_MAX_LENGTH);
	return { connector, tools, ...(text && { instructions: text }) };
}

/** The tools of a connector for the builder, without their input schemas. */
export function toConnectorToolSummaries(tools: ConnectorTool[]): McpServerConnectorTool[] {
	return tools.map(({ name, description, category }) => ({ name, description, category }));
}
