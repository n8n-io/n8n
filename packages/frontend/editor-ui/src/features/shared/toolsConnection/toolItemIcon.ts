import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { getNodeIconSource } from '@/app/utils/nodeIcon';

import type { NodeIconSource, ToolConnectionItem, ToolIconSource } from './types';

export function resolveToolItemIcon(item: ToolConnectionItem): ToolIconSource | null {
	if (item.iconSource) return item.iconSource;
	if (item.kind !== 'node') return null;
	const source = getNodeIconSource(
		useNodeTypesStore().getNodeType(item.nodeTypeName) ?? item.nodeTypeName,
		null,
		null,
	);
	if (!source) return null;
	const { badge: _badge, ...icon } = source;
	return icon;
}

/**
 * Variant of `resolveToolItemIcon` for consumers that render through
 * `N8nNodeIcon`, which cannot draw an avatar tile — an avatar source
 * degrades to its glyph instead.
 */
export function resolveToolItemNodeIcon(item: ToolConnectionItem): NodeIconSource | null {
	const source = resolveToolItemIcon(item);
	if (!source) return null;
	if (source.type === 'avatar') return { type: 'icon', name: source.personalisation.icon };
	return source;
}
