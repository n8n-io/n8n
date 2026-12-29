import type { McpToolPermission } from '@n8n/api-types';

const STRICTNESS: Record<McpToolPermission, number> = {
	always_allow: 0,
	require_approval: 1,
	blocked: 2,
};

const MAX_TOOL_NAME_LENGTH = 64;

function sanitizeToolKey(name: string): string {
	let key = name.replace(/[^a-zA-Z0-9_-]+/g, '_');
	if (key.length > MAX_TOOL_NAME_LENGTH) {
		key = key.slice(0, MAX_TOOL_NAME_LENGTH).replace(/[_-]+$/, '');
	}
	return key;
}

/**
 * The runtime applies per-tool permissions saved under the server-prefixed name
 * (`<server>_<tool>`) as well as under the raw tool name. Move those onto the raw tool name so
 * the editor shows, and can change, the permission that is in effect. When several keys apply
 * to one tool the stricter permission is kept. An exact name belongs only to its listed tool.
 * Keys that match no listed tool are kept as is.
 */
export function normalizeMcpToolKeys(
	permissions: Record<string, McpToolPermission>,
	toolIds: string[],
	serverName: string | undefined,
): Record<string, McpToolPermission> {
	if (!serverName) return { ...permissions };

	const rawToolNames = new Set(toolIds);
	const next = { ...permissions };
	for (const id of toolIds) {
		const prefixed = `${serverName}_${id}`;
		const aliases = [...new Set([prefixed, sanitizeToolKey(prefixed)])].filter(
			(key) => !rawToolNames.has(key),
		);
		const matched = [id, ...aliases]
			.filter((key) => Object.hasOwn(permissions, key))
			.map((key) => permissions[key]);
		if (matched.length === 0) continue;
		for (const alias of aliases) delete next[alias];
		next[id] = matched.reduce((a, b) => (STRICTNESS[a] >= STRICTNESS[b] ? a : b));
	}
	return next;
}
