const FALLBACK = '/';

/**
 * Returns `value` when it is a relative path on this origin, else `/`.
 * Rejects `//host` and `/\host`, which browsers treat as other origins.
 */
export function safeRedirect(value: unknown): string {
	if (typeof value !== 'string' || !value.startsWith('/')) return FALLBACK;
	if (value.startsWith('//') || value.startsWith('/\\')) return FALLBACK;
	try {
		const url = new URL(value, window.location.origin);
		if (url.origin !== window.location.origin) return FALLBACK;
		if (url.pathname === '/signin') return FALLBACK;
		return `${url.pathname}${url.search}${url.hash}`;
	} catch {
		return FALLBACK;
	}
}
