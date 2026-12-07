import { onScopeDispose, ref, toValue, type MaybeRefOrGetter } from 'vue';

/** Long enough that a pointer only crossing the rail opens nothing */
export const PEEK_OPEN_DELAY = 80;
/** Long enough to cross the gap between the rail and the panel */
export const PEEK_CLOSE_DELAY = 100;
/** How far past the panel's edges the pointer still counts as near the panel, in pixels */
export const PEEK_EDGE_BUFFER = 10;
/** How long the panel stays while the pointer rests near its edges */
export const PEEK_EDGE_LINGER = 2000;
/** How long an open panel waits for the next navigation to mount, see `carryOver` */
export const PEEK_CARRY_OVER_WINDOW = 2000;

// Each layout mounts its own navigation, so a page with another layout, such as the
// Assistant, mounts a new one. The new one is created before the old one goes away, so
// both share the open panel, and it does not close and open again.
const shared = { itemId: ref<string | null>(null), live: 0, lastDisposedAt: 0 };

/**
 * The floating panel of the collapsed navigation. Hovering a rail item opens its panel
 * after a short delay, so a pointer that only crosses the rail opens nothing. Once a panel
 * is open, the next rail item switches it at once. The panel closes a moment after the
 * pointer leaves both the rail and the panel, so a short gap between them does not close it.
 */
export function useNavigationPeek(
	options: {
		enabled?: MaybeRefOrGetter<boolean>;
		openDelay?: number;
		closeDelay?: number;
		/** Keep the open panel when the navigation unmounts and a new one mounts soon after */
		carryOver?: boolean;
	} = {},
) {
	const {
		enabled = true,
		openDelay = PEEK_OPEN_DELAY,
		closeDelay = PEEK_CLOSE_DELAY,
		carryOver = false,
	} = options;

	if (carryOver) {
		// No navigation is mounted and the last one went away a while ago: start closed.
		const isStale =
			shared.live === 0 && Date.now() - shared.lastDisposedAt > PEEK_CARRY_OVER_WINDOW;
		if (isStale || !toValue(enabled)) shared.itemId.value = null;
		shared.live++;
	}
	const peekItemId = carryOver ? shared.itemId : ref<string | null>(null);
	let openTimer: ReturnType<typeof setTimeout> | undefined;
	let closeTimer: ReturnType<typeof setTimeout> | undefined;

	function clearTimers() {
		clearTimeout(openTimer);
		clearTimeout(closeTimer);
		openTimer = undefined;
		closeTimer = undefined;
	}

	function onItemEnter(itemId: string) {
		if (!toValue(enabled)) return;
		clearTimers();
		if (peekItemId.value !== null) {
			peekItemId.value = itemId;
			return;
		}
		openTimer = setTimeout(() => {
			openTimer = undefined;
			// The panel can dock while the delay runs, for example after a route change.
			if (toValue(enabled)) peekItemId.value = itemId;
		}, openDelay);
	}

	/**
	 * The pointer left the rail or the panel. With `linger`, it rests near the panel's edges,
	 * so the panel waits longer before it closes.
	 */
	function onLeave({ linger = false }: { linger?: boolean } = {}) {
		clearTimeout(openTimer);
		openTimer = undefined;
		if (peekItemId.value === null || closeTimer) return;
		closeTimer = setTimeout(
			() => {
				closeTimer = undefined;
				peekItemId.value = null;
			},
			linger ? PEEK_EDGE_LINGER : closeDelay,
		);
	}

	/** The pointer reached the panel, or came back to the rail, before it closed. */
	function onPanelEnter() {
		clearTimeout(closeTimer);
		closeTimer = undefined;
	}

	/** Opens the panel of an item at once, for example on a click */
	function open(itemId: string) {
		clearTimers();
		if (toValue(enabled)) peekItemId.value = itemId;
	}

	function close() {
		clearTimers();
		peekItemId.value = null;
	}

	onScopeDispose(() => {
		clearTimers();
		if (!carryOver) return;
		shared.live--;
		shared.lastDisposedAt = Date.now();
	});

	return { peekItemId, onItemEnter, onLeave, onPanelEnter, open, close };
}
