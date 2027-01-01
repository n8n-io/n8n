export const DEFAULT_API_ENDPOINT = 'api';
const API_VERSION = 'v1';

/** Strip leading and trailing whitespace and slashes, falling back to the default endpoint. */
export function normalizeApiEndpoint(apiEndpoint?: string): string {
	return apiEndpoint?.trim().replace(/^\/+|\/+$/g, '') || DEFAULT_API_ENDPOINT;
}

/** The path of a URL, or the whole string if it is not a valid URL. */
function urlPath(url: string): string {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

/** Split a configured URL into the instance URL and the public API URL. */
export function resolveApiUrl(
	baseUrl: string,
	apiEndpoint?: string,
): { instanceUrl: string; apiUrl: string } {
	const url = baseUrl.replace(/\/+$/, '');
	const suffix = `/${normalizeApiEndpoint(apiEndpoint)}/${API_VERSION}`;
	// A full API URL is used as is. The default `/api/v1` path is always accepted,
	// so a saved custom endpoint does not break a full URL for another instance.
	const path = urlPath(url);
	const fullApiUrlSuffix = [suffix, `/${DEFAULT_API_ENDPOINT}/${API_VERSION}`].find(
		(candidate) => path.endsWith(candidate) && url.endsWith(candidate),
	);
	return fullApiUrlSuffix
		? { instanceUrl: url.slice(0, -fullApiUrlSuffix.length), apiUrl: url }
		: { instanceUrl: url, apiUrl: `${url}${suffix}` };
}

/** Compare two URLs, ignoring a trailing slash, the default port and the case of the host. */
export function isSameUrl(a: string, b: string): boolean {
	if (!URL.canParse(a) || !URL.canParse(b)) return false;
	const normalize = (url: string) => new URL(url).href.replace(/\/+$/, '');
	return normalize(a) === normalize(b);
}
