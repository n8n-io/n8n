import { useRouter } from 'vue-router';

import { AGENT_N8N_CHAT_VIEW } from '../constants';
import { useAgentsN8nChatVariantC } from './useAgentsN8nChatVariantC';

/**
 * Entry point to the standalone agent chat page (n8n Chat variant C): the agent talks
 * in its own tab, outside the n8n interface. Only variant C shows the entry points,
 * everything else keeps talking to agents from the New chat tab.
 *
 * Callers only offer the entry point for an agent whose published version includes Chat.
 */
export function useTalkToAgent() {
	const router = useRouter();
	const { isVariantC } = useAgentsN8nChatVariantC();

	function agentChatHref(agentId: string): string {
		return router.resolve({ name: AGENT_N8N_CHAT_VIEW, params: { agentId } }).href;
	}

	function openAgentChat(agentId: string): void {
		window.open(agentChatHref(agentId), '_blank', 'noopener,noreferrer');
	}

	return { isTalkToAgentEnabled: isVariantC, agentChatHref, openAgentChat };
}
