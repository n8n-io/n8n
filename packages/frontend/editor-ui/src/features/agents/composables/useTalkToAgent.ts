import { computed } from 'vue';
import { useRouter } from 'vue-router';

import { useInstanceAiAvailable } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { AGENT_N8N_CHAT_VIEW } from '../constants';
import { useAgentsN8nChatVariantC } from './useAgentsN8nChatVariantC';

/**
 * Entry points to the standalone agent chat page (variant C only). Off when the n8n Assistant is
 * unavailable, like the route guard; callers also need the published version to include Chat.
 */
export function useTalkToAgent() {
	const router = useRouter();
	const { isVariantC } = useAgentsN8nChatVariantC();
	const instanceAiAvailable = useInstanceAiAvailable();
	const isTalkToAgentEnabled = computed(() => isVariantC.value && instanceAiAvailable.value);

	/** The chat page link; a native `<a href target="_blank">` supports Cmd/middle click. */
	function agentChatHref(agentId: string): string {
		return router.resolve({ name: AGENT_N8N_CHAT_VIEW, params: { agentId } }).href;
	}

	return { isTalkToAgentEnabled, agentChatHref };
}
