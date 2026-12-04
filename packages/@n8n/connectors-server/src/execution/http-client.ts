import {
	type ApiKeyAuthMethod,
	type HttpMethod,
	isAllowedUrl,
	joinUrl,
	renderString,
} from '@n8n/connectors-manifest';

import { ToolError } from '../errors';

/** The auth of an API key connection, ready to use for requests. */
export interface ConnectionAuth {
	method: ApiKeyAuthMethod;
	data: Record<string, string>;
	/** The manifest base URL, or the connection's override. An MCP-only integration has none. */
	baseUrl: string | undefined;
	/** The manifest headers for API requests. They are not sent to the MCP server. */
	headers: Record<string, string>;
	allowedHosts: string[];
}

export interface OutgoingRequest {
	method: HttpMethod;
	path: string;
	query?: Record<string, unknown>;
	headers?: Record<string, string>;
	body?: unknown;
}

export interface HttpResponse {
	status: number;
	body: unknown;
}

export interface HttpClientOptions {
	timeoutMs: number;
	maxResponseBytes: number;
}

function queryValue(value: unknown): string {
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean') return value.toString();
	return JSON.stringify(value) ?? '';
}

/** Renders the `inject` rules of an auth method into headers and query parameters. */
export function renderAuth(auth: Pick<ConnectionAuth, 'method' | 'data'>) {
	const ctx = { input: {}, auth: auth.data };
	const headers: Record<string, string> = {};
	const query: Record<string, string> = {};
	for (const [name, template] of Object.entries(auth.method.inject.headers ?? {})) {
		headers[name] = queryValue(renderString(template, ctx));
	}
	for (const [name, template] of Object.entries(auth.method.inject.query ?? {})) {
		query[name] = queryValue(renderString(template, ctx));
	}
	return { headers, query };
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) {
			await reader.cancel();
			throw new ToolError(`The response is larger than ${maxBytes} bytes. Request less data.`);
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/**
 * Sends a request with the connection's credentials. The final URL must match
 * the allowed hosts, so credentials never go to another host.
 */
export async function sendRequest(
	auth: ConnectionAuth,
	request: OutgoingRequest,
	options: HttpClientOptions,
): Promise<HttpResponse> {
	if (!auth.baseUrl) throw new ToolError('This integration has no API URL.');
	const url = joinUrl(auth.baseUrl, request.path);
	const injected = renderAuth(auth);
	for (const [name, value] of Object.entries({ ...(request.query ?? {}), ...injected.query })) {
		url.searchParams.set(name, queryValue(value));
	}
	if (!isAllowedUrl(url, auth.allowedHosts)) {
		throw new ToolError(`The host ${url.host} is not allowed for this integration.`);
	}

	const headers: Record<string, string> = {
		'User-Agent': 'n8n-connectors',
		Accept: 'application/json',
		...auth.headers,
		...(request.headers ?? {}),
		...injected.headers,
	};
	let body: string | undefined;
	if (request.body !== undefined && request.method !== 'GET') {
		body = JSON.stringify(request.body);
		headers['Content-Type'] = 'application/json';
	}

	let response: Response;
	try {
		// `fetch` drops the Authorization header when a redirect goes to another origin.
		response = await fetch(url, {
			method: request.method,
			headers,
			body,
			signal: AbortSignal.timeout(options.timeoutMs),
		});
	} catch (error) {
		const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'failed';
		throw new ToolError(`The request to ${url.host} ${reason}.`);
	}

	const text = await readBody(response, options.maxResponseBytes);
	let parsed: unknown = text;
	if (text && (response.headers.get('content-type') ?? '').includes('json')) {
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = text;
		}
	}
	return { status: response.status, body: parsed };
}
