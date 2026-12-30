import { isAbortError } from '@n8n/agents';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { Logger } from '../../logger';
import { sanitizeWebContent, wrapUntrustedData } from '../web-research/sanitize-web-content';

const N8N_DOCS_ORIGIN = 'https://docs.n8n.io';
export const N8N_DOCS_REGISTRY_URL = `${N8N_DOCS_ORIGIN}/llms.txt`;

const REGISTRY_CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const REGISTRY_MAX_BYTES = 1_000_000;
/** The site's index links to sub-indexes (`…/llms.txt`), for example the node and credential pages. */
const MAX_INDEX_FILES = 20;
/** One deadline for all sub-indexes, so a chain of slow levels cannot add up. */
const SUB_INDEXES_TIMEOUT_MS = 30_000;
/** A load that missed a sub-index is tried again after this long, not after the full cache time. */
const INCOMPLETE_REGISTRY_RETRY_MS = 30_000;

export interface N8nDocsRegistryEntry {
	title: string;
	url: string;
	path: string;
	section: string;
}

export interface N8nDocsDocument extends N8nDocsRegistryEntry {
	content: string;
	contentLength: number;
	truncated: boolean;
}

export interface ParsedN8nDocsRegistry {
	entries: N8nDocsRegistryEntry[];
	byUrl: Map<string, N8nDocsRegistryEntry>;
	/** Sub-indexes on docs.n8n.io that this index links to. */
	indexUrls: string[];
	fetchedAt: string;
}

export interface N8nDocsRegistryResult {
	registry?: ParsedN8nDocsRegistry;
	hint?: string;
	error?: string;
}

interface FetchTextResult {
	url: string;
	text: string;
	truncated: boolean;
}

interface LoadedN8nDocsRegistry {
	registry: ParsedN8nDocsRegistry;
	/** False when a sub-index failed to load or was left out by the file limit. */
	complete: boolean;
}

export interface N8nDocsRegistryContext {
	logger?: Pick<Logger, 'warn' | 'debug'>;
}

let registryCache: ParsedN8nDocsRegistry | undefined;
let registryFetchedAtMs = 0;
let registryFetchPromise: Promise<LoadedN8nDocsRegistry> | undefined;
/** The last load missed a sub-index, so the cached registry can lack pages or be out of date. */
let registryIncomplete = false;
const INCOMPLETE_REGISTRY_HINT =
	'Some n8n docs indexes failed to load, so pages can be missing or out of date.';

function parseDocsUrl(rawUrl: string): URL | undefined {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return undefined;
	}

	if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.n8n.io') return undefined;

	parsed.hash = '';
	parsed.search = '';
	return parsed;
}

export function normalizeDocsUrl(rawUrl: string): string | undefined {
	const parsed = parseDocsUrl(rawUrl);
	if (!parsed) return undefined;

	if (parsed.pathname === '/') return undefined;

	if (parsed.pathname.endsWith('/')) {
		parsed.pathname = `${parsed.pathname.slice(0, -1)}.md`;
	} else if (!parsed.pathname.endsWith('.md')) {
		parsed.pathname = `${parsed.pathname}.md`;
	}

	return parsed.toString();
}

export function getDocsUrlCandidates(rawUrl: string): string[] {
	const parsed = parseDocsUrl(rawUrl);
	if (!parsed) return [];

	const candidates = new Set<string>();
	const addCandidate = (pathname: string) => {
		const candidate = new URL(parsed.toString());
		candidate.pathname = pathname;
		candidates.add(candidate.toString());
	};

	const { pathname } = parsed;
	if (pathname === '/') {
		return [];
	}

	if (pathname.endsWith('.md')) {
		addCandidate(pathname);
	} else if (pathname.endsWith('/')) {
		const pathWithoutTrailingSlash = pathname.slice(0, -1);
		if (pathWithoutTrailingSlash.length > 0) {
			addCandidate(`${pathWithoutTrailingSlash}.md`);
		}
	} else {
		addCandidate(`${pathname}.md`);
	}

	return [...candidates];
}

