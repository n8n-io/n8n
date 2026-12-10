import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { isRecord } from '@n8n/utils/is-record';

import type { McpContentBlock } from '../../shared/utils';

export interface McpToolCallInfo {
	toolName: string;
	arguments: Record<string, unknown>;
	sourceNodeName?: string;
}

export interface McpToolResult {
	[key: string]: unknown;
	content: McpContentBlock[];
	isError?: boolean;
}

export type { JSONRPCMessage };

export const MCP_LIST_TOOLS_REQUEST_MARKER = { _listToolsRequest: true } as const;

export const MCP_RELAY_KEYS = {
	listTools: 'mcpListToolsRelay',
	toolRefusal: 'mcpRefusalRelay',
} as const;

export interface McpToolRefusalRelayMarker {
	_mcpToolRefusal: true;
	message: string;
}

export function isMcpToolRefusalRelayMarker(value: unknown): value is McpToolRefusalRelayMarker {
	return isRecord(value) && value._mcpToolRefusal === true && typeof value.message === 'string';
}
