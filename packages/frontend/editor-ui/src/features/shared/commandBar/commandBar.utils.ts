import { isHitlToolType } from 'n8n-workflow';
import { i18n } from '@n8n/i18n';
import { sublimeSearch } from '@n8n/utils/search/sublime-search';
import type { SimplifiedNodeType } from '@/Interface';
import type { CommandBarItem, CommandBarSearchRequest, CommandBarSearchResult } from './types';

const COMMAND_SEARCH_KEYS = [
	{ key: 'title', weight: 1.3 },
	{ key: 'keywords', weight: 1 },
];

// HITL tool variants reuse the source node's short display name for the AI nodes panel.
// Qualify them here so they stay distinguishable in flat command bar surfaces.
export function getNodeDisplayName(
	nodeType: Pick<SimplifiedNodeType, 'name' | 'displayName'>,
): string {
	return isHitlToolType(nodeType.name)
		? i18n.baseText('commandBar.nodes.humanReviewTool', {
				interpolate: { nodeName: nodeType.displayName },
			})
		: nodeType.displayName;
}

export function rankItems(items: readonly CommandBarItem[], query: string): CommandBarItem[] {
	const trimmed = query.trim();
	if (!trimmed) return [...items];
	return sublimeSearch(trimmed, items, COMMAND_SEARCH_KEYS).map(({ item }) => item);
}

export function paginate(
	items: readonly CommandBarItem[],
	{ offset, limit }: Pick<CommandBarSearchRequest, 'offset' | 'limit'>,
): CommandBarSearchResult {
	return {
		items: items.slice(offset, offset + limit),
		hasMore: offset + limit < items.length,
	};
}
