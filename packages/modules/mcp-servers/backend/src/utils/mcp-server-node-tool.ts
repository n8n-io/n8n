import { mcpServerNodeToolSchema, type McpServerNodeTool } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

export function readNodeTool(toolData: unknown): McpServerNodeTool | null {
	if (!isRecord(toolData)) return null;
	const parsed = mcpServerNodeToolSchema.strip().safeParse(toolData.node);
	return parsed.success ? parsed.data : null;
}
