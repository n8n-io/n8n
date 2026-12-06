import { createHash } from 'node:crypto';

import type { ToolMetadata } from './agent-execution/types';

export const MAX_MODEL_TOOL_NAME_LENGTH = 64;

export function shortenMcpToolNames(tools: Array<{ name: string; metadata?: ToolMetadata }>) {
	const toShorten = tools.filter(
		(tool) => tool.metadata?.isMcpTool === true && tool.name.length > MAX_MODEL_TOOL_NAME_LENGTH,
	);
	if (toShorten.length === 0) return;

	const reservedNames = new Set(tools.map((tool) => tool.name));
	// Sort by source and original name so the same catalog gets the same aliases.
	const sorted = toShorten
		.map((tool) => ({
			tool,
			key: JSON.stringify(
				tool.metadata?.gatedToolNodeName
					? [tool.metadata.sourceNodeName, tool.metadata.gatedToolNodeName, tool.name]
					: [tool.metadata?.sourceNodeName, tool.name],
			),
		}))
		.sort((a, b) => a.key.localeCompare(b.key, 'en'));

	for (const { tool, key } of sorted) {
		const originalName = tool.name;
		let attempt = 0;
		let alias: string;
		do {
			const suffix = createHash('sha256')
				.update(key)
				.update(String(attempt))
				.digest('hex')
				.slice(0, 12);
			const prefixLength = MAX_MODEL_TOOL_NAME_LENGTH - suffix.length - 1;
			const prefix = originalName.slice(0, prefixLength).replace(/[^a-zA-Z0-9_-]/g, '_');
			alias = `${prefix}_${suffix}`;
			attempt++;
		} while (reservedNames.has(alias));

		reservedNames.add(alias);
		tool.name = alias;
		tool.metadata = { ...tool.metadata, mcpOriginalToolName: originalName };
	}
}
