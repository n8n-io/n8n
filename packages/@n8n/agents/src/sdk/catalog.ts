import { splitModelId } from '@n8n/ai-utilities/agent-config';
import { z } from 'zod/v3';

import { createEnvProxyFetch } from '../utils/env-proxy-fetch';

const MODELS_DEV_URL = 'https://models.dev/api.json';

const MODELS_DEV_PROVIDER_ALIASES: Record<string, string> = {
	'amazon-bedrock': 'aws-bedrock',
	azure: 'azure-openai',
	'azure-cognitive-services': 'azure-openai',
};

const AGENT_PROVIDER_NAMES: Record<string, string> = {
	'aws-bedrock': 'AWS Bedrock',
	'azure-openai': 'Azure OpenAI',
	'google-vertex-anthropic': 'Google Vertex Anthropic',
};

/** Cost per million tokens. */
export interface ModelCost {
	/** Cost per million input tokens (USD). */
	input: number;
	/** Cost per million output tokens (USD). */
	output: number;
	/** Cost per million cached input tokens (USD). */
	cacheRead?: number;
	/** Cost per million cache write tokens (USD). */
	cacheWrite?: number;
}

/** Model context/output limits. */
export interface ModelLimits {
	/** Maximum context window size in tokens. */
	context?: number;
	/** Maximum output tokens. */
	output?: number;
}

/** Input and output types supported by a model. */
export interface ModelModalities {
	/** Supported input types. */
	input?: string[];
	/** Supported output types. */
	output?: string[];
}

/** Information about a single model. */
export interface ModelInfo {
	/** Model ID (e.g. 'claude-sonnet-5-5'). */
	id: string;
	/** Human-readable name (e.g. 'Claude Sonnet 5.5'). */
	name: string;
	/** AI SDK package selected by the model or its parent provider. */
	sdk?: string;
	/** Release date in ISO date format when available from models.dev. */
	releaseDate?: string;
	/** Model family reported by models.dev (e.g. 'gpt-mini'). */
	family?: string;
	/** Lifecycle status reported by the catalog, such as alpha or beta. */
	status?: string;
	/** Whether the model supports reasoning / thinking, when reported by models.dev. */
	reasoning?: boolean;
	/**
	 * Whether the model accepts a temperature sampling parameter, when
	 * reported by models.dev. Reasoning-family models typically report false.
	 */
	temperature?: boolean;
	/** Whether the model supports tool calling. */
	toolCall: boolean;
	/** Whether the catalog supplied tool-call support. Keeps the legacy false default intact. */
	toolCallKnown?: boolean;
	/** Input and output types supported by the model. */
	modalities?: ModelModalities;
	/** Cost per million tokens. */
	cost?: ModelCost;
	/** Token limits. */
	limits?: ModelLimits;
}

/** What models.dev reports about a deprecated model. */
export interface DeprecatedModelInfo {
	/** Model family (e.g. 'gpt-mini'). */
	family?: string;
	/** Whether the model supports reasoning / thinking. */
	reasoning?: boolean;
	/** Whether the model accepts a temperature sampling parameter. */
	temperature?: boolean;
}

/** Information about a provider. */
export interface ProviderInfo {
	/** Provider ID (e.g. 'anthropic'). */
	id: string;
	/** Human-readable name (e.g. 'Anthropic'). */
	name: string;
	/** Available (non-deprecated) models keyed by model ID. */
	models: Record<string, ModelInfo>;
	/**
	 * Model IDs models.dev marks as deprecated for this provider. Kept out of
	 * `models` so existing consumers never offer them, but exposed so callers
	 * can tell deprecated IDs from merely-absent ones. Instance AI validation
	 * gives deprecated IDs an informational warning that does not block a save.
	 */
	deprecatedModelIds?: string[];
	/** What models.dev reports about each deprecated model ID, keyed by that ID. */
	deprecatedModels?: Record<string, DeprecatedModelInfo>;
}

/** The full catalog of providers and their models. */
export type ProviderCatalog = Record<string, ProviderInfo>;

const modelsDevModelSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	provider: z.object({ npm: z.string().optional() }).optional(),
	release_date: z.string().optional(),
	family: z.string().optional(),
	reasoning: z.boolean().optional(),
	temperature: z.boolean().optional(),
	tool_call: z.boolean().optional(),
	status: z.string().optional(),
	modalities: z
		.object({
			input: z.array(z.string()).optional(),
			output: z.array(z.string()).optional(),
		})
		.optional(),
	cost: z
		.object({
			input: z.number().optional(),
			output: z.number().optional(),
			cache_read: z.number().optional(),
			cache_write: z.number().optional(),
		})
		.optional(),
	limit: z
		.object({
			context: z.number().optional(),
			output: z.number().optional(),
		})
		.optional(),
});

const modelsDevProviderSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	npm: z.string().optional(),
	models: z.record(z.string(), z.unknown()).optional(),
});

const modelsDevCatalogSchema = z.record(z.string(), z.unknown());

function toAgentProviderId(modelsDevProviderId: string): string {
	return MODELS_DEV_PROVIDER_ALIASES[modelsDevProviderId] ?? modelsDevProviderId;
}

const LATEST_NAME_SUFFIX = /\s*\(latest\)$/i;

/**
 * models.dev names versionless alias models with a " (latest)" suffix
 * (e.g. `claude-opus-4-5` → "Claude Opus 4.5 (latest)"), which quickly goes
 * stale as newer models ship. Strip the suffix from every model name, and when
 * a pinned snapshot shares the resulting name with an alias (e.g.
 * `claude-opus-4-5-20251101` "Claude Opus 4.5"), drop the snapshot so the
 * alias is the single entry for that model.
 */
function normalizeLatestModelNames(models: Record<string, ModelInfo>): void {
	const aliasNames = new Set<string>();
	for (const model of Object.values(models)) {
		if (LATEST_NAME_SUFFIX.test(model.name)) {
			aliasNames.add(model.name.replace(LATEST_NAME_SUFFIX, ''));
		}
	}

	for (const [modelId, model] of Object.entries(models)) {
		if (LATEST_NAME_SUFFIX.test(model.name)) {
			model.name = model.name.replace(LATEST_NAME_SUFFIX, '');
		} else if (aliasNames.has(model.name)) {
			delete models[modelId];
		}
	}
}

/**
 * Fetch the provider/model catalog from models.dev.
 *
 * Returns a map of provider ID → ProviderInfo with all available models.
 * The catalog is fetched once and can be cached by the caller.
 *
 * @example
 * ```typescript
 * import { fetchProviderCatalog } from '@n8n/agents';
 *
 * const catalog = await fetchProviderCatalog({ fetch });
 * console.log(Object.keys(catalog)); // ['anthropic', 'openai', ...]
 * console.log(catalog.anthropic.models['claude-sonnet-5-5'].reasoning); // true
 * ```
 */
