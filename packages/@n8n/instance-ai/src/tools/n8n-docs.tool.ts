import { isAbortError, Tool } from '@n8n/agents';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { InstanceAiContext } from '../types';
import {
	getLookupQuery,
	pickLookupMatches,
	rankN8nDocsEntries,
	type N8nDocsMatch,
} from './n8n-docs/ranking';
import {
	createFallbackDocsEntry,
	getDocsUrlCandidates,
	getN8nDocsRegistry,
	normalizeDocsUrl,
	N8N_DOCS_REGISTRY_URL,
	readN8nDocsEntry,
	resetN8nDocsRegistryCacheForTests,
	toPublicDocsUrl,
	type N8nDocsDocument,
	parseN8nDocsRegistry,
} from './n8n-docs/registry';
import {
	DEFAULT_MAX_CONTENT_LENGTH,
	DEFAULT_MAX_PAGES,
	DEFAULT_MAX_RESULTS,
	MAX_CONTENT_LENGTH,
	MAX_PAGES,
	MAX_RESULTS,
	n8nDocsRuntimeInputSchema,
	n8nDocsToolInputSchema,
	type N8nDocsLookupInput,
	type N8nDocsReadInput,
	type N8nDocsSearchInput,
} from './n8n-docs/schemas';
import { N8N_DOCS_TOOL_ID } from './tool-ids';

export { N8N_DOCS_TOOL_ID };
export {
	N8N_DOCS_REGISTRY_URL,
	getDocsUrlCandidates,
	normalizeDocsUrl,
	parseN8nDocsRegistry,
	rankN8nDocsEntries,
	resetN8nDocsRegistryCacheForTests,
	toPublicDocsUrl,
	type N8nDocsDocument,
	type N8nDocsMatch,
};

const SOURCE_ATTRIBUTION_INSTRUCTION =
	'When answering from returned docs, end with `Source: [Page title](page URL)` for one page or `Sources:` for multiple pages, using only returned page titles and URLs.';

function clamp(value: number | undefined, fallback: number, max: number): number {
	if (value === undefined) return fallback;
	return Math.min(value, max);
}

function toPublicMatch(match: N8nDocsMatch): N8nDocsMatch {
	const publicUrl = toPublicDocsUrl(match.url);
	return {
		...match,
		url: publicUrl,
		path: new URL(publicUrl).pathname,
	};
}

function emptyLookupResult(
	input: N8nDocsLookupInput | N8nDocsSearchInput,
	registry: Awaited<ReturnType<typeof getN8nDocsRegistry>>,
) {
	return {
		query: getLookupQuery(input),
		intent: input.intent ?? 'general',
		registryUrl: N8N_DOCS_REGISTRY_URL,
		registryFetchedAt: registry.registry?.fetchedAt ?? '',
		matches: [],
		documents: [],
		...(registry.hint ? { hint: registry.hint } : {}),
		...(registry.error ? { error: registry.error } : {}),
	};
}

/** The docs tool reads the registry and, for a credential question, resolves that
 *  credential type's own docs page — so it needs the credential service too. */
type N8nDocsToolContext = Pick<InstanceAiContext, 'logger'> &
	Partial<Pick<InstanceAiContext, 'credentialService'>>;

/**
 * Fill in `documentationUrl` from the credential type when the caller named a type
 * but no URL. Ranking scores an exact docs-URL match far above query tokens, so
 * without this the answer depends on the model first chaining
 * `search_credential_types` to fetch the URL itself — which it often
 * skips, landing on the wrong pages and then answering from memory (AGENT-743).
 */
async function withResolvedDocumentationUrl<
	T extends { credentialType?: string; documentationUrl?: string },
>(context: N8nDocsToolContext, input: T): Promise<T> {
	if (input.documentationUrl || !input.credentialType) return input;

	const resolved = await context.credentialService?.getDocumentationUrl?.(input.credentialType);
	return resolved ? { ...input, documentationUrl: resolved } : input;
}

