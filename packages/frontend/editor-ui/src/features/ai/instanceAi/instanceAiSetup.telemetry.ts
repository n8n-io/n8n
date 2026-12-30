import { deriveInstanceAiSetupState } from '@n8n/api-types';
import type { InstanceAiAdminSettingsResponse, InstanceAiProviderConnection } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { ref, watch } from 'vue';

import {
	modelProviderForCredentialType,
	INSTANCE_AI_SEARCH_PROVIDERS,
} from './instanceAiConnection.constants';
import { useInstanceAiSettingsStore } from './instanceAiSettings.store';

type SetupPageViewedProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.INSTANCE_AI.USER_VIEWED_AI_ASSISTANT_SETUP_PAGE
>;
type SetupSnapshot = Omit<SetupPageViewedProps, 'page'>;

function envSearchProvider(settings: InstanceAiAdminSettingsResponse) {
	if (settings.searchNative) return 'native';
	if (settings.envManaged?.search.apiKey) return 'brave';
	if (settings.envManaged?.search.url) return 'searxng';
	return null;
}

/**
 * Configuration state of each setup component, from the same
 * `deriveInstanceAiSetupState` derivation the backend snapshot uses.
 */
export function buildSetupSnapshot(
	settings: InstanceAiAdminSettingsResponse,
	modelCredentials: InstanceAiProviderConnection[],
	serviceCredentials: InstanceAiProviderConnection[],
): SetupSnapshot {
	const state = deriveInstanceAiSetupState(settings);
	const modelCredentialType = modelCredentials.find(
		(credential) => credential.id === settings.modelCredentialId,
	)?.type;
	const modelProvider =
		state.modelSource === 'ui'
			? (modelProviderForCredentialType(modelCredentialType) ?? null)
			: null;
	const searchCredentialType = serviceCredentials.find(
		(credential) => credential.id === settings.searchCredentialId,
	)?.type;
	const searchProvider =
		state.webSearchSource === 'ui'
			? (INSTANCE_AI_SEARCH_PROVIDERS.find(
					(provider) => provider.credentialType === searchCredentialType,
				)?.id ?? null)
			: state.webSearchSource === 'env'
				? envSearchProvider(settings)
				: null;
	return {
		model_source: state.modelSource,
		model_provider: modelProvider,
		model_name: state.modelSource === 'none' ? null : settings.modelName,
		sandbox_source: state.sandboxSource,
		sandbox_type: state.sandboxType,
		web_search_source: state.webSearchSource,
		web_search_provider: state.webSearchSource === 'native' ? 'native' : searchProvider,
	};
}

/**
 * Reports one "User viewed AI Assistant setup page" per view of a setup
 * surface, once the settings load so the snapshot reflects real state.
 * Managed deployments (cloud, proxy) never emit: there is nothing to set up.
 */
export function useSetupPageViewTelemetry(page: SetupPageViewedProps['page']): void {
	const telemetry = useTelemetry();
	const store = useInstanceAiSettingsStore();
	const emitted = ref(false);
	watch(
		() => (store.isLoading ? null : store.settings),
		(settings) => {
			if (!settings || emitted.value) return;
			if (store.isCloudManaged || store.isProxyEnabled) return;
			emitted.value = true;
			telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_VIEWED_AI_ASSISTANT_SETUP_PAGE, {
				page,
				...buildSetupSnapshot(settings, store.instanceModelCredentials, store.serviceCredentials),
			});
		},
		{ immediate: true },
	);
}
