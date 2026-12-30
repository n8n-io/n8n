import { onBeforeUnmount, onMounted, readonly, ref } from 'vue';

/** Small enough that one batch does not block a pan or zoom of the canvas. */
const BATCH_SIZE = 4;
/** Mounts also when the browser is never idle, for example during an execution. */
const IDLE_TIMEOUT = 1000;

const queue = new Set<() => void>();
let isScheduled = false;

function schedule() {
	if (isScheduled || queue.size === 0) return;
	isScheduled = true;

	// Safari has no `requestIdleCallback`.
	if (typeof window.requestIdleCallback === 'function') {
		window.requestIdleCallback(mountBatch, { timeout: IDLE_TIMEOUT });
	} else {
		window.setTimeout(mountBatch);
	}
}

function mountBatch() {
	isScheduled = false;
	let mounted = 0;
	// Each call removes its own entry from the queue.
	for (const mount of queue) {
		mount();
		if (++mounted === BATCH_SIZE) break;
	}
	schedule();
}

/**
 * Tells when to mount a part of a canvas element that is not visible at first. All such parts
 * mount in small batches while the browser is idle, so they do not delay the first paint.
 * `mountNow` mounts the part before its turn.
 */
export function useIdleMount() {
	const isMounted = ref(false);

	function mountNow() {
		queue.delete(mountNow);
		isMounted.value = true;
	}

	onMounted(() => {
		if (isMounted.value) return;
		queue.add(mountNow);
		schedule();
	});
	onBeforeUnmount(() => queue.delete(mountNow));

	return { isMounted: readonly(isMounted), mountNow };
}
