import type { ProviderAuth } from './provider';
import type { GymRequest, GymResponse } from './types';

/** A request after the Gym read its URL, headers and body. */
export interface ParsedRequest {
	method: string;
	host: string;
	path: string;
	query: URLSearchParams;
	headers: Record<string, string>;
	/** The body as text, as the service received it. Empty when the request has no body. */
	rawBody: string;
	/** The fields of a JSON object body or a form body. `undefined` for any other body. */
	fields: Record<string, unknown> | undefined;
	/** `true` when the body starts like JSON but does not parse. */
	invalidJson: boolean;
}

export const JSON_CONTENT_TYPE = 'application/json';

export type RequestTarget = Pick<ParsedRequest, 'method' | 'host' | 'path' | 'query' | 'headers'>;

/** The URL and headers of a request, without its body. `undefined` for a URL that does not parse. */
export function parseTarget(request: GymRequest): RequestTarget | undefined {
	if (typeof request.url !== 'string') return undefined;
	let url: URL;
	try {
		url = new URL(request.url);
	} catch {
		return undefined;
	}
	return {
		method: (request.method ?? 'GET').toUpperCase(),
		host: url.hostname.toLowerCase(),
		path: url.pathname,
		query: url.searchParams,
		headers: lowerCaseHeaders(request.headers),
	};
}

/**
 * `true` for a path that names the admin API of a Gym (`/_sim/...` or `/_gym/...`). A vendor
 * host never serves it. The check decodes the path, so `%5Fsim`, a mixed case, repeated or
 * back slashes and dot segments name the same path.
 */
export function isAdminPath(path: string): boolean {
	let decoded = path;
	// Decode until the path is stable, so `%255Fsim` decodes too. Each round makes the path
	// shorter, so the loop ends.
	for (;;) {
		let next: string;
		try {
			next = decodeURIComponent(decoded);
		} catch {
			break;
		}
		if (next === decoded) break;
		decoded = next;
	}
	const segments: string[] = [];
	for (const segment of decoded.toLowerCase().replaceAll('\\', '/').split('/')) {
		if (segment === '' || segment === '.') continue;
		if (segment === '..') segments.pop();
		else segments.push(segment);
	}
	return segments[0] === '_sim' || segments[0] === '_gym';
}

/** The UTF-8 bytes of a body that is text or a Buffer. `undefined` for an object body. */
export function textBodyBytes(body: unknown): number | undefined {
	if (typeof body === 'string') return Buffer.byteLength(body);
	if (Buffer.isBuffer(body)) return body.byteLength;
	return undefined;
}

/**
 * Reads the body of a request. A body nested deeper than `maxJsonDepth` objects and arrays is
 * invalid JSON, as for the reference Gym. The check also stops a body that is too deep to turn into
 * JSON text.
 */
export function withBody(
	target: RequestTarget,
	body: unknown,
	maxJsonDepth: number,
): ParsedRequest {
	return {
		...target,
		...readBody(body, (target.headers['content-type'] ?? '').toLowerCase(), maxJsonDepth),
	};
}

function lowerCaseHeaders(headers: Record<string, unknown> | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers ?? {})) {
		if (value === undefined || value === null) continue;
		out[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : scalarText(value);
	}
	return out;
}

type Body = { rawBody: string; fields: Record<string, unknown> | undefined; invalidJson: boolean };

function readBody(body: unknown, contentType: string, maxJsonDepth: number): Body {
	if (body === undefined || body === null || body === '') {
		return { rawBody: '', fields: undefined, invalidJson: false };
	}
	if (Buffer.isBuffer(body)) return readText(body.toString('utf8'), contentType, maxJsonDepth);
	if (typeof body === 'string') return readText(body, contentType, maxJsonDepth);
	if (body instanceof URLSearchParams) {
		return readText(body.toString(), contentType, maxJsonDepth);
	}
	if (isRecord(body)) {
		if (isDeeperThan(body, maxJsonDepth)) {
			return { rawBody: '', fields: undefined, invalidJson: true };
		}
		const rawBody = contentType.includes('x-www-form-urlencoded')
			? new URLSearchParams(stringFields(body)).toString()
			: JSON.stringify(body);
		return { rawBody, fields: body, invalidJson: false };
	}
	return { rawBody: scalarText(body), fields: undefined, invalidJson: false };
}

function scalarText(value: unknown): string {
	return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
}

