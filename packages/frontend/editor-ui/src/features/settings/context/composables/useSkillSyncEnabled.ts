import { computed } from 'vue';

import { useSettingsStore } from '@n8n/stores/settings.store';

/**
 * Whether Skill Sync is on for the instance: the source rows of the skills table and
 * "Connect to GitHub".
 */
export const useSkillSyncEnabled = () => {
	const settingsStore = useSettingsStore();
	return computed(() => settingsStore.moduleSettings.skills?.skillSyncEnabled === true);
};
