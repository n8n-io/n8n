import { useLocalStorage } from '@vueuse/core';
import { useUsersStore } from '@n8n/stores/users.store';
import { LOCAL_STORAGE_GATEWAY_ACTIONS_DISMISSED } from '@/app/constants/localStorage';

/**
 * Remembers in the browser which Gateway credits actions the user dismissed with
 * "Maybe later" for each Agent. Each card has its own list, so a dismissal on a
 * blank Agent does not hide the actions that fit after the Assistant builds it.
 */
export function useDismissedGatewayActions(card: 'blank_agent' | 'assistant_offer') {
	const usersStore = useUsersStore();
	const slugsByAgent = useLocalStorage<Record<string, string[]>>(
		() => LOCAL_STORAGE_GATEWAY_ACTIONS_DISMISSED(usersStore.currentUserId ?? '', card),
		{},
		{ writeDefaults: false },
	);

	/** False when the card has an action that the user did not dismiss for this Agent. */
	function isDismissed(agentId: string, slugs: readonly string[]): boolean {
		const dismissed = slugsByAgent.value[agentId] ?? [];
		return slugs.every((slug) => dismissed.includes(slug));
	}

	function dismiss(agentId: string, slugs: readonly string[]): void {
		const dismissed = slugsByAgent.value[agentId] ?? [];
		slugsByAgent.value = {
			...slugsByAgent.value,
			[agentId]: [...new Set([...dismissed, ...slugs])],
		};
	}

	return { isDismissed, dismiss };
}
