import { computed } from 'vue';
import { useRouter } from 'vue-router';

import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { AGENT_N8N_CHAT_VIEW } from '../constants';
import { useAgentsN8nChatVariantC } from './useAgentsN8nChatVariantC';

/**
 * Entry point to the standalone agent chat page (n8n Chat variant C): the agent talks
 * in its own tab, outside the n8n interface. Only variant C shows the entry points,
 * everything else keeps talking to agents from the New chat tab.
 *
 * The page's route guard sends the user home when the n8n Assistant is unavailable, and the
 * agent runs on it, so the entry points are off until it is available and set up. Callers also offer them only for an agent whose
 * published version includes Chat.
 */
export function useTalkToAgent() {
	const router = useRouter();
	const { isVariantC } = useAgentsN8nChatVariantC();
	const instanceAiReady = useInstanceAiReady();
	const isTalkToAgentEnabled = computed(() => isVariantC.value && instanceAiReady.value);

	/** The chat page link; a native `<a href target="_blank">` supports Cmd/middle click. */
	function agentChatHref(agentId: string): string {
		return router.resolve({ name: AGENT_N8N_CHAT_VIEW, params: { agentId } }).href;
	}

	return { isTalkToAgentEnabled, agentChatHref };
}
