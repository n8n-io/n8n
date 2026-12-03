import { computed, inject } from 'vue';

import {
	TOOL_NODE_ICON_RESOLVER_KEY,
	type NodeIconSource,
	type ToolConnectionItem,
	type ToolIconSource,
} from './types';

export function useToolItemIcon(getItem: () => ToolConnectionItem) {
	const resolveNodeIcon = inject(TOOL_NODE_ICON_RESOLVER_KEY, null);
	return computed<ToolIconSource | null>(() => {
		const item = getItem();
		if (item.iconSource) return item.iconSource;
		return item.kind === 'node' ? (resolveNodeIcon?.(item.nodeTypeName) ?? null) : null;
	});
}

/** N8nNodeIcon shows the avatar glyph because it cannot render an avatar tile. */
export function useToolItemNodeIcon(getItem: () => ToolConnectionItem) {
	const icon = useToolItemIcon(getItem);
	return computed<NodeIconSource | null>(() => {
		const source = icon.value;
		return source?.type === 'avatar' ? { type: 'icon', name: source.personalisation.icon } : source;
	});
}
