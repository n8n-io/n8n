import { computed, onScopeDispose, ref, watch, type Ref } from 'vue';
import { useRootStore } from '@n8n/stores/useRootStore';

import { getBrowserRecording, stopBrowserRecording } from '../instanceAi.api';

const POLL_MS = 3000;

/**
 * Whether the Assistant records the browser steps of a thread, and how many it has noted.
 * It reads the state when the thread changes and when a run starts or ends, and polls while
 * a run is active so the count moves.
 */
export function useBrowserRecordingState(
	threadId: Ref<string | undefined>,
	isStreaming: Ref<boolean>,
) {
	const rootStore = useRootStore();
	const recording = ref(false);
	const stepCount = ref(0);
	let timer: ReturnType<typeof setInterval> | undefined;

	async function refresh(): Promise<void> {
		const id = threadId.value;
		if (!id) {
			recording.value = false;
			stepCount.value = 0;
			return;
		}
		try {
			const state = await getBrowserRecording(rootStore.restApiContext, id);
			// A late answer for a thread the user has left must not show on this one.
			if (id !== threadId.value) return;
			recording.value = state.recording;
			stepCount.value = state.stepCount;
		} catch {
			// The chip is a hint. A failed read keeps the last state.
		}
	}

	async function stop(): Promise<void> {
		const id = threadId.value;
		if (!id) return;
		recording.value = false;
		stepCount.value = 0;
		try {
			await stopBrowserRecording(rootStore.restApiContext, id);
		} finally {
			await refresh();
		}
	}

	function stopPolling(): void {
		if (timer) clearInterval(timer);
		timer = undefined;
	}

	watch(
		threadId,
		async () => {
			await refresh();
		},
		{ immediate: true },
	);
	watch(isStreaming, async (streaming) => {
		stopPolling();
		if (streaming) {
			timer = setInterval(() => {
				refresh().catch(() => {});
			}, POLL_MS);
		}
		await refresh();
	});
	onScopeDispose(stopPolling);

	return { isRecording: computed(() => recording.value), stepCount, stop, refresh };
}