export async function fetchProviderCatalog(options: {
	signal?: AbortSignal;
	fetch: typeof globalThis.fetch;
}): Promise<ProviderCatalog> {
	const response = await options.fetch(MODELS_DEV_URL, { signal: options.signal });
	if (!response.ok) {
		throw new Error(`Failed to fetch provider catalog: ${response.statusText}`);
	}

	const data = modelsDevCatalogSchema.parse(await response.json());
	const catalog: ProviderCatalog = {};

	for (const [key, rawProvider] of Object.entries(data)) {
		const providerResult = modelsDevProviderSchema.safeParse(rawProvider);
		if (!providerResult.success) continue;
		const provider = providerResult.data;
		if (!provider.models || Object.keys(provider.models).length === 0) continue;

		const providerId = toAgentProviderId(key);
		const models: Record<string, ModelInfo> = {};
		const deprecatedModelIds = new Set<string>(catalog[providerId]?.deprecatedModelIds);
		const deprecatedModels: Record<string, DeprecatedModelInfo> = {
			...catalog[providerId]?.deprecatedModels,
		};
		for (const [modelId, rawModel] of Object.entries(provider.models)) {
			const modelResult = modelsDevModelSchema.safeParse(rawModel);
			if (!modelResult.success) continue;
			const model = modelResult.data;
			// Never offer deprecated models in `models`. Record the id, the family,
			// and reasoning and temperature support, so validation can warn about
			// the model, name newer ones, and still check its parameters.
			if (model.status === 'deprecated') {
				const info: DeprecatedModelInfo = {
					...(model.family !== undefined && { family: model.family }),
					...(model.reasoning !== undefined && { reasoning: model.reasoning }),
					...(model.temperature !== undefined && { temperature: model.temperature }),
				};
				for (const id of [modelId, model.id]) {
					deprecatedModelIds.add(id);
					deprecatedModels[id] = info;
				}
				continue;
			}
			const sdk = model.provider?.npm ?? provider.npm;
			const info: ModelInfo = {
				id: model.id,
				name: model.name,
				...(sdk !== undefined && { sdk }),
				...(model.release_date !== undefined && { releaseDate: model.release_date }),
				...(model.family !== undefined && { family: model.family }),
				...(model.status !== undefined && { status: model.status }),
				...(model.reasoning !== undefined && { reasoning: model.reasoning }),
				...(model.temperature !== undefined && { temperature: model.temperature }),
				toolCall: model.tool_call ?? false,
				toolCallKnown: model.tool_call !== undefined,
				...(model.modalities !== undefined && { modalities: model.modalities }),
			};
			if (model.cost?.input !== undefined && model.cost?.output !== undefined) {
				info.cost = {
					input: model.cost.input,
					output: model.cost.output,
					...(model.cost.cache_read !== undefined && { cacheRead: model.cost.cache_read }),
					...(model.cost.cache_write !== undefined && { cacheWrite: model.cost.cache_write }),
				};
			}
			if (model.limit) {
				info.limits = {
					...(model.limit.context !== undefined && { context: model.limit.context }),
					...(model.limit.output !== undefined && { output: model.limit.output }),
				};
			}
			models[modelId] = info;
		}

		if (Object.keys(models).length === 0 && deprecatedModelIds.size === 0) continue;

		catalog[providerId] = {
			id: providerId,
			name: catalog[providerId]?.name ?? AGENT_PROVIDER_NAMES[providerId] ?? provider.name,
			models: {
				...(catalog[providerId]?.models ?? {}),
				...models,
			},
			deprecatedModelIds: Array.from(deprecatedModelIds),
			deprecatedModels,
		};
	}

	for (const provider of Object.values(catalog)) {
		normalizeLatestModelNames(provider.models);
	}

	return catalog;
}

// --- Global cached catalog for internal use ---

let cachedCatalog: ProviderCatalog | undefined;
let catalogFetchPromise: Promise<ProviderCatalog | undefined> | undefined;

/**
 * Get the cached catalog, fetching once if needed.
 * Returns undefined if the fetch fails (offline, timeout, etc.).
 * On failure, clears the in-flight promise so the next call retries.
 * `fetch` is used only when this call starts the fetch.
 * @internal
 */
export async function getCachedCatalog(options?: {
	fetch?: typeof globalThis.fetch;
}): Promise<ProviderCatalog | undefined> {
	if (cachedCatalog) return cachedCatalog;

	// Without an injected `fetch`, the download still obeys HTTP(S)_PROXY and NO_PROXY.
	catalogFetchPromise ??= fetchProviderCatalog({ fetch: options?.fetch ?? createEnvProxyFetch() })
		.then((c) => {
			cachedCatalog = c;
			return c;
		})
		.catch((error: unknown) => {
			// Clear so subsequent calls retry
			catalogFetchPromise = undefined;
			console.warn(
				'[agents] Failed to fetch model catalog from models.dev — model metadata will be unavailable:',
				error instanceof Error ? error.message : error,
			);
			return undefined;
		});

	return await catalogFetchPromise;
}

/**
 * Look up cost info for a model by its full ID (e.g. 'anthropic/claude-sonnet-5-5').
 * Returns undefined if catalog is unavailable or model not found.
 *
 * A gateway or an OpenAI-compatible endpoint can list a model as `vendor/model` under its own
 * provider (`openai/openai/gpt-5.5`). When the provider has no price for that name, the model is
 * priced as the model of the vendor (`openai`, `gpt-5.5`). It is an estimate from the public price.
 * @internal
 */
