import type { McpServerChangesetCapability, McpServerToolKind } from '@n8n/api-types';
import { isDeepStrictEqual } from 'node:util';

/** The fields of a tool that a publish compares. */
export type McpServerChangesetTool = {
	key: string;
	kind: McpServerToolKind;
	targetId: string | null;
	toolName: string;
	description: string;
	toolData: Record<string, unknown> | null;
};

/**
 * Whether a tool of the draft differs from the same tool (same key) of the published version: in
 * the name, the description, the inputs, or the target. The position is not a change.
 */
export function isChangedTool(draft: McpServerChangesetTool, published: McpServerChangesetTool) {
	return (
		draft.toolName !== published.toolName ||
		draft.description !== published.description ||
		draft.targetId !== published.targetId ||
		!isDeepStrictEqual(draft.toolData ?? null, published.toolData ?? null)
	);
}

/**
 * The capabilities that the draft adds, changes, or removes, compared with the published version.
 * Without a published version, every capability of the draft is added. Unchanged capabilities are
 * not in the list. The order: the draft order, then the removed capabilities.
 */
export function diffCapabilities(
	draft: McpServerChangesetTool[],
	published: McpServerChangesetTool[] | null,
): McpServerChangesetCapability[] {
	const publishedByKey = new Map((published ?? []).map((tool) => [tool.key, tool]));
	const draftKeys = new Set(draft.map((tool) => tool.key));
	const changes: McpServerChangesetCapability[] = [];
	for (const tool of draft) {
		const before = publishedByKey.get(tool.key);
		if (!before) {
			changes.push({
				key: tool.key,
				kind: tool.kind,
				name: tool.toolName,
				previousName: null,
				change: 'added',
			});
		} else if (isChangedTool(tool, before)) {
			changes.push({
				key: tool.key,
				kind: tool.kind,
				name: tool.toolName,
				previousName: before.toolName,
				change: 'changed',
			});
		}
	}
	for (const tool of published ?? []) {
		if (draftKeys.has(tool.key)) continue;
		changes.push({
			key: tool.key,
			kind: tool.kind,
			name: tool.toolName,
			previousName: tool.toolName,
			change: 'removed',
		});
	}
	return changes;
}
