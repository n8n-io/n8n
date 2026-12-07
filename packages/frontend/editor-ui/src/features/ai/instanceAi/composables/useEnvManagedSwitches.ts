import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';

import { INSTANCE_AI_SWITCH_ENV_VARS, type InstanceAiEnvManagedSwitch } from '../constants';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';

/** Admin switches that an env var sets, which the settings page shows as locked. */
export function useEnvManagedSwitches() {
	const i18n = useI18n();
	const store = useInstanceAiSettingsStore();

	/** The reason a switch is locked, or `undefined` when an admin can change it. */
	function envManagedReason(key: InstanceAiEnvManagedSwitch): string | undefined {
		if (!store.isEnvManagedSwitch(key)) return undefined;
		return i18n.baseText('settings.n8nAgent.envManaged.description', {
			interpolate: { envVar: INSTANCE_AI_SWITCH_ENV_VARS[key] },
		});
	}

	/** An env var keeps the sandbox off, so adding or enabling one has no effect. */
	const isSandboxLockedOff = computed(
		() => store.isEnvManagedSwitch('sandboxEnabled') && store.settings?.sandboxEnabled !== true,
	);

	return { isEnvManaged: store.isEnvManagedSwitch, envManagedReason, isSandboxLockedOff };
}