async function handleSearch(
	context: N8nDocsToolContext,
	input: N8nDocsSearchInput,
	abortSignal?: AbortSignal,
) {
	const registry = await getN8nDocsRegistry(context, abortSignal);
	if (!registry.registry) return emptyLookupResult(input, registry);

	const maxResults = clamp(input.maxResults, DEFAULT_MAX_RESULTS, MAX_RESULTS);
	const ranked = await withResolvedDocumentationUrl(context, input);
	const matches = rankN8nDocsEntries(registry.registry.entries, ranked).slice(0, maxResults);

	return {
		query: getLookupQuery(input),
		intent: input.intent ?? 'general',
		registryUrl: N8N_DOCS_REGISTRY_URL,
		registryFetchedAt: registry.registry.fetchedAt,
		matches: matches.map(toPublicMatch),
		...(registry.hint ? { hint: registry.hint } : {}),
	};
}

async function handleLookup(
	context: N8nDocsToolContext,
	input: N8nDocsLookupInput,
	abortSignal?: AbortSignal,
) {
	const registry = await getN8nDocsRegistry(context, abortSignal);
	if (!registry.registry) return emptyLookupResult(input, registry);

	const docsRegistry = registry.registry;
	const maxPages = clamp(input.maxPages, DEFAULT_MAX_PAGES, MAX_PAGES);
	const maxContentLength = clamp(
		input.maxContentLength,
		DEFAULT_MAX_CONTENT_LENGTH,
		MAX_CONTENT_LENGTH,
	);
	const ranked = await withResolvedDocumentationUrl(context, input);
	const matches = rankN8nDocsEntries(docsRegistry.entries, ranked);
	const hasRegistryDocumentationUrlMatch =
		ranked.documentationUrl !== undefined &&
		getDocsUrlCandidates(ranked.documentationUrl).some((candidate) =>
			docsRegistry.byUrl.has(candidate),
		);
	const fallbackEntry =
		!hasRegistryDocumentationUrlMatch && ranked.documentationUrl
			? createFallbackDocsEntry(ranked.documentationUrl)
			: undefined;

	const documents: N8nDocsDocument[] = [];
	const returnedMatches: N8nDocsMatch[] = [];
	const readErrors: string[] = [];

	// If a known docs.n8n.io documentationUrl is missing from the registry,
	// read its markdown page directly and place it first.
	if (fallbackEntry) {
		try {
			const directDoc = await readN8nDocsEntry(fallbackEntry, maxContentLength, abortSignal);
			documents.push(directDoc);
			returnedMatches.push({
				title: directDoc.title,
				url: directDoc.url,
				path: directDoc.path,
				section: directDoc.section,
				score: 500,
				reason: 'documentation URL match',
			});
		} catch (error) {
			if (isAbortError(error) || abortSignal?.aborted) {
				throw error;
			}
			readErrors.push(`${ranked.documentationUrl}: ${getErrorMessage(error)}`);
		}
	}

	const remainingPages = maxPages - documents.length;
	const directPublicUrl = documents[0]?.url;
	const filteredMatches = directPublicUrl
		? matches.filter((match) => toPublicDocsUrl(match.url) !== directPublicUrl)
		: matches;
	const pagesToRead = remainingPages > 0 ? pickLookupMatches(filteredMatches, remainingPages) : [];

	const readResults = await Promise.allSettled(
		pagesToRead.map(async (match) => await readN8nDocsEntry(match, maxContentLength, abortSignal)),
	);

	for (const [index, result] of readResults.entries()) {
		const match = pagesToRead[index];
		if (!match) continue;
		if (result.status === 'fulfilled') {
			documents.push(result.value);
		} else if (isAbortError(result.reason) || abortSignal?.aborted) {
			throw result.reason instanceof Error
				? result.reason
				: new Error('This operation was aborted');
		} else {
			readErrors.push(`${match.title}: ${getErrorMessage(result.reason)}`);
		}
	}

	returnedMatches.push(...pagesToRead.map(toPublicMatch));

	const hints = [
		registry.hint,
		readErrors.length ? `Some docs pages could not be read: ${readErrors.join('; ')}` : undefined,
		returnedMatches.length === 0 && readErrors.length === 0
			? 'No matching n8n docs pages were found in the registry.'
			: undefined,
	].filter((hint): hint is string => typeof hint === 'string' && hint.length > 0);

	return {
		query: getLookupQuery(input),
		intent: input.intent ?? 'general',
		registryUrl: N8N_DOCS_REGISTRY_URL,
		registryFetchedAt: docsRegistry.fetchedAt,
		matches: returnedMatches,
		documents,
		...(hints.length ? { hint: hints.join(' ') } : {}),
	};
}

