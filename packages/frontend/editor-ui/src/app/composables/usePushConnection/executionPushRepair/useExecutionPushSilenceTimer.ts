import { watch, type WatchStopHandle } from 'vue';
import {
	EXECUTION_PUSH_SILENCE_REPAIR_DELAY,
	EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY,
} from '@/app/constants';
import type { ExecutionPushSilenceTimerOptions } from './types';

/**
 * Calls `onSilence` when the watched run sends no push message for some time.
 * The caller arms the timer again on each message of the run, and backs off
 * after each fetch that changes nothing. A hidden tab waits until it is visible.
 */
export function useExecutionPushSilenceTimer({
	getExecutionId,
	onSilence,
}: ExecutionPushSilenceTimerOptions) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let delay = EXECUTION_PUSH_SILENCE_REPAIR_DELAY;
	let isSilentWhileHidden = false;
	let isStarted = false;
	let stopWatch: WatchStopHandle | undefined;

	function clear() {
		clearTimeout(timer);
		timer = undefined;
		isSilentWhileHidden = false;
	}

	function schedule() {
		clear();
		if (!isStarted || getExecutionId() === undefined) return;
		timer = setTimeout(() => {
			timer = undefined;
			if (document.hidden) {
				isSilentWhileHidden = true;
				return;
			}
			onSilence();
		}, delay);
	}

	/** Waits the shortest delay. Call it when the run shows progress. */
	function arm() {
		delay = EXECUTION_PUSH_SILENCE_REPAIR_DELAY;
		schedule();
	}

	/** Doubles the delay up to the maximum. Call it when a fetch changes nothing. */
	function backOff() {
		delay = Math.min(delay * 2, EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY);
		schedule();
	}

	/** Waits the longest delay. Call it when silence is normal for a while. */
	function waitLongest() {
		delay = EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY;
		schedule();
	}

	function isAtLongestDelay() {
		return delay === EXECUTION_PUSH_SILENCE_REPAIR_MAX_DELAY;
	}

	function onVisibilityChange() {
		if (document.hidden || !isSilentWhileHidden) return;
		isSilentWhileHidden = false;
		if (getExecutionId() !== undefined) onSilence();
	}

	function start() {
		isStarted = true;
		document.addEventListener('visibilitychange', onVisibilityChange);
		stopWatch = watch(getExecutionId, arm, { immediate: true });
	}

	function stop() {
		isStarted = false;
		document.removeEventListener('visibilitychange', onVisibilityChange);
		stopWatch?.();
		stopWatch = undefined;
		clear();
	}

	return { arm, backOff, waitLongest, isAtLongestDelay, clear, start, stop };
}
