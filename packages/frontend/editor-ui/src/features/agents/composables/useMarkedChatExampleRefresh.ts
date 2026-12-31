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
 *
 * A turn can also end while the chat is not open. Thus the messages are refreshed one time when a
 * marked chat opens and is idle. When the chat opens during a reply, the refresh on open waits, and
 * the end of that turn does it: one refresh, not two. When the examples are not known yet at the end
 * of the turn, the refresh on open stays and runs when they are.
 */
export function useMarkedChatExampleRefresh(context: MaybeRefOrGetter<MarkedChatContext>) {
	const goldCasesStore = useAgentGoldCasesStore();
	const isEvalsEnabled = useAgentsModelComparisonFlag();
	const { canUpdate } = useAgentPermissions(() => toValue(context).projectId);

	function canRefresh(): boolean {
		const { testRun, projectId, agentId, sessionId } = toValue(context);
		if (!testRun || !projectId || !agentId || !sessionId) return false;
		return isEvalsEnabled.value && canUpdate.value;
	}

	function refresh() {
		const { projectId, agentId, sessionId } = toValue(context);
		if (!projectId || !agentId || !sessionId) return;
		// The turn is not changed by this. A failed request keeps the messages of the last refresh.
		// The next turn or the next open tries again.
		goldCasesStore.refreshMessages(projectId, agentId, sessionId).catch(() => {});
	}

	// The session that opened last, and whether its refresh on open is still to do.
	let openedKey: string | undefined;
	let refreshOnOpenPending = false;

	watch(
		() => toValue(context).messagingState,
		(state, previous) => {
			if (state !== 'idle' || previous === 'idle') return;
			if (!canRefresh()) return;
			refresh();
			// This refresh also does the work of a refresh on open that waits for the end of the reply.
			// It counts only when the examples of the agent are known: else the store skips the request.
			const { projectId, agentId } = toValue(context);
			if (projectId && agentId && goldCasesStore.isLoadedFor(projectId, agentId)) {
				refreshOnOpenPending = false;
			}
		},
	);

	watch(
		() => {
			const { projectId, agentId, sessionId, messagingState } = toValue(context);
			const loaded = Boolean(
				projectId && agentId && goldCasesStore.isLoadedFor(projectId, agentId),
			);
			return {
				key: `${projectId ?? ''}:${agentId ?? ''}:${sessionId ?? ''}`,
				idle: messagingState === 'idle',
				loaded,
				gold: loaded && Boolean(sessionId) && goldCasesStore.stateFor(sessionId ?? '') === 'gold',
				allowed: canRefresh(),
			};
		},
		({ key, idle, loaded, gold, allowed }) => {
			if (key !== openedKey) {
				openedKey = key;
				refreshOnOpenPending = true;
			}
			if (!refreshOnOpenPending) return;
			// Wait for the reply that runs now. The end of its turn refreshes the messages.
			if (!idle) return;
			// Wait until the examples of the agent are known.
			if (!allowed || !loaded) return;
			refreshOnOpenPending = false;
			if (gold) refresh();
		},
		{ immediate: true },
	);
}
