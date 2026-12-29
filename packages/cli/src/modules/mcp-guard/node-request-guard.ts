import { Readable } from 'node:stream';
import { Container } from '@n8n/di';
import type { EvalLlmMockHandler } from 'n8n-core';
import type { IHttpRequestOptions, INode } from 'n8n-workflow';

import {
	type CredentialCarrier,
	hideCredentialCarriers,
} from '../instance-ai/eval/request-sanitizer';

import { HttpSimulator, isGenericHttpNode } from './http-simulator';
import type { HydrationModel } from './hydration-llm';
import type { CapturedRequest } from './network';
import { canonicalHost, isTokenExchange, vendorForRequest } from './vendor-knowledge';

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

const isStream = (body: unknown): boolean =>
	typeof body === 'object' &&
	body !== null &&
	typeof (body as { pipe?: unknown }).pipe === 'function';

function toUrl(options: IHttpRequestOptions): URL {
	const base = options.baseURL?.replace(/\/+$/, '');
	const url = new URL(
		ABSOLUTE_URL.test(options.url) || !base
			? options.url
			: `${base}/${options.url.replace(/^\/+/, '')}`,
	);
	for (const [key, value] of Object.entries(options.qs ?? {})) {
		for (const item of Array.isArray(value) ? value : [value]) {
			if (item !== undefined && item !== null) url.searchParams.append(key, String(item));
		}
	}
	return url;
}

function toHeaders(options: IHttpRequestOptions): Record<string, string> {
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(options.headers ?? {})) {
		if (value !== undefined && value !== null) headers[name.toLowerCase()] = String(value);
	}
	const auth = options.auth;
	if (auth && headers.authorization === undefined) {
		const pair = `${auth.username}:${auth.password}`;
		headers.authorization = `Basic ${Buffer.from(pair).toString('base64')}`;
	}
	return headers;
}

// A stream or a form is not read: the guard sees the request without a body, so it is a write.
function toBody(options: IHttpRequestOptions, headers: Record<string, string>): Buffer | undefined {
	const body = options.body as unknown;
	if (body === undefined || body === null || isStream(body)) return undefined;
	if (Buffer.isBuffer(body)) return body;
	if (typeof body === 'string') return Buffer.from(body);
	if (body instanceof URLSearchParams) return Buffer.from(body.toString());
	if (typeof body !== 'object' || 'getHeaders' in body) return undefined;
	// A legacy `form` body arrives as an object with the form type. Its bytes must match that type.
	if (/^application\/x-www-form-urlencoded\b/i.test(headers['content-type'] ?? '')) {
		return Buffer.from(formEncoded(body).toString());
	}
	headers['content-type'] ??= 'application/json';
	return Buffer.from(JSON.stringify(body));
}

/** The fields of a form object. An array repeats its field, an object field becomes JSON. */
function formEncoded(body: object): URLSearchParams {
	const form = new URLSearchParams();
	for (const [key, value] of Object.entries(body)) {
		for (const item of Array.isArray(value) ? value : [value]) {
			if (item === undefined || item === null) continue;
			form.append(key, typeof item === 'object' ? JSON.stringify(item) : String(item));
		}
	}
	return form;
}

const isBinary = (value: unknown): boolean => Buffer.isBuffer(value) || isStream(value);

// The legacy `formData` option reaches the guard as a plain object. A file is a Buffer, a stream or
// `{ value, options }`. The guard cannot send such a file to the gym, so it refuses the call.
function holdsFile(body: unknown): boolean {
	if (typeof body !== 'object' || body === null || Array.isArray(body) || isBinary(body)) {
		return false;
	}
	return Object.values(body).some(
		(field) =>
			isBinary(field) ||
			(typeof field === 'object' &&
				field !== null &&
				isBinary((field as { value?: unknown }).value)),
	);
}

// The guard knows a request when a vendor serves its host and path, or when it is a token exchange.
const hasVendor = (req: CapturedRequest): boolean =>
	isTokenExchange(req) ||
	vendorForRequest(canonicalHost(req.url.hostname), req.url.pathname) !== undefined;

/** The request of a node, as the guard reads it. */
export function toCapturedRequest(options: IHttpRequestOptions): CapturedRequest {
	const headers = toHeaders(options);
	return {
		method: (options.method ?? 'GET').toUpperCase(),
		url: toUrl(options),
		headers,
		body: toBody(options, headers),
	};
}

