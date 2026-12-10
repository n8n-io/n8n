import { computed } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';

// The backend sets `sandboxConfigured` from `SandboxSettingsService.isAgentSandboxConfigured()`.
// Agents search collection files in the sandbox, so collections need one with a connection.
export function useIsKnowledgeSandboxConfigured() {
	const settingsStore = useSettingsStore();

	return computed(() => settingsStore.moduleSettings.knowledge?.sandboxConfigured === true);
}
