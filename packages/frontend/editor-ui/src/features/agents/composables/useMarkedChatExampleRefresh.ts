import { toValue, watch, type MaybeRefOrGetter } from 'vue';

import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import { useAgentsModelComparisonFlag } from '@/features/agents/composables/useAgentsModelComparisonFlag';

type MarkedChatContext = {
	messagingState: string;
	testRun?: boolean;
	projectId?: string;
	agentId?: string;
	sessionId?: string;
};

/**
 * Keeps the user messages of a test chat that is an example up to date. A comparison replays the
 * saved messages, so a turn after the user marked the chat must also go into the example. When a
 * turn ends (the server sent `done`, so the turn is stored), the store asks the server to refresh
 * the messages. The server never changes the state. The store does nothing when the chat is not
 * gold.
 */
export function useMarkedChatExampleRefresh(context: MaybeRefOrGetter<MarkedChatContext>) {
	const goldCasesStore = useAgentGoldCasesStore();
	const isEvalsEnabled = useAgentsModelComparisonFlag();
	const { canUpdate } = useAgentPermissions(() => toValue(context).projectId);

	watch(
		() => toValue(context).messagingState,
		(state, previous) => {
			if (state !== 'idle' || previous === 'idle') return;
			const { testRun, projectId, agentId, sessionId } = toValue(context);
			if (!testRun || !projectId || !agentId || !sessionId) return;
			if (!isEvalsEnabled.value || !canUpdate.value) return;
			// The turn is not changed by this. A failed request keeps the messages of the last
			// refresh. The next turn tries again.
			goldCasesStore.refreshMessages(projectId, agentId, sessionId).catch(() => {});
		},
	);
}
