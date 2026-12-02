import { computed } from 'vue';
import { useRoute } from 'vue-router';

import { INSTANCE_AI_THREAD_VIEW } from '@/features/ai/instanceAi/constants';
import { useAssistantAgentThreadsStore } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads.store';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
import { useCanExecuteAnyAgent } from '@/features/agents/composables/useAgentPermissions';
import { useAgentsN8nChatFlag } from '../composables/useAgentsN8nChatFlag';
import { AGENT_N8N_CHAT_VIEW, RECENT_CHATS_LIMIT } from '../constants';
import { useAgentN8nChatThreadsStore } from './n8nChatThreads.store';
import { mergeRecentChats, type RecentChatItem } from './mergeRecentChats';

const asRouteParam = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined;

/**
 * The sidebar recent-chats list merges Instance AI threads with agent n8n Chat threads.
 * Agent threads stay out while the n8n Chat flag is off or the user cannot execute an agent.
 * Assistant agent threads merge in while the Assistant agent is on.
 */
export function useRecentChats() {
	const route = useRoute();
	const isAgentsN8nChatFlag = useAgentsN8nChatFlag();
	const canExecuteAnyAgent = useCanExecuteAnyAgent();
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
			isAgentsN8nChatFlag.value && canExecuteAnyAgent.value ? agentThreadsStore.knownThreads : [],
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