export async function getModelCost(
	modelId: string,
	fetch?: typeof globalThis.fetch,
): Promise<ModelCost | undefined> {
	const { provider, model: modelName } = splitModelId(modelId);
	// Ollama pricing depends on the server. Do not infer a hosted model price.
	if (provider === 'ollama') return undefined;
	const catalog = await getCachedCatalog({ fetch });
	if (!catalog) return undefined;

	const own = modelInfoOf(catalog, provider, modelName)?.cost;
	if (own) return own;
	const slash = modelName.indexOf('/');
	if (slash <= 0) return undefined;
	return modelInfoOf(catalog, modelName.slice(0, slash), modelName.slice(slash + 1))?.cost;
}

/** Own keys only: the names come from the user, and `__proto__` or `constructor` must not resolve. */
function modelInfoOf(
	catalog: ProviderCatalog,
	provider: string,
	modelName: string,
): ModelInfo | undefined {
	if (!Object.hasOwn(catalog, provider)) return undefined;
	const { models } = catalog[provider];
	return models && Object.hasOwn(models, modelName) ? models[modelName] : undefined;
}

/**
 * Look up a model's context window size by its full ID.
 * Returns undefined if catalog is unavailable or the model has no limit.
 * @internal
 */
export async function getModelContextWindow(
	modelId: string,
	fetch?: typeof globalThis.fetch,
): Promise<number | undefined> {
	const catalog = await getCachedCatalog({ fetch });
	if (!catalog) return undefined;

	const { provider, model: modelName } = splitModelId(modelId);

	return modelInfoOf(catalog, provider, modelName)?.limits?.context;
}

/**
 * models.dev's `cacheWrite` rate encodes Anthropic's 5-minute-TTL write premium
 * (1.25x base input). A 1h breakpoint costs ~1.6x more to write (2x vs 1.25x base
 * input), so scale the catalog rate when the caller reports a 1h TTL. Only
 * Anthropic populates `inputTokenDetails.cacheWrite`, so this is safe to apply
 * unconditionally — it's a no-op whenever there are no cache-write tokens.
 */
function resolveCacheWriteRate(
	cost: ModelCost,
	anthropicCacheTtl: '5m' | '1h' | undefined,
): number {
	const isOneHour = anthropicCacheTtl === '1h';
	return cost.cacheWrite !== undefined
		? cost.cacheWrite * (isOneHour ? 1.6 : 1)
		: cost.input * (isOneHour ? 2 : 1.25);
}

/**
 * Compute the cost in USD from token usage and per-million-token pricing.
 * When `usage.inputTokenDetails` is present, prompt tokens are billed per
 * cache tier (no-cache / cache read / cache write) using the catalog's cache
 * rates. When a tier's catalog rate is unavailable, cache reads fall back to
 * the flat input rate; cache writes fall back to the input rate scaled by
 * Anthropic's write premium (see {@link resolveCacheWriteRate}).
 * `anthropicCacheTtl` scales the cache-write rate for Anthropic's 1h tier;
 * ignored when there are no cache-write tokens.
 */
export function computeCost(
	usage: {
		promptTokens: number;
		completionTokens: number;
		inputTokenDetails?: { noCache?: number; cacheRead?: number; cacheWrite?: number };
	},
	cost: ModelCost,
	options?: { anthropicCacheTtl?: '5m' | '1h' },
): number {
	const details = usage.inputTokenDetails;
	let inputCost: number;
	if (details) {
		const noCache = details.noCache ?? 0;
		const cacheRead = details.cacheRead ?? 0;
		const cacheWrite = details.cacheWrite ?? 0;
		// Any prompt tokens not covered by the breakdown are billed at the full input rate.
		const remaining = Math.max(usage.promptTokens - (noCache + cacheRead + cacheWrite), 0);
		inputCost =
			((noCache + remaining) / 1_000_000) * cost.input +
			(cacheRead / 1_000_000) * (cost.cacheRead ?? cost.input) +
			(cacheWrite / 1_000_000) * resolveCacheWriteRate(cost, options?.anthropicCacheTtl);
	} else {
		inputCost = (usage.promptTokens / 1_000_000) * cost.input;
	}

	const outputCost = (usage.completionTokens / 1_000_000) * cost.output;
	return inputCost + outputCost;
}
