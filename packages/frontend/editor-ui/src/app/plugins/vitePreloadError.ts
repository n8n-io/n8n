import { isModalPrefetchRunning } from '@/app/composables/usePrefetchModals';

const VITE_PRELOAD_RELOAD_TS = 'n8n:vite-preload-reloaded-at';
const RELOAD_THROTTLE_MS = 10_000;

/** The errors that did not reload the page, because a background prefetch was running. */
const ignoredErrors = new WeakSet<object>();

function reloadPage(): boolean {
	const last = Number(sessionStorage.getItem(VITE_PRELOAD_RELOAD_TS) ?? 0);
	if (Date.now() - last < RELOAD_THROTTLE_MS) return false;
	sessionStorage.setItem(VITE_PRELOAD_RELOAD_TS, String(Date.now()));
	window.location.reload();
	return true;
}

/**
 * Reloads the page if a navigation failed with an ignored error. A navigation can need the
 * same file as a prefetch, and only the router knows which import failed.
 */
export function reloadAfterFailedNavigation(error: unknown): boolean {
	return typeof error === 'object' && error !== null && ignoredErrors.has(error) && reloadPage();
}

export function registerVitePreloadErrorHandler(): () => void {
	const handler = (event: VitePreloadErrorEvent) => {
		// A failed background prefetch must not reload the page. The import rejects, and
		// opening the modal later loads it again.
		if (isModalPrefetchRunning()) {
			if (event.payload) ignoredErrors.add(event.payload);
			return;
		}

		if (reloadPage()) event.preventDefault();
	};

	window.addEventListener('vite:preloadError', handler);
	return () => window.removeEventListener('vite:preloadError', handler);
}
