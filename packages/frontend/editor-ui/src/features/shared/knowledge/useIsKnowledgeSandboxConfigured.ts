import { computed } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';

// Mirrors `KnowledgeAvailabilityService.isSandboxConfigured()` on the backend. Agents search
// collection files in the sandbox, so collections need one with a connection.
export function useIsKnowledgeSandboxConfigured() {
	const settingsStore = useSettingsStore();

	return computed(() => settingsStore.moduleSettings.knowledge?.sandboxConfigured === true);
}
