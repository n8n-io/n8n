import { computed, inject } from 'vue';
import { useStorage } from '@n8n/composables/useStorage';

import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { CloudBrowserTasksKey } from './useCloudBrowserTasks';

/** localStorage key that remembers that the user dismissed the hint. */
export const LOCAL_BROWSER_COACHMARK_STORAGE_KEY = 'N8N_INSTANCE_AI_LOCAL_BROWSER_HINT_DISMISSED';

/**
 * Tells the user that a browser task runs in a virtual browser, and that they can connect their
 * local browser from the + menu instead. The hint remembers its dismissal in this browser.
 */
export function useLocalBrowserCoachmark() {
	// Only the thread view provides the tasks, so the composer on the empty state never shows this.
	const cloudBrowserTasks = inject(CloudBrowserTasksKey, undefined);
	const settingsStore = useInstanceAiSettingsStore();
	const dismissed = useStorage(LOCAL_BROWSER_COACHMARK_STORAGE_KEY);

	// A session key appears once the first site passes its access check, so the hint waits until
	// after that site's approval, or shows straight away for a site that needs none.
	const hasOpenBrowser = computed(() =>
		Boolean(
			cloudBrowserTasks?.value.some((task) => task.state === 'running' && task.sessionKey !== ''),
		),
	);

	const shouldShowCoachmark = computed(
		() =>
			hasOpenBrowser.value &&
			settingsStore.isBrowserUseAvailable &&
			settingsStore.browserStatusLoaded &&
			settingsStore.browserUseConnectionStatus === 'none' &&
			dismissed.value !== 'true',
	);

	function onDismissCoachmark() {
		dismissed.value = 'true';
	}

	return { shouldShowCoachmark, onDismissCoachmark };
}