async function handleRead(
	context: Pick<InstanceAiContext, 'logger'>,
	input: N8nDocsReadInput,
	abortSignal?: AbortSignal,
) {
	const registry = await getN8nDocsRegistry(context, abortSignal);
	if (!registry.registry) {
		return {
			url: input.url,
			registryUrl: N8N_DOCS_REGISTRY_URL,
			registryFetchedAt: '',
			documents: [],
			...(registry.hint ? { hint: registry.hint } : {}),
			...(registry.error ? { error: registry.error } : {}),
		};
	}

	const docsRegistry = registry.registry;
	const entry =
		getDocsUrlCandidates(input.url)
			.map((candidate) => docsRegistry.byUrl.get(candidate))
			.find((candidate) => candidate !== undefined) ?? createFallbackDocsEntry(input.url);
	if (!entry) {
		return {
			url: input.url,
			registryUrl: N8N_DOCS_REGISTRY_URL,
			registryFetchedAt: docsRegistry.fetchedAt,
			documents: [],
			error: 'URL is not an n8n docs registry entry.',
			...(registry.hint ? { hint: registry.hint } : {}),
		};
	}

	const maxContentLength = clamp(
		input.maxContentLength,
		DEFAULT_MAX_CONTENT_LENGTH,
		MAX_CONTENT_LENGTH,
	);
	try {
		const document = await readN8nDocsEntry(entry, maxContentLength, abortSignal);
		return {
			url: document.url,
			registryUrl: N8N_DOCS_REGISTRY_URL,
			registryFetchedAt: docsRegistry.fetchedAt,
			documents: [document],
			...(registry.hint ? { hint: registry.hint } : {}),
		};
	} catch (error) {
		if (isAbortError(error) || abortSignal?.aborted) {
			throw error;
		}
		return {
			url: input.url,
			registryUrl: N8N_DOCS_REGISTRY_URL,
			registryFetchedAt: docsRegistry.fetchedAt,
			documents: [],
			error: getErrorMessage(error),
			...(registry.hint ? { hint: registry.hint } : {}),
		};
	}
}

export function createN8nDocsTool(context: N8nDocsToolContext) {
	return new Tool(N8N_DOCS_TOOL_ID)
		.description(
			`Search and read current n8n documentation from docs.n8n.io. This tool is in your toolset: call it directly. Use for n8n product, setup, credential, node, hosting, API, and troubleshooting questions, and prefer it over web search for anything n8n ships. ${SOURCE_ATTRIBUTION_INSTRUCTION}`,
		)
		.input(n8nDocsToolInputSchema)
		.handler(async (input, ctx) => {
			const parsedInput = n8nDocsRuntimeInputSchema.parse(input);
			const abortSignal = ctx.abortSignal;
			switch (parsedInput.action) {
				case 'lookup':
					return await handleLookup(context, parsedInput, abortSignal);
				case 'search':
					return await handleSearch(context, parsedInput, abortSignal);
				case 'read':
					return await handleRead(context, parsedInput, abortSignal);
			}
		})
		.build();
}
