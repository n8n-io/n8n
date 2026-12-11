import { getCurrentScope, onScopeDispose, ref } from 'vue';

const FINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/**
 * Calls `fetch` at once and then every `intervalMs`, while the comparison has a status that is not
 * final. One failed request does not end the polling. It ends with `stop`, with a final status, or
 * when the scope of the component ends.
 */
export function useComparisonPolling(fetch: () => Promise<{ status: string }>, intervalMs = 3000) {
	const polling = ref(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let generation = 0;

	function stop() {
		// A request that is in flight finds a new generation when it ends, and does nothing.
		generation += 1;
		polling.value = false;
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
	}

	async function tick(own: number) {
		let final = false;
		try {
			final = FINAL_STATUSES.has((await fetch()).status);
		} catch {
			// The next tick tries again.
		}
		if (own !== generation) return;
		if (final) {
			stop();
			return;
		}
		timer = setTimeout(() => {
			void tick(own);
		}, intervalMs);
	}

	function start() {
		if (polling.value) return;
		polling.value = true;
		generation += 1;
		void tick(generation);
	}

	if (getCurrentScope()) onScopeDispose(stop);

	return { polling, start, stop };
}
