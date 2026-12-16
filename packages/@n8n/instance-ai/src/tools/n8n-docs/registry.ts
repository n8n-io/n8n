import { isAbortError } from '@n8n/agents';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { Logger } from '../../logger';
import { sanitizeWebContent, wrapUntrustedData } from '../web-research/sanitize-web-content';

const N8N_DOCS_ORIGIN = 'https://docs.n8n.io';
export const N8N_DOCS_REGISTRY_URL = `${N8N_DOCS_ORIGIN}/llms.txt`;

const REGISTRY_CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const REGISTRY_MAX_BYTES = 1_000_000;
const MAX_CHILD_REGISTRIES = 20;
const MAX_REGISTRY_DEPTH = 2;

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

interface FetchedRegistryResult {
	registry: ParsedN8nDocsRegistry;
	hint?: string;
}

let registryCache: ParsedN8nDocsRegistry | undefined;
let registryCacheHint: string | undefined;
let registryFetchedAtMs = 0;
let registryFetchPromise: Promise<FetchedRegistryResult> | undefined;

function isRegistryIndexPath(pathname: string): boolean {
	return pathname.endsWith('/llms.txt');
}

function isNonPageDocsPath(pathname: string): boolean {
	return pathname === '/' || isRegistryIndexPath(pathname) || pathname.endsWith('/llms-full.txt');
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

	if (isNonPageDocsPath(parsed.pathname)) return undefined;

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
	if (isNonPageDocsPath(pathname)) {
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

export function createFallbackDocsEntry(rawUrl: string): N8nDocsRegistryEntry | undefined {
	const candidateUrl = getDocsUrlCandidates(rawUrl)[0];
	if (!candidateUrl) return undefined;
	const parsed = new URL(candidateUrl);
	return {
		title: '',
		url: candidateUrl,
		path: parsed.pathname,
		section: '',
	};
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

interface ParsedRegistryContent {
	entries: N8nDocsRegistryEntry[];
	childIndexUrls: string[];
}

function parseRegistryContent(registryText: string): ParsedRegistryContent {
	const entries: N8nDocsRegistryEntry[] = [];
	const childIndexUrls: string[] = [];
	const seenChildIndexUrls = new Set<string>();
	let section = '';

	for (const line of registryText.split(/\r?\n/)) {
		const heading = /^##+\s+(.+?)\s*$/.exec(line);
		if (heading?.[1]) {
			section = heading[1];
			continue;
		}

		const match = /^\s*-\s+\[([^\]]+)]\((https:\/\/docs\.n8n\.io\/[^)]+)\)/.exec(line);
		if (!match?.[1] || !match[2]) continue;

		const parsed = parseDocsUrl(match[2].trim());
		if (!parsed) continue;

		// Sectioned GitBook registries link child llms.txt indexes instead of
		// listing all pages at the root. Collect them to fetch rather than
		// turning llms.txt into a bogus llms.txt.md page entry.
		if (isRegistryIndexPath(parsed.pathname)) {
			const childUrl = parsed.toString();
			if (childUrl !== N8N_DOCS_REGISTRY_URL && !seenChildIndexUrls.has(childUrl)) {
				seenChildIndexUrls.add(childUrl);
				childIndexUrls.push(childUrl);
			}
			continue;
		}

		const normalizedUrl = normalizeDocsUrl(parsed.toString());
		if (!normalizedUrl) continue;
		const url = new URL(normalizedUrl);
		entries.push({
			title: match[1],
			url: normalizedUrl,
			path: url.pathname,
			section,
		});
	}

	return { entries, childIndexUrls };
}

export function parseN8nDocsRegistry(
	registryText: string,
	fetchedAt: string,
): ParsedN8nDocsRegistry {
	const { entries } = parseRegistryContent(registryText);
	const byUrl = new Map<string, N8nDocsRegistryEntry>();
	for (const entry of entries) {
		if (!byUrl.has(entry.url)) {
			byUrl.set(entry.url, entry);
		}
	}

	return {
		entries: [...byUrl.values()],
		byUrl,
		fetchedAt,
	};
}

async function fetchText(
	url: string,
	options: {
		maxLength: number;
		maxBytes?: number;
		abortSignal?: AbortSignal;
		allowMarkdownRedirectRetry?: boolean;
	},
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
		// Moved GitBook pages (for example sendemail -> send-email) can redirect
		// to the canonical HTML path without .md; retry once at its .md URL.
		const redirectedMarkdownUrl = options.allowMarkdownRedirectRetry
			? normalizeDocsUrl(finalUrl)
			: undefined;
		if (redirectedMarkdownUrl && redirectedMarkdownUrl !== url) {
			return await fetchText(redirectedMarkdownUrl, {
				...options,
				allowMarkdownRedirectRetry: false,
			});
		}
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
): Promise<FetchedRegistryResult> {
	const fetchedAt = new Date().toISOString();
	const response = await fetchText(N8N_DOCS_REGISTRY_URL, {
		maxLength: REGISTRY_MAX_BYTES,
		maxBytes: REGISTRY_MAX_BYTES,
		abortSignal,
	});
	const rootParsed = parseRegistryContent(response.text);
	const byUrl = new Map<string, N8nDocsRegistryEntry>();
	for (const entry of rootParsed.entries) {
		if (!byUrl.has(entry.url)) {
			byUrl.set(entry.url, entry);
		}
	}

	const visited = new Set<string>([N8N_DOCS_REGISTRY_URL]);
	let pendingChildUrls = rootParsed.childIndexUrls;
	let fetchedChildCount = 0;
	const failedChildIndexes: string[] = [];

	for (
		let depth = 0;
		depth < MAX_REGISTRY_DEPTH &&
		pendingChildUrls.length > 0 &&
		fetchedChildCount < MAX_CHILD_REGISTRIES;
		depth++
	) {
		const batch: string[] = [];
		for (const childUrl of pendingChildUrls) {
			if (visited.has(childUrl)) continue;
			if (fetchedChildCount + batch.length >= MAX_CHILD_REGISTRIES) break;
			visited.add(childUrl);
			batch.push(childUrl);
		}
		if (batch.length === 0) break;
		fetchedChildCount += batch.length;

		const childResults = await Promise.allSettled(
			batch.map(
				async (childUrl) =>
					await fetchText(childUrl, {
						maxLength: REGISTRY_MAX_BYTES,
						maxBytes: REGISTRY_MAX_BYTES,
						abortSignal,
					}),
			),
		);

		const nextPendingChildUrls: string[] = [];
		for (const [index, result] of childResults.entries()) {
			const childUrl = batch[index];
			if (!childUrl) continue;
			if (result.status === 'fulfilled') {
				const parsedChild = parseRegistryContent(result.value.text);
				for (const entry of parsedChild.entries) {
					if (!byUrl.has(entry.url)) {
						byUrl.set(entry.url, entry);
					}
				}
				for (const nestedUrl of parsedChild.childIndexUrls) {
					if (!visited.has(nestedUrl)) {
						nextPendingChildUrls.push(nestedUrl);
					}
				}
			} else if (isAbortError(result.reason) || abortSignal?.aborted) {
				throw result.reason instanceof Error
					? result.reason
					: new Error('This operation was aborted');
			} else {
				const message = getErrorMessage(result.reason);
				context.logger?.warn('Failed to fetch n8n docs section registry', {
					url: childUrl,
					error: message,
				});
				failedChildIndexes.push(`${childUrl}: ${message}`);
			}
		}

		pendingChildUrls = nextPendingChildUrls;
	}

	const entries = [...byUrl.values()];
	if (entries.length === 0) {
		throw new Error('n8n docs registry was empty');
	}

	const registry: ParsedN8nDocsRegistry = {
		entries,
		byUrl,
		fetchedAt,
	};
	const hint = failedChildIndexes.length
		? `Some n8n docs section indexes could not be loaded: ${failedChildIndexes.join('; ')}`
		: undefined;

	registryCache = registry;
	registryCacheHint = hint;
	registryFetchedAtMs = Date.now();
	return { registry, ...(hint ? { hint } : {}) };
}

export async function getN8nDocsRegistry(
	context: N8nDocsRegistryContext,
	abortSignal?: AbortSignal,
): Promise<N8nDocsRegistryResult> {
	const now = Date.now();
	if (registryCache && now - registryFetchedAtMs < REGISTRY_CACHE_TTL_MS) {
		return {
			registry: registryCache,
			...(registryCacheHint ? { hint: registryCacheHint } : {}),
		};
	}

	try {
		// Don't share an in-flight registry fetch across abortable callers — a
		// cancelled run would abort a shared promise used by other runs.
		const result = abortSignal
			? await fetchRegistry(context, abortSignal)
			: await (registryFetchPromise ??= fetchRegistry(context));
		return result;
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

function extractMarkdownTitle(markdown: string): string | undefined {
	const match = /^#\s+(.+?)\s*$/m.exec(markdown);
	return match?.[1]?.trim() || undefined;
}

function deriveTitleFromPath(pathname: string): string {
	const slug = pathname.replace(/\.md$/, '').split('/').filter(Boolean).at(-1);
	if (!slug) return 'n8n documentation';
	return slug.replace(/[-_]+/g, ' ');
}

export async function readN8nDocsEntry(
	entry: N8nDocsRegistryEntry,
	maxContentLength: number,
	abortSignal?: AbortSignal,
): Promise<N8nDocsDocument> {
	const fetched = await fetchText(entry.url, {
		maxLength: maxContentLength,
		abortSignal,
		allowMarkdownRedirectRetry: true,
	});
	const sanitized = sanitizeWebContent(fetched.text);
	const publicUrl = toPublicDocsUrl(fetched.url);
	const publicPath = new URL(publicUrl).pathname;
	const title = entry.title || extractMarkdownTitle(sanitized) || deriveTitleFromPath(publicPath);
	return {
		...entry,
		title,
		url: publicUrl,
		path: publicPath,
		content: wrapUntrustedData(sanitized, publicUrl, title),
		contentLength: sanitized.length,
		truncated: fetched.truncated,
	};
}

export function resetN8nDocsRegistryCacheForTests(): void {
	registryCache = undefined;
	registryCacheHint = undefined;
	registryFetchedAtMs = 0;
	registryFetchPromise = undefined;
}