function readText(text: string, contentType: string, maxJsonDepth: number): Body {
	const trimmed = text.trimStart();
	if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			return { rawBody: text, fields: undefined, invalidJson: true };
		}
		if (isDeeperThan(parsed, maxJsonDepth)) {
			return { rawBody: text, fields: undefined, invalidJson: true };
		}
		return { rawBody: text, fields: isRecord(parsed) ? parsed : undefined, invalidJson: false };
	}
	if (contentType === '' || contentType.includes('x-www-form-urlencoded')) {
		return {
			rawBody: text,
			fields: Object.fromEntries(new URLSearchParams(text)),
			invalidJson: false,
		};
	}
	return { rawBody: text, fields: undefined, invalidJson: false };
}

function stringFields(record: Record<string, unknown>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(record)) {
		out[key] = typeof value === 'string' ? value : JSON.stringify(value);
	}
	return out;
}

/**
 * `true` when objects and arrays nest deeper than `maxDepth`. The outer object is at depth 1.
 * The walk does not recurse, so a value of any depth cannot overflow the stack.
 */
export function isDeeperThan(value: unknown, maxDepth: number): boolean {
	if (typeof value !== 'object' || value === null) return false;
	const stack: Array<[object, number]> = [[value, 1]];
	while (stack.length > 0) {
		const entry = stack.pop();
		if (!entry) break;
		const [node, depth] = entry;
		if (depth > maxDepth) return true;
		for (const child of Array.isArray(node) ? node : Object.values(node)) {
			if (typeof child === 'object' && child !== null) stack.push([child, depth + 1]);
		}
	}
	return false;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A string parameter from the query, then from the body, as the reference Gym reads it. */
export function stringParam(request: ParsedRequest, name: string): string | undefined {
	const fromQuery = request.query.get(name);
	if (fromQuery !== null) return fromQuery;
	const value = request.fields?.[name];
	if (value === undefined || value === null) return undefined;
	return typeof value === 'string' ? value : JSON.stringify(value);
}

export function intParam(request: ParsedRequest, name: string, fallback: number): number {
	const value = stringParam(request, name);
	if (value === undefined || value === '') return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) ? parsed : fallback;
}

export function boolParam(request: ParsedRequest, name: string): boolean {
	const value = stringParam(request, name);
	return value === 'true' || value === '1';
}

export function json(
	statusCode: number,
	body: unknown,
	contentType: string = JSON_CONTENT_TYPE,
): GymResponse {
	return { statusCode, headers: { 'content-type': contentType }, body };
}

export function empty(statusCode: number): GymResponse {
	return { statusCode, headers: { 'content-type': JSON_CONTENT_TYPE }, body: '' };
}

/**
 * The token of the request, from the header that the service declares (`Authorization` when it
 * declares none), without its prefix.
 */
export function bearerToken(
	request: RequestTarget,
	auth: { header: string; prefix: string } = { header: 'authorization', prefix: 'Bearer ' },
): string {
	const header = (request.headers[auth.header.toLowerCase()] ?? '').trim();
	const prefix = auth.prefix.trim();
	if (prefix && header.toLowerCase().startsWith(prefix.toLowerCase())) {
		return header.slice(prefix.length).trim();
	}
	return header.replace(/^Bearer\s+/i, '').trim();
}

/**
 * The token of the request, read from the place that the sign-in type of the service names.
 * Empty when the request does not carry it there, or when the basic user name is not the one
 * that the service declares.
 */
export function authToken(request: RequestTarget, auth: ProviderAuth): string {
	if (auth.type === 'query') return request.query.get(auth.param) ?? '';
	if (auth.type === 'basic') {
		const basic = basicCredentials(request);
		return basic?.username === auth.username ? basic.token : '';
	}
	const value = request.headers[auth.header.toLowerCase()] ?? '';
	const prefix = auth.prefix.toLowerCase();
	if (!value.toLowerCase().startsWith(prefix)) return '';
	return value.slice(prefix.length).trim();
}

/**
 * The user name and the token of a basic `Authorization` header. `undefined` when the request
 * has no such header, or when its value has no colon.
 */
export function basicCredentials(
	request: RequestTarget,
): { username: string; token: string } | undefined {
	const match = /^Basic\s+(\S+)$/i.exec(request.headers.authorization ?? '');
	if (!match) return undefined;
	const decoded = Buffer.from(match[1], 'base64').toString('utf8');
	const colon = decoded.indexOf(':');
	if (colon < 0) return undefined;
	return { username: decoded.slice(0, colon), token: decoded.slice(colon + 1) };
}
