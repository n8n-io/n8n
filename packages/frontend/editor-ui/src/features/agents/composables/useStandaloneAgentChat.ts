import { computed } from 'vue';
import { useRoute, type RouteRecordNameGeneric } from 'vue-router';

import { AGENT_N8N_CHAT_VIEW } from '../constants';
import { useAgentsN8nChatVariantC } from './useAgentsN8nChatVariantC';

/**
 * n8n Chat variant C: the agent chat page (`AGENT_N8N_CHAT_VIEW`) renders full-screen,
 * without the n8n sidebar and app shell. Every other variant keeps it inside the
 * Assistant layout.
 */
export function useStandaloneAgentChat() {
	const route = useRoute();
	const { isVariantC } = useAgentsN8nChatVariantC();

	/** For a route that is not the current one yet, e.g. in a navigation guard. */
	function isStandaloneAgentChatRoute(name: RouteRecordNameGeneric | undefined): boolean {
		return isVariantC.value && name === AGENT_N8N_CHAT_VIEW;
	}

	const isStandaloneAgentChat = computed(() => isStandaloneAgentChatRoute(route.name));
	return { isStandaloneAgentChat, isStandaloneAgentChatRoute };
}
