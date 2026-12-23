import { listChatTokens } from '@n8n/utils/chat-tokens';
import { computed, watch } from 'vue';

import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { getNodeIconSource } from '@/app/utils/nodeIcon';
import { gatewayActionTarget } from '@/features/ai/shared/utils/chatResourceTokens';

/**
 * The provider logo of an inline token, from its target. Only a Gateway credits
 * action has one: its node type carries it. Startup does not wait for the node
 * types, so a text with an action loads them.
 */
export function useChatTokenLogo(text: () => string) {
	const hasAction = computed(() =>
		listChatTokens(text()).some(({ href }) => gatewayActionTarget(href) !== undefined),
	);
	watch(
		hasAction,
		(needsNodeTypes) => {
			if (needsNodeTypes) useNodeTypesLoad();
		},
		{ immediate: true },
	);

	return (href: string): string | undefined => {
		const action = gatewayActionTarget(href);
		if (!action) return undefined;
		const nodeType = useNodeTypesStore().getNodeType(action.nodeTypeName);
		const source = getNodeIconSource(nodeType, null, null);
		return source?.type === 'file' ? source.src : undefined;
	};
}
