/**
 * Tells whether a URL may receive credentials. Only `http:` and `https:` URLs
 * whose host (with port, if any) is listed exactly are allowed.
 */
export function isAllowedUrl(url: string | URL, allowedHosts: string[]): boolean {
	let parsed: URL;
	try {
		parsed = typeof url === 'string' ? new URL(url) : url;
	} catch {
		return false;
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
	if (parsed.username || parsed.password) return false;
	const host = parsed.host.toLowerCase();
	return allowedHosts.some((allowed) => allowed.toLowerCase() === host);
}

/**
 * Joins a base URL and a request path. The path is always relative to the base
 * path, so `/user` on `https://ghe.example.com/api/v3` gives `/api/v3/user`.
 */
export function joinUrl(baseUrl: string, path: string): URL {
	const base = new URL(baseUrl);
	const basePath = base.pathname.replace(/\/+$/, '');
	const relative = path.startsWith('/') ? path : `/${path}`;
	const [pathname, search] = relative.split('?', 2);
	base.pathname = `${basePath}${pathname}`;
	base.search = search ? `?${search}` : '';
	return base;
}
