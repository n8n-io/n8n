import { useSettingsStore } from '@n8n/stores/settings.store';

/** Sets the env feature flag that shows the project policy pages, as the backend sends it. */
export function setProjectPoliciesFlag(enabled: boolean) {
	useSettingsStore().settings.envFeatureFlags = {
		N8N_ENV_FEAT_PROJECT_POLICIES: String(enabled),
	};
}
