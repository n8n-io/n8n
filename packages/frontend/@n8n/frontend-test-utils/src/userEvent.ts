import { onTestFinished, vi } from 'vitest';

/** Pass the result to userEvent.setup() in a test that controls time. */
export function useUserEventTimers() {
	onTestFinished(() => {
		vi.useRealTimers();
	});
	vi.useFakeTimers();
	return {
		// Vue ignores a bubbling event if its timestamp matches the listener's start time.
		advanceTimers(ms: number) {
			vi.advanceTimersByTime(Math.max(1, ms));
		},
	};
}
