import { isAbortError } from '@n8n/agents';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { Logger } from '../../logger';
import { sanitizeWebContent, wrapUntrustedData } from '../web-research/sanitize-web-content';

const N8N_DOCS_ORIGIN = 'https://docs.n8n.io';
export const N8N_DOCS_REGISTRY_URL = `${N8N_DOCS_ORIGIN}/llms.txt`;

const REGISTRY_CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const REGISTRY_MAX_BYTES = 2_000_000;
const MAX_CHILD_REGISTRIES = 16;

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

export interface N8nDocsRegistryContext {
	logger?: Pick<Logger, 'warn' | 'debug'>;
}

interface FetchedRegistry {
	registry: ParsedN8nDocsRegistry;
	hint?: string;
}

interface ChildRegistryLink {
	url: string;
	section: string;
}

let registryCache: ParsedN8nDocsRegistry | undefined;
let registryHintCache: string | undefined;
let registryFetchedAtMs = 0;
let registryFetchPromise: Promise<FetchedRegistry> | undefined;

function isDocsIndexPath(pathname: string): boolean {
	const lower = pathname.toLowerCase();
	return (
		lower === '/llms.txt' ||
		lower.endsWith('/llms.txt') ||
		lower === '/llms-full.txt' ||
		lower.endsWith('/llms-full.txt')
	);
}

function isChildRegistryPath(pathname: string): boolean {
	const lower = pathname.toLowerCase();
	return lower !== '/llms.txt' && lower.endsWith('/llms.txt');
}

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

	if (parsed.pathname === '/' || isDocsIndexPath(parsed.pathname)) return undefined;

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
	if (pathname === '/' || isDocsIndexPath(pathname)) {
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
	defaultSection = '',
): ParsedN8nDocsRegistry {
	const entries: N8nDocsRegistryEntry[] = [];
	const byUrl = new Map<string, N8nDocsRegistryEntry>();
	let section = defaultSection;

	for (const line of registryText.split(/\r?\n/)) {
		const heading = /^##+\s+(.+?)\s*$/.exec(line);
		if (heading?.[1]) {
			section = heading[1];
			continue;
		}

		const match = /^\s*[-*]\s+\[([^\]]+)]\((https:\/\/docs\.n8n\.io\/[^)\s]+)\)/.exec(line);
		if (!match?.[1] || !match[2]) continue;
		const normalizedUrl = normalizeDocsUrl(match[2]);
		if (!normalizedUrl || byUrl.has(normalizedUrl)) continue;
		const url = new URL(normalizedUrl);
		const entry: N8nDocsRegistryEntry = {
			title: match[1],
			url: normalizedUrl,
			path: url.pathname,
			section,
		};
		entries.push(entry);
		byUrl.set(entry.url, entry);
	}

	return {
		entries,
		byUrl,
		fetchedAt,
	};
}

function extractChildRegistryLinks(registryText: string): ChildRegistryLink[] {
	const links: ChildRegistryLink[] = [];
	const seen = new Set<string>();
	let section = '';

	for (const line of registryText.split(/\r?\n/)) {
		const heading = /^##+\s+(.+?)\s*$/.exec(line);
		if (heading?.[1]) {
			section = heading[1];
			continue;
		}

		for (const match of line.matchAll(/\[([^\]]+)]\((https:\/\/docs\.n8n\.io\/[^)\s]+)\)/g)) {
			const rawUrl = match[2];
			if (!rawUrl) continue;
			const parsed = parseDocsUrl(rawUrl);
			if (!parsed || !isChildRegistryPath(parsed.pathname)) continue;
			const normalized = parsed.toString();
			if (seen.has(normalized)) continue;
			seen.add(normalized);
			links.push({ url: normalized, section: match[1] || section });
			if (links.length >= MAX_CHILD_REGISTRIES) return links;
		}
	}

	return links;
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

async function fetchRegistry(
	context: N8nDocsRegistryContext,
	abortSignal?: AbortSignal,
): Promise<FetchedRegistry> {
	const fetchedAt = new Date().toISOString();
	const response = await fetchText(N8N_DOCS_REGISTRY_URL, {
		maxLength: REGISTRY_MAX_BYTES,
		maxBytes: REGISTRY_MAX_BYTES,
		abortSignal,
	});
	const rootRegistry = parseN8nDocsRegistry(response.text, fetchedAt);
	const entries = [...rootRegistry.entries];
	const byUrl = new Map(rootRegistry.byUrl);
	const childLinks = extractChildRegistryLinks(response.text);
	const failedChildUrls: string[] = [];

	if (childLinks.length > 0) {
		const childResults = await Promise.allSettled(
			childLinks.map(async (child) => {
				const childResponse = await fetchText(child.url, {
					maxLength: REGISTRY_MAX_BYTES,
					maxBytes: REGISTRY_MAX_BYTES,
					abortSignal,
				});
				return parseN8nDocsRegistry(childResponse.text, fetchedAt, child.section);
			}),
		);

		for (const [index, result] of childResults.entries()) {
			const child = childLinks[index];
			if (!child) continue;
			if (result.status === 'fulfilled') {
				for (const entry of result.value.entries) {
					if (byUrl.has(entry.url)) continue;
					entries.push(entry);
					byUrl.set(entry.url, entry);
				}
			} else if (isAbortError(result.reason) || abortSignal?.aborted) {
				throw result.reason instanceof Error
					? result.reason
					: new Error('This operation was aborted');
			} else {
				const error = getErrorMessage(result.reason);
				context.logger?.warn('Failed to fetch n8n docs section registry', {
					url: child.url,
					error,
				});
				failedChildUrls.push(child.url);
			}
		}
	}

	if (entries.length === 0) {
		throw new Error('n8n docs registry was empty');
	}

	const registry: ParsedN8nDocsRegistry = {
		entries,
		byUrl,
		fetchedAt,
	};
	const hint =
		failedChildUrls.length > 0
			? `Some n8n docs section indexes could not be loaded: ${failedChildUrls.join(', ')}`
			: undefined;

	registryCache = registry;
	registryHintCache = hint;
	registryFetchedAtMs = Date.now();
	return { registry, hint };
}

export async function getN8nDocsRegistry(
	context: N8nDocsRegistryContext,
	abortSignal?: AbortSignal,
): Promise<N8nDocsRegistryResult> {
	const now = Date.now();
	if (registryCache && now - registryFetchedAtMs < REGISTRY_CACHE_TTL_MS) {
		return {
			registry: registryCache,
			...(registryHintCache ? { hint: registryHintCache } : {}),
		};
	}

	try {
		// Don't share an in-flight registry fetch across abortable callers — a
		// cancelled run would abort a shared promise used by other runs.
		const fetched = abortSignal
			? await fetchRegistry(context, abortSignal)
			: await (registryFetchPromise ??= fetchRegistry(context));
		return {
			registry: fetched.registry,
			...(fetched.hint ? { hint: fetched.hint } : {}),
		};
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
	registryHintCache = undefined;
	registryFetchedAtMs = 0;
	registryFetchPromise = undefined;
}