export function toPublicDocsUrl(rawUrl: string): string {
	const normalizedUrl = normalizeDocsUrl(rawUrl) ?? rawUrl;
	let parsed: URL;
	try {
		parsed = new URL(normalizedUrl);
	} catch {
		return rawUrl;
	}

	if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.n8n.io') return rawUrl;

	parsed.hash = '';
	parsed.search = '';
	if (parsed.pathname.endsWith('.md')) {
		parsed.pathname = `${parsed.pathname.slice(0, -'.md'.length)}/`;
	}

	return parsed.toString();
}

function normalizeAllowedDocsFetchUrl(rawUrl: string): string | undefined {
	return parseDocsUrl(rawUrl)?.toString();
}

export function parseN8nDocsRegistry(
	registryText: string,
	fetchedAt: string,
): ParsedN8nDocsRegistry {
	const entries: N8nDocsRegistryEntry[] = [];
	const indexUrls: string[] = [];
	let section = '';

	for (const line of registryText.split(/\r?\n/)) {
		const heading = /^##+\s+(.+?)\s*$/.exec(line);
		if (heading?.[1]) {
			section = heading[1];
			continue;
		}

		// Pages nest under their parent page as indented list items.
		const match = /^\s*-\s+\[([^\]]+)]\((https:\/\/docs\.n8n\.io\/[^)]+)\)/.exec(line);
		if (!match?.[1] || !match[2]) continue;
		const indexUrl = parseDocsUrl(match[2]);
		if (indexUrl?.pathname.endsWith('/llms.txt')) {
			indexUrls.push(indexUrl.toString());
			continue;
		}
		const normalizedUrl = normalizeDocsUrl(match[2]);
		if (!normalizedUrl) continue;
		const url = new URL(normalizedUrl);
		entries.push({
			title: match[1],
			url: normalizedUrl,
			path: url.pathname,
			section,
		});
	}

	return {
		entries,
		byUrl: new Map(entries.map((entry) => [entry.url, entry])),
		indexUrls,
		fetchedAt,
	};
}

async function fetchText(
	url: string,
	options: { maxLength: number; maxBytes?: number; abortSignal?: AbortSignal },
): Promise<FetchTextResult> {
	const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
	const signal = options.abortSignal
		? AbortSignal.any([timeoutSignal, options.abortSignal])
		: timeoutSignal;

	const response = await globalThis.fetch(url, {
		headers: { accept: 'text/markdown,text/plain,*/*' },
		redirect: 'follow',
		signal,
	});

	const finalUrl = normalizeAllowedDocsFetchUrl(response.url || url);
	if (!finalUrl) {
		throw new Error('Docs request redirected outside docs.n8n.io');
	}

	if (!response.ok) {
		throw new Error(`Docs request failed with HTTP ${response.status}`);
	}

	const contentLength = response.headers.get('content-length');
	const maxBytes = options.maxBytes ?? Buffer.byteLength('x'.repeat(options.maxLength));
	if (contentLength && Number(contentLength) > maxBytes) {
		throw new Error(`Docs response exceeds ${maxBytes} bytes`);
	}

	const text = await response.text();
	if (/^\s*<!doctype html/i.test(text) || /^\s*<html[\s>]/i.test(text)) {
		throw new Error('Docs page returned HTML instead of markdown');
	}

	const truncated = text.length > options.maxLength;
	return {
		url: finalUrl,
		text: truncated ? text.slice(0, options.maxLength) : text,
		truncated,
	};
}

async function fetchIndex(url: string, fetchedAt: string, abortSignal?: AbortSignal) {
	const response = await fetchText(url, {
		maxLength: REGISTRY_MAX_BYTES,
		maxBytes: REGISTRY_MAX_BYTES,
		abortSignal,
	});
	return { ...parseN8nDocsRegistry(response.text, fetchedAt), truncated: response.truncated };
}

