import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { MODEL_USAGE_MODULE_ID, MODEL_USAGE_READ_SCOPE } from './model-usage.constants';

/**
 * Whether this instance records model calls. The module settings load after the login, so call
 * this in a getter, a guard or a computed value, never at module scope.
 */
export function isModelUsageEnabled(): boolean {
	const settingsStore = useSettingsStore();
	return (
		settingsStore.isModuleActive(MODEL_USAGE_MODULE_ID) &&
		settingsStore.moduleSettings[MODEL_USAGE_MODULE_ID]?.enabled === true
	);
}

/** Whether the user can open the page: model usage is recorded and the user may read it. */
export function canViewModelUsage(): boolean {
	return isModelUsageEnabled() && useRBACStore().hasScope(MODEL_USAGE_READ_SCOPE);
}
