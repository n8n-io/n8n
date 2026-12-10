import { computed } from 'vue';
import { useRoute } from 'vue-router';

import { INSTANCE_AI_THREAD_VIEW } from '@/features/ai/instanceAi/constants';
import { useAssistantAgentThreadsStore } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads.store';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
import { useAgentsN8nChatAvailable } from '../composables/useAgentsN8nChatAvailable';
import { AGENT_N8N_CHAT_VIEW, RECENT_CHATS_LIMIT } from '../constants';
import { useAgentN8nChatThreadsStore } from './n8nChatThreads.store';
import { mergeRecentChats, type RecentChatItem } from './mergeRecentChats';

const asRouteParam = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined;

/**
 * The sidebar recent-chats list merges Instance AI threads with agent n8n Chat threads.
 * Agent threads stay out while n8n Chat is unavailable for this user.
 * Assistant agent threads merge in while the Assistant agent is on.
 */
export function useRecentChats() {
	const route = useRoute();
	// Off for variant C, and while the user cannot execute an agent.
	const isAgentsN8nChatAvailable = useAgentsN8nChatAvailable();
	const instanceAiStore = useInstanceAiStore();
	const agentThreadsStore = useAgentN8nChatThreadsStore();
	const assistantAgentThreadsStore = useAssistantAgentThreadsStore();
	const instanceAiSettingsStore = useInstanceAiSettingsStore();

	const openThreadId = computed(() => {
		if (route.name === INSTANCE_AI_THREAD_VIEW) return asRouteParam(route.params.threadId);
		if (route.name === AGENT_N8N_CHAT_VIEW) return asRouteParam(route.params.agentThreadId);
		return undefined;
	});

	const recentChats = computed<RecentChatItem[]>(() =>
		mergeRecentChats(
			instanceAiStore.threads,
			isAgentsN8nChatAvailable.value ? agentThreadsStore.knownThreads : [],
			{
				limit: RECENT_CHATS_LIMIT,
				openThreadId: openThreadId.value,
				assistantAgentThreads: instanceAiSettingsStore.isAssistantAgentEnabled
					? assistantAgentThreadsStore.knownThreads
					: [],
			},
		),
	);

	return { recentChats };
}
