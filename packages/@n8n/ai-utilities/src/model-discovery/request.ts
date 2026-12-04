import { UserError } from '@n8n/errors';

import type { ListModelsFn, ListModelsOptions, ProviderModel } from './types';

/**
 * Undici accepts only ByteString header names and values.
 * A credential can contain a character above Latin-1.
 * Reject it before fetch so the failure is a user error and is not reported.
 */
export const CREDENTIAL_HEADER_CHARACTER_MESSAGE =
	'The credential contains a character that cannot be sent in an HTTP header. Check the API key and custom headers for extra spaces or non-ASCII characters, then try again.';

function invalidCredentialHeaderError(): UserError {
	return new UserError(CREDENTIAL_HEADER_CHARACTER_MESSAGE, { shouldReport: false });
}

function exceedsByteString(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		if (value.charCodeAt(index) > 255) return true;
	}
	return false;
}

type HeaderFields = HeadersInit | Record<string, string | undefined>;

function headerPairs(headers: HeaderFields): Array<[string, string | undefined]> {
	if (Array.isArray(headers)) {
		const pairs: Array<[string, string | undefined]> = [];
		for (const [name, value] of headers) {
			pairs.push([name, value]);
		}
		return pairs;
	}
	// A Headers object stores its fields off the object, so Object.entries misses them.
	if (typeof (headers as Headers).forEach === 'function') {
		const pairs: Array<[string, string]> = [];
		(headers as Headers).forEach((value, name) => {
			pairs.push([name, value]);
		});
		return pairs;
	}
	return Object.entries(headers);
}

export function assertHeaderByteStrings(headers: HeaderFields | undefined): void {
	if (!headers) return;
	for (const [name, value] of headerPairs(headers)) {
		if (exceedsByteString(name) || (value !== undefined && exceedsByteString(value))) {
			throw invalidCredentialHeaderError();
		}
	}
}

export function rethrowCredentialHeaderTypeError(error: unknown): void {
	if (
		error instanceof TypeError &&
		error.message.includes('Cannot convert argument to a ByteString')
	) {
		throw invalidCredentialHeaderError();
	}
}

/** Request provider JSON. Treat rejected credentials as user errors. */
export async function getJson(
	url: string,
	headers: Record<string, string>,
	options: ListModelsOptions,
	provider: string,
	request: Pick<RequestInit, 'method' | 'body' | 'signal'> = {},
): Promise<unknown> {
	const fetchFn = options.fetch ?? globalThis.fetch;
	const requestHeaders = { ...headers, ...options.headers };
	assertHeaderByteStrings(requestHeaders);
	const response = await fetchFn(url, {
		method: 'GET',
		...request,
		headers: requestHeaders,
	});
	if (!response.ok) {
		if (response.status === 401 || response.status === 403) {
			throw new UserError(
				"Models couldn't be loaded. Check that the selected credential is valid and has the required permissions, then try again.",
				{ shouldReport: false },
			);
		}

		const body = await response.text().catch(() => '');
		throw new Error(
			`Failed to list ${provider} models (status ${response.status})${body ? `: ${body.slice(0, 500)}` : ''}`,
		);
	}
	return await response.json();
}

/** Resolve the API base: caller override or the provider default, without a trailing slash. */
export function baseUrl(options: ListModelsOptions, fallback: string): string {
	return (options.baseURL ?? fallback).replace(/\/+$/, '');
}

/**
 * Ensure a base URL's path ends with `suffix`, appending it if missing.
 *
 * `stripSuffix`, when given and present at the end of the path, is removed
 * before `suffix` is appended (e.g. a path ending in `/v1` becomes one
 * ending in `/anthropic/v1`, not `/v1/anthropic/v1`).
 */
export function ensureUrlPathSuffix(
	baseURL: string,
	suffix: string,
	options?: { stripSuffix?: string },
): string {
	const url = new URL(baseURL);

	const path = url.pathname.replace(/\/$/, '');
	if (path.endsWith(suffix)) return baseURL;

	const trimmedPath =
		options?.stripSuffix && path.endsWith(options.stripSuffix)
			? path.slice(0, -options.stripSuffix.length)
			: path;
	url.pathname = `${trimmedPath}${suffix}`;

	return url.toString();
}

export function bearerHeaders(options: ListModelsOptions): Record<string, string> {
	return { Authorization: `Bearer ${options.apiKey}` };
}

export function byName(a: ProviderModel, b: ProviderModel): number {
	return a.name.localeCompare(b.name);
}

export interface IdItem {
	id?: unknown;
}

/** Map `{ id }` response items to models (name = id), dropping malformed entries. */
export function idsToModels(items: IdItem[]): ProviderModel[] {
	return items
		.filter((item): item is { id: string } => typeof item.id === 'string' && item.id !== '')
		.map((item) => ({ id: item.id, name: item.id }));
}

/**
 * The most common provider shape: `GET <base>/models` with bearer auth
 * returning `{ data: [{ id }] }`, listed by id ascending.
 */
export function makeBearerDataListing(provider: string, defaultBaseUrl: string): ListModelsFn {
	return async (options) => {
		const data = (await getJson(
			`${baseUrl(options, defaultBaseUrl)}/models`,
			bearerHeaders(options),
			options,
			provider,
		)) as { data?: IdItem[] };
		return idsToModels(data.data ?? []).sort(byName);
	};
}
