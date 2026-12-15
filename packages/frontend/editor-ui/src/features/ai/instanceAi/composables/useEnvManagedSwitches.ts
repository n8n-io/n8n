import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import type { InstanceAiPermissions } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';

import {
	INSTANCE_AI_PERMISSIONS_ENV_VAR,
	INSTANCE_AI_SWITCH_ENV_VARS,
	MODEL_TRAINING_ENV_VAR,
	type InstanceAiEnvManagedSwitch,
} from '../constants';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';

/** Admin settings that an env var sets, which the settings page shows as locked. */
export function useEnvManagedSwitches() {
	const i18n = useI18n();
	const store = useInstanceAiSettingsStore();
	const settingsStore = useSettingsStore();

	function lockReason(envVar: string): string {
		return i18n.baseText('settings.n8nAgent.envManaged.description', {
			interpolate: { envVar },
		});
	}

	/** The reason a switch is locked, or `undefined` when an admin can change it. */
	function envManagedReason(key: InstanceAiEnvManagedSwitch): string | undefined {
		if (!store.isEnvManagedSwitch(key)) return undefined;
		return lockReason(INSTANCE_AI_SWITCH_ENV_VARS[key]);
	}

	/** The reason an approval setting is locked, or `undefined` when an admin can change it. */
	function permissionEnvManagedReason(key: keyof InstanceAiPermissions): string | undefined {
		if (!store.isEnvManagedPermission(key)) return undefined;
		return lockReason(INSTANCE_AI_PERMISSIONS_ENV_VAR);
	}

	/** The reason the model training switch is locked, or `undefined` when an admin can change it. */
	const modelTrainingEnvManagedReason = computed(() =>
		settingsStore.settings.ai?.allowModelTrainingManagedByEnv
			? lockReason(MODEL_TRAINING_ENV_VAR)
			: undefined,
	);

	/** An env var keeps the sandbox off, so adding or enabling one has no effect. */
	const isSandboxLockedOff = computed(
		() => store.isEnvManagedSwitch('sandboxEnabled') && store.settings?.sandboxEnabled !== true,
	);

	return {
		isEnvManaged: store.isEnvManagedSwitch,
		envManagedReason,
		permissionEnvManagedReason,
		modelTrainingEnvManagedReason,
		isSandboxLockedOff,
	};
}