async function fetchRegistry(abortSignal?: AbortSignal): Promise<LoadedN8nDocsRegistry> {
	const fetchedAt = new Date().toISOString();
	const root = await fetchIndex(N8N_DOCS_REGISTRY_URL, fetchedAt, abortSignal);
	const byUrl = new Map(root.byUrl);
	const seen = new Set([N8N_DOCS_REGISTRY_URL]);
	let pending = root.indexUrls;
	// An index cut off at the size limit is missing the pages past the cut.
	let complete = !root.truncated;
	const deadline = AbortSignal.timeout(SUB_INDEXES_TIMEOUT_MS);
	const subIndexSignal = abortSignal ? AbortSignal.any([deadline, abortSignal]) : deadline;
	// Load the sub-indexes one level at a time. A sub-index that fails leaves out its pages and the indexes under it.
	while (pending.length > 0 && seen.size < MAX_INDEX_FILES) {
		const unseen = [...new Set(pending)].filter((url) => !seen.has(url));
		const level = unseen.slice(0, MAX_INDEX_FILES - seen.size);
		if (level.length < unseen.length) complete = false;
		for (const url of level) seen.add(url);
		const results = await Promise.allSettled(
			level.map(async (url) => await fetchIndex(url, fetchedAt, subIndexSignal)),
		);
		if (abortSignal?.aborted) throw abortSignal.reason;
		pending = [];
		for (const result of results) {
			if (result.status !== 'fulfilled') {
				complete = false;
				continue;
			}
			if (result.value.truncated) complete = false;
			for (const entry of result.value.entries) {
				if (!byUrl.has(entry.url)) byUrl.set(entry.url, entry);
			}
			pending.push(...result.value.indexUrls);
		}
	}
	// The file limit ended the loop with sub-indexes still to read.
	if (pending.some((url) => !seen.has(url))) complete = false;
	// An incomplete load keeps the pages that an earlier load found and this one did not.
	if (!complete && registryCache) {
		for (const [url, entry] of registryCache.byUrl) {
			if (!byUrl.has(url)) byUrl.set(url, entry);
		}
	}
	const registry: ParsedN8nDocsRegistry = {
		entries: [...byUrl.values()],
		byUrl,
		indexUrls: [],
		fetchedAt,
	};
	if (registry.entries.length === 0) {
		throw new Error('n8n docs registry was empty');
	}
	registryIncomplete = !complete;
	// An incomplete load is tried again sooner, but not on every call while a sub-index stays down.
	registryFetchedAtMs =
		Date.now() - (complete ? 0 : REGISTRY_CACHE_TTL_MS - INCOMPLETE_REGISTRY_RETRY_MS);
	registryCache = registry;
	return { registry, complete };
}

export async function getN8nDocsRegistry(
	context: N8nDocsRegistryContext,
	abortSignal?: AbortSignal,
): Promise<N8nDocsRegistryResult> {
	const now = Date.now();
	if (registryCache && now - registryFetchedAtMs < REGISTRY_CACHE_TTL_MS) {
		return {
			registry: registryCache,
			hint: registryIncomplete ? INCOMPLETE_REGISTRY_HINT : undefined,
		};
	}

	try {
		// Don't share an in-flight registry fetch across abortable callers — a
		// cancelled run would abort a shared promise used by other runs.
		const { registry, complete } = abortSignal
			? await fetchRegistry(abortSignal)
			: await (registryFetchPromise ??= fetchRegistry());
		if (complete) return { registry };
		context.logger?.warn('Failed to fetch some n8n docs indexes');
		return { registry, hint: INCOMPLETE_REGISTRY_HINT };
	} catch (error) {
		if (isAbortError(error) || abortSignal?.aborted) {
			throw error;
		}
		const message = getErrorMessage(error);
		context.logger?.warn('Failed to fetch n8n docs registry', { error: message });
		if (registryCache) {
			return {
				registry: registryCache,
				hint: `Using cached n8n docs registry because refresh failed: ${message}`,
			};
		}
		return { error: message, hint: `Could not load n8n docs registry: ${message}` };
	} finally {
		if (!abortSignal) {
			registryFetchPromise = undefined;
		}
	}
}

export async function readN8nDocsEntry(
	entry: N8nDocsRegistryEntry,
	maxContentLength: number,
	abortSignal?: AbortSignal,
): Promise<N8nDocsDocument> {
	const fetched = await fetchText(entry.url, { maxLength: maxContentLength, abortSignal });
	const sanitized = sanitizeWebContent(fetched.text);
	const publicUrl = toPublicDocsUrl(fetched.url);
	return {
		...entry,
		url: publicUrl,
		path: new URL(publicUrl).pathname,
		content: wrapUntrustedData(sanitized, publicUrl, entry.title),
		contentLength: sanitized.length,
		truncated: fetched.truncated,
	};
}

export function resetN8nDocsRegistryCacheForTests(): void {
	registryCache = undefined;
	registryFetchedAtMs = 0;
	registryFetchPromise = undefined;
	registryIncomplete = false;
}
