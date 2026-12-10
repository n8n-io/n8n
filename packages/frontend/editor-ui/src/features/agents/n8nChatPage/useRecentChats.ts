import { computed } from 'vue';
import { useRoute } from 'vue-router';

import { INSTANCE_AI_THREAD_VIEW } from '@/features/ai/instanceAi/constants';
import { useAssistantAgentThreadsStore } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads.store';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
import { useAgentsInChat } from '../composables/useAgentsN8nChatVariantC';
import { AGENT_N8N_CHAT_VIEW, RECENT_CHATS_LIMIT } from '../constants';
import { useAgentN8nChatThreadsStore } from './n8nChatThreads.store';
import { mergeRecentChats, type RecentChatItem } from './mergeRecentChats';

const asRouteParam = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined;

/**
 * The sidebar's recent-chats list: Instance AI threads only when the n8n Chat flag is
 * off, merged with agent n8n Chat threads when it's on — one place for callers (the
 * sidebar) to read instead of branching on the flag themselves. Assistant agent threads
 * merge in while the Assistant agent is on.
 */
export function useRecentChats() {
	const route = useRoute();
	// Off for variant C: agent chats live on their own page, not in the recent chats.
	const isAgentsN8nChatFlag = useAgentsInChat();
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
			isAgentsN8nChatFlag.value ? agentThreadsStore.knownThreads : [],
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
