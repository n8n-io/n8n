import { SELF_HEALING_FLAG } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { usePostHog } from '@/app/stores/posthog.store';

/** Sets the settings, plan, and PostHog flag that decide whether self-healing is available. */
export function setSelfHealingAvailability(
	options: {
		setting?: boolean;
		cloudManaged?: boolean;
		flag?: boolean;
		plan?: string;
	} = {},
) {
	const { setting = true, cloudManaged = false, flag = true, plan = 'Community' } = options;
	const settingsStore = useSettingsStore();
	settingsStore.moduleSettings = {
		'instance-ai': {
			workflowSuggestionsEnabled: setting,
			enabled: true,
			setupCompleted: true,
			cloudManaged,
		},
	} as typeof settingsStore.moduleSettings;
	settingsStore.settings.license = { planName: plan } as typeof settingsStore.settings.license;
	usePostHog().overrides[SELF_HEALING_FLAG] = { value: flag };
}
