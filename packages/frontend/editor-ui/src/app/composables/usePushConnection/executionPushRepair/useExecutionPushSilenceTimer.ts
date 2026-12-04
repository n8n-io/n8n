import { watch, type WatchStopHandle } from 'vue';
import { EXECUTION_PUSH_SILENCE_REPAIR_DELAY } from '@/app/constants';
import type { ExecutionPushSilenceTimerOptions } from './types';

/**
 * Calls `onSilence` when the watched run sends no push message for some time.
 * The caller arms the timer again on each message of the run.
 */
export function useExecutionPushSilenceTimer({
	getExecutionId,
	onSilence,
}: ExecutionPushSilenceTimerOptions) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let isStarted = false;
	let stopWatch: WatchStopHandle | undefined;

	function clear() {
		clearTimeout(timer);
		timer = undefined;
	}

	function arm() {
		clear();
		if (!isStarted || getExecutionId() === undefined) return;
		timer = setTimeout(() => {
			timer = undefined;
			onSilence();
		}, EXECUTION_PUSH_SILENCE_REPAIR_DELAY);
	}

	function start() {
		isStarted = true;
		stopWatch = watch(getExecutionId, arm, { immediate: true });
	}

	function stop() {
		isStarted = false;
		stopWatch?.();
		stopWatch = undefined;
		clear();
	}

	return { arm, clear, start, stop };
}
