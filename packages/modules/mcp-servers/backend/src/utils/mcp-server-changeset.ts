import type {
	McpServerChangesetCapability,
	McpServerEventDefinition,
	McpServerToolKind,
} from '@n8n/api-types';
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

/** Compare only the fields that clients use. The position is not a change. */
function capabilities(tools: McpServerChangesetTool[], events: McpServerEventDefinition[]) {
	return [
		...tools.map(({ key, kind, toolName, description, targetId, toolData }) => ({
			key,
			kind,
			name: toolName,
			description,
			targetId,
			toolData: toolData ?? null,
		})),
		...events.map(({ id, name, description, filters }) => ({
			key: id,
			kind: 'event' as const,
			name,
			description,
			filters,
		})),
	];
}

/**
 * The capabilities that the draft adds, changes, or removes, compared with the published version.
 * Without a published version, every capability of the draft is added. Unchanged capabilities are
 * not in the list. The order: the draft order, then the removed capabilities.
 */
export function diffCapabilities(
	draftTools: McpServerChangesetTool[],
	publishedTools: McpServerChangesetTool[] | null,
	draftEvents: McpServerEventDefinition[] = [],
	publishedEvents: McpServerEventDefinition[] = [],
): McpServerChangesetCapability[] {
	const draft = capabilities(draftTools, draftEvents);
	const published = capabilities(publishedTools ?? [], publishedEvents);
	const publishedByKey = new Map(published.map((item) => [item.key, item]));
	const changes: McpServerChangesetCapability[] = [];
	for (const item of draft) {
		const { key, kind, name } = item;
		const before = publishedByKey.get(key);
		publishedByKey.delete(key);
		if (!before) {
			changes.push({ key, kind, name, previousName: null, change: 'added' });
		} else if (!isDeepStrictEqual(item, before)) {
			changes.push({ key, kind, name, previousName: before.name, change: 'changed' });
		}
	}
	for (const { key, kind, name } of publishedByKey.values()) {
		changes.push({ key, kind, name, previousName: name, change: 'removed' });
	}
	return changes;
}