// The node reads the answer as bytes. Text would change every byte above 127.
const BINARY_ENCODINGS: ReadonlySet<string | undefined> = new Set([
	'arraybuffer',
	'blob',
	'stream',
]);

async function toMockResponse(
	res: Response,
	encoding: IHttpRequestOptions['encoding'],
	fullResponse: boolean | undefined,
) {
	const headers: Record<string, string> = {};
	res.headers.forEach((value, key) => {
		headers[key] = value;
	});
	if (BINARY_ENCODINGS.has(encoding)) {
		const bytes = Buffer.from(await res.arrayBuffer());
		// A node that asks only for the body of a stream calls `.on()` on it. The core wraps the bytes of a
		// full response itself.
		return {
			statusCode: res.status,
			headers,
			body: encoding === 'stream' && !fullResponse ? Readable.from([bytes]) : bytes,
		};
	}
	const text = await res.text();
	let body: unknown = text;
	if (/json/i.test(res.headers.get('content-type') ?? '')) {
		try {
			body = JSON.parse(text);
		} catch {
			// Not JSON after all. Keep the text.
		}
	}
	return { statusCode: res.status, headers, body };
}

const QUERY_AUTH_TYPES: ReadonlySet<string> = new Set(['httpQueryAuth']);
const CUSTOM_AUTH_TYPES: ReadonlySet<string> = new Set([
	'httpCustomAuth',
	'httpTemplatedCustomAuth',
]);

/**
 * The HTTP Request node adds the values of some credential types to the query or the body by
 * itself, under names that no key rule knows. Tell which part the credential of this node fills.
 * An expression can give any type, so it counts as the widest one. A node with no credential adds
 * nothing: its query is what the builder wrote, and the node config shows it to the model anyway.
 */
function credentialCarrier(node: INode): CredentialCarrier | undefined {
	const { authentication, genericAuthType } = node.parameters ?? {};
	if (typeof authentication === 'string' && authentication.startsWith('=')) return 'custom';
	// A credential type of a service can add a key to the query in its own `authenticate`.
	if (authentication === 'predefinedCredentialType') return 'query';
	if (authentication !== 'genericCredentialType' || typeof genericAuthType !== 'string') {
		return undefined;
	}
	if (CUSTOM_AUTH_TYPES.has(genericAuthType) || genericAuthType.startsWith('=')) return 'custom';
	return QUERY_AUTH_TYPES.has(genericAuthType) ? 'query' : undefined;
}

export interface NodeRequestGuardScope {
	model: HydrationModel;
	chatId: string | undefined;
	agentId: string | undefined;
}

/**
 * The guard of one node execution in a test chat. The request helpers of the node ask it just before
 * they send a request: the reads and writes go to the guard, a token exchange goes on to the network.
 */
export function createNodeRequestGuard(scope: NodeRequestGuardScope): EvalLlmMockHandler {
	return async (options, node) => {
		const req = toCapturedRequest(options);
		// A host with no vendor gets a simulated answer when the HTTP Request node calls it. Another node,
		// or a host with a vendor, goes to the guard.
		if (isGenericHttpNode(node) && !hasVendor(req)) {
			// The mock reads `url` only. Give it the address that the guard resolved from `baseURL` and `qs`.
			const carrier = credentialCarrier(node);
			const { url, body } = carrier
				? hideCredentialCarriers({ url: req.url.href, body: options.body }, carrier)
				: { url: req.url.href, body: options.body };
			const resolved = { ...options, url, body, baseURL: undefined, qs: undefined };
			return await Container.get(HttpSimulator).respond(resolved, node, scope);
		}
		// A file in the body would become a list of numbers in JSON, and reach the hydration prompt.
		if (holdsFile(options.body)) {
			return await toMockResponse(
				new Response('mcp-guard: a preview chat cannot send a file. Send the call without it.', {
					status: 400,
				}),
				options.encoding,
				options.returnFullResponse,
			);
		}
		// Load the guard only when a node tool makes a call. Most chats never do.
		const { HttpGuardService } = await import('./http-guard.service.js');
		const res = await Container.get(HttpGuardService).handle(req, scope);
		return res === undefined
			? undefined
			: await toMockResponse(res, options.encoding, options.returnFullResponse);
	};
}
