import { computed } from 'vue';

import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { deriveInstanceAiConfiguration } from '../instanceAiConfiguration';

export { deriveInstanceAiConfiguration } from '../instanceAiConfiguration';
export type { InstanceAiSearchState } from '../instanceAiConfiguration';

export function useInstanceAiConfiguration() {
	const store = useInstanceAiSettingsStore();
	const configuration = computed(() =>
		deriveInstanceAiConfiguration(
			store.settings,
			store.instanceModelCredentials,
			store.serviceCredentials,
		),
	);

	return {
		modelCredential: computed(() => configuration.value.modelCredential),
		modelConfigured: computed(() => configuration.value.modelConfigured),
		sandboxCredentialId: computed(() => configuration.value.sandboxCredentialId),
		sandboxConfigured: computed(() => configuration.value.sandboxConfigured),
		searchCredential: computed(() => configuration.value.searchCredential),
		searchState: computed(() => configuration.value.searchState),
		nativeSearchWarning: computed(() => {
			if (configuration.value.searchState !== 'native') return;
			if (!store.settings?.searchNativeAvailable) return 'instanceAi.onboarding.search.unavailable';
			if (store.settings.permissions.webSearch === 'always_allow') return;
			return store.settings.envManaged?.permissions?.includes('webSearch')
				? 'instanceAi.onboarding.search.permissionEnv'
				: 'instanceAi.onboarding.search.permissionRequired';
		}),
		setupCompleted: computed(() => configuration.value.setupCompleted),
		hasSetupProgress: computed(() => configuration.value.hasSetupProgress),
	};
}
