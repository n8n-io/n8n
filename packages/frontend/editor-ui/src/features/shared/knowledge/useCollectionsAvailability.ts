import { computed } from 'vue';
import { KNOWLEDGE_COLLECTIONS_FLAG } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { usePostHog } from '@/app/stores/posthog.store';
import { hasPermission } from '@/app/utils/rbac/permissions';

/**
 * `enabled`: collections are on.
 * `agentsOff`: collections would be on, but an admin turned Agents off in Settings > Agents.
 * `switchOff`: collections would be on, but an admin turned off the collections switch.
 * `unavailable`: the flag, the override, the knowledge module or the agents module is off.
 */
export type CollectionsAvailability = 'enabled' | 'agentsOff' | 'switchOff' | 'unavailable';

/** Who can change the collections switch. The backend checks the same scope. */
export function canManageCollections(): boolean {
	return hasPermission(['rbac'], { rbac: { scope: 'agent:manage' } });
}

// Mirrors `KnowledgeAvailabilityService.isCollectionsEnabled()` on the backend. The
// operator override comes in the module settings, so it works without PostHog.
// The Agents checks are temporary, while Agents are the only consumer of knowledge.
export function useCollectionsAvailability() {
	const posthog = usePostHog();
	const settingsStore = useSettingsStore();

	return computed<CollectionsAvailability>(() => {
		const available =
			settingsStore.isModuleActive('knowledge') === true &&
			settingsStore.isModuleActive('agents') === true &&
			(settingsStore.moduleSettings.knowledge?.collectionsEnabled === true ||
				posthog.isFeatureEnabled(KNOWLEDGE_COLLECTIONS_FLAG));

		if (!available) return 'unavailable';
		if (!settingsStore.isAgentsEnabled) {
			return 'agentsOff';
		}
		return settingsStore.moduleSettings.knowledge?.collectionsSwitchEnabled === true
			? 'enabled'
			: 'switchOff';
	});
}

export function useIsCollectionsEnabled() {
	const availability = useCollectionsAvailability();
	return computed(() => availability.value === 'enabled');
}
