import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { computed } from 'vue';
import {
	EXECUTION_LIMITS_MODULE_ID,
	EXECUTION_LIMITS_READ_SCOPE,
	EXECUTION_LIMITS_UPDATE_SCOPE,
	EXECUTION_LIMITS_VIEW,
} from '../execution-limits.constants';
import { isExecutionLimitsSettingsFlagEnabled } from '../execution-limits.flag';

export function useExecutionLimitsAccess() {
	const settingsStore = useSettingsStore();
	const rbacStore = useRBACStore();

	const canReadExecutionLimits = computed(
		() =>
			isExecutionLimitsSettingsFlagEnabled() &&
			Boolean(settingsStore.isModuleActive(EXECUTION_LIMITS_MODULE_ID)) &&
			Boolean(settingsStore.isEnterpriseFeatureEnabled.executionLimits) &&
			rbacStore.hasScope(EXECUTION_LIMITS_READ_SCOPE),
	);

	const canUpdateExecutionLimits = computed(
		() => canReadExecutionLimits.value && rbacStore.hasScope(EXECUTION_LIMITS_UPDATE_SCOPE),
	);

	return {
		canReadExecutionLimits,
		canUpdateExecutionLimits,
		entryRouteName: EXECUTION_LIMITS_VIEW,
	};
}
