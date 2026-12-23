import type { N8nEnvFeatFlags } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG } from './execution-limits.constants';

export function isExecutionLimitsProjectPoliciesFlagEnabled(): boolean {
	const settingsStore = useSettingsStore();
	const flag =
		settingsStore.settings.envFeatureFlags?.[EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG] ??
		(import.meta.env as N8nEnvFeatFlags)[EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG];
	return flag === 'true';
}
