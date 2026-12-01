import { computed, ref } from 'vue';

import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useBrowserUseConnection } from './useBrowserUseConnection';

/**
 * Browser connection state and the connect action for a node's settings. Outside the
 * Assistant view nothing listens for the browser state, so `watchStatus` starts the listener.
 */
export function useConnectBrowserFromNode() {
	const settingsStore = useInstanceAiSettingsStore();
	const { ensureConnected } = useBrowserUseConnection();
	const isConnecting = ref(false);

	const isConnected = computed(() => settingsStore.browserConnected);
	const isStatusLoaded = computed(() => settingsStore.browserStatusLoaded);

	async function watchStatus(): Promise<void> {
		settingsStore.startBrowserPushListener();
		await settingsStore.fetchBrowserStatus();
	}

	async function connectBrowser(): Promise<void> {
		isConnecting.value = true;
		try {
			await ensureConnected('browser_script_node');
		} finally {
			isConnecting.value = false;
		}
	}

	return { isConnected, isStatusLoaded, isConnecting, watchStatus, connectBrowser };
}
