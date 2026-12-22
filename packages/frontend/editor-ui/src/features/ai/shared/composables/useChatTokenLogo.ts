import { listChatTokens, parseChatResourceHref } from '@n8n/utils/chat-tokens';
import { camelCase } from 'change-case';
import { computed, watch } from 'vue';

import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { getNodeIconSource } from '@/app/utils/nodeIcon';

/** The node type of a Gateway credits action. The MCP registry builds the name from the slug. */
function gatewayActionNodeType(href: string): string | undefined {
	const target = parseChatResourceHref(href);
	if (target?.kind !== 'gateway-action' || target.ids.length !== 1) return undefined;
	return `@n8n/mcp-registry.${camelCase(target.ids[0])}`;
}

/**
 * The provider logo of an inline token, from its target. Only a Gateway credits
 * action has one: its node type carries it. Startup does not wait for the node
 * types, so a text with an action loads them.
 */
export function useChatTokenLogo(text: () => string) {
	const hasAction = computed(() =>
		listChatTokens(text()).some(({ href }) => gatewayActionNodeType(href) !== undefined),
	);
	watch(
		hasAction,
		(needsNodeTypes) => {
			if (needsNodeTypes) useNodeTypesLoad();
		},
		{ immediate: true },
	);

	return (href: string): string | undefined => {
		const nodeTypeName = gatewayActionNodeType(href);
		if (!nodeTypeName) return undefined;
		const source = getNodeIconSource(useNodeTypesStore().getNodeType(nodeTypeName), null, null);
		return source?.type === 'file' ? source.src : undefined;
	};
}
