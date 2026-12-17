import { ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useRoute } from 'vue-router';
import { useRootStore } from '@n8n/stores/useRootStore';

import { getAgentSharedCredentials } from '@/features/agents/composables/useAgentApi';
import type { IUsedCredential } from '@/features/credentials/credentials.types';

/**
 * The credentials shared with the agent of the current route, by ID. A picker
 * shows the selected one as blocked, with its owner, when the user cannot use
 * it: the same rule as a workflow that uses another person's credential.
 */
export function useAgentSharedCredentials(projectId: MaybeRefOrGetter<string | undefined>) {
	const route = useRoute();
	const rootStore = useRootStore();
	const sharedCredentials = ref<Record<string, IUsedCredential>>({});

	watch(
		() => [toValue(projectId), route?.params?.agentId] as const,
		async ([currentProjectId, agentId]) => {
			sharedCredentials.value = {};
			if (!currentProjectId || typeof agentId !== 'string' || !agentId) return;
			try {
				const credentials = await getAgentSharedCredentials(
					rootStore.restApiContext,
					currentProjectId,
					agentId,
				);
				sharedCredentials.value = Object.fromEntries(credentials.map((c) => [c.id, c]));
			} catch {
				// A pending agent has no account and no shares. The picker then
				// shows the selected credential as it does today.
			}
		},
		{ immediate: true },
	);

	return { sharedCredentials };
}
