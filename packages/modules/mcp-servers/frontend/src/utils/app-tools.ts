import type { McpServerApp, McpServerToolResponse } from '@n8n/api-types';

/** The IDs of the tools that an app opens from or can call. */
export function appToolIds(app: McpServerApp): Set<string> {
	return new Set([...app.entryToolIds, ...app.appOnlyToolIds, ...app.sharedToolIds]);
}

/**
 * The tools of an app that are on the server, the entry tools first. `entry` is true for a tool
 * that opens the app.
 */
export function appTools(app: McpServerApp, tools: McpServerToolResponse[]) {
	const entry = new Set(app.entryToolIds);
	return [...appToolIds(app)].flatMap((id) => {
		const tool = tools.find((item) => item.id === id);
		return tool ? [{ id, name: tool.toolName, kind: tool.kind, entry: entry.has(id) }] : [];
	});
}
