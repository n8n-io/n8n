import { isRecord } from '@n8n/utils/is-record';
import type { ProxyServer, RequestMade } from 'n8n-containers/services/proxy';
import { nanoid } from 'nanoid';

// n8n reaches the proxy container via its internal docker network alias.
export const PROXY_INTERNAL_URL = 'http://proxyserver:1080';

/** A request body recorded by MockServer can be a raw string or a wrapped object. */
function parseBody(body: unknown): unknown {
	if (body === undefined || body === null) return undefined;
	if (typeof body === 'string') {
		try {
			return JSON.parse(body);
		} catch {
			return body;
		}
	}
	if (isRecord(body) && body.json !== undefined) return body.json;
	return body;
}

/** Read a header value case-insensitively from a recorded request. */
export function getHeader(request: RequestMade['httpRequest'], name: string): string | undefined {
	const headers: unknown = request?.headers;
	if (!isRecord(headers)) return undefined;
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lower) return Array.isArray(value) ? value[0] : String(value);
	}
	return undefined;
}

/** All requests MockServer received for the given path. */
export async function requestsForPath(proxy: ProxyServer, path: string): Promise<RequestMade[]> {
	const all = await proxy.getAllRequestsMade();
	return all.filter((r) => r.httpRequest?.path === path);
}

/** Parsed event payloads delivered to the given path. */
export async function deliveredEvents(
	proxy: ProxyServer,
	path: string,
): Promise<Array<Record<string, unknown>>> {
	const requests = await requestsForPath(proxy, path);
	return requests.map((r) => parseBody(r.httpRequest?.body)).filter(isRecord);
}

/** Unique proxy path + a matching 200 expectation so MockServer serves rather than forwards. */
export async function makeSink(
	proxy: ProxyServer,
	method = 'POST',
): Promise<{ path: string; url: string }> {
	const path = `/log-stream/${nanoid()}`;
	await proxy.createExpectation({
		httpRequest: { method, path },
		httpResponse: { statusCode: 200, body: 'ok' },
	});
	return { path, url: `${PROXY_INTERNAL_URL}${path}` };
}
