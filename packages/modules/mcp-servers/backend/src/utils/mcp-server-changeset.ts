import type {
	McpServerApp,
	McpServerAppChange,
	McpServerChangesetCapability,
	McpServerToolKind,
} from '@n8n/api-types';
import { isDeepStrictEqual } from 'node:util';

type NamedTool = { key: string; toolName: string };

function appAccess(app: McpServerApp, tools: NamedTool[]) {
	const names = new Map(tools.map((tool) => [tool.key, tool.toolName]));
	const name = (id: string) => names.get(id) ?? id;
	return {
		entry: app.entryToolIds.map(name),
		shared: app.sharedToolIds.map(name),
		appOnly: app.appOnlyToolIds.map(name),
		...(app.imageDomains?.length && { imageDomains: app.imageDomains }),
	};
}

/** Compare the source too, but send only the tools and their names to the publish dialog. */
export function diffApps(
	draft: McpServerApp[],
	tools: NamedTool[],
	published: McpServerApp[],
	previousTools: NamedTool[],
): McpServerAppChange[] {
	const changes: McpServerAppChange[] = [];
	const previous = new Map(published.map((app) => [app.id, app]));
	for (const app of draft) {
		const { id, name } = app;
		const old = previous.get(id);
		previous.delete(id);
		const after = appAccess(app, tools);
		if (!old) {
			changes.push({ id, name, change: 'added', after });
			continue;
		}
		const before = appAccess(old, previousTools);
		if (!isDeepStrictEqual(old, app) || !isDeepStrictEqual(before, after)) {
			changes.push({
				id,
				name,
				change: 'changed',
				before,
				after,
				...(old.html !== app.html && { sourceChanged: true }),
				...(!isDeepStrictEqual(old.samples, app.samples) && { samplesChanged: true }),
			});
		}
	}
	for (const app of previous.values()) {
		changes.push({
			id: app.id,
			name: app.name,
			change: 'removed',
			before: appAccess(app, previousTools),
		});
	}
	return changes;
}

/** The tools that only apps can call in the draft or in the published version, but not in both. */
export function diffModelVisibility(
	draft: McpServerApp[],
	tools: NamedTool[],
	published: McpServerApp[],
	previousTools: NamedTool[],
) {
	// The model still sees a tool that is app-only in one app and shared or an entry in another.
	const onlyForApps = (apps: McpServerApp[]) => {
		const seen = new Set(apps.flatMap((app) => [...app.entryToolIds, ...app.sharedToolIds]));
		return new Set(apps.flatMap((app) => app.appOnlyToolIds).filter((key) => !seen.has(key)));
	};
	const hiddenNow = onlyForApps(draft);
	const hiddenBefore = onlyForApps(published);
	const before = new Set(previousTools.map((tool) => tool.key));
	const names = (matches: (key: string) => boolean) =>
		tools.filter((tool) => matches(tool.key)).map((tool) => tool.toolName);
	const hidden = names((key) => hiddenNow.has(key) && !(before.has(key) && hiddenBefore.has(key)));
	const shown = names((key) => before.has(key) && hiddenBefore.has(key) && !hiddenNow.has(key));
	return hidden.length > 0 || shown.length > 0 ? { hidden, shown } : undefined;
}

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
