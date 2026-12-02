import type { z } from 'zod';

import type { PromptCachingConfigSchema } from './agent-json-config.schema';
import { splitModelId } from './model-id';

/**
 * Static capability map for LLM providers the agent runtime can target.
 */
export const NATIVE_WEB_SEARCH_PROVIDER_TOOLS = [
	'anthropic.web_search',
	'anthropic.web_search_20250305',
	'anthropic.web_search_20260209',
	'openai.web_search',
] as const;

export type NativeWebSearchProviderTool = (typeof NATIVE_WEB_SEARCH_PROVIDER_TOOLS)[number];

export const ANTHROPIC_NATIVE_WEB_SEARCH_PROVIDER_TOOLS = [
	'anthropic.web_search',
	'anthropic.web_search_20250305',
	'anthropic.web_search_20260209',
] as const satisfies readonly NativeWebSearchProviderTool[];

export const NATIVE_WEB_SEARCH_TOOL_BY_PROVIDER = {
	anthropic: 'anthropic.web_search',
	openai: 'openai.web_search',
} as const satisfies Record<string, NativeWebSearchProviderTool>;

export type NativeWebSearchProvider = keyof typeof NATIVE_WEB_SEARCH_TOOL_BY_PROVIDER;
export type NativeWebSearchCanonicalTool =
	(typeof NATIVE_WEB_SEARCH_TOOL_BY_PROVIDER)[NativeWebSearchProvider];

export const NATIVE_WEB_SEARCH_PROVIDER_BY_TOOL = {
	'anthropic.web_search': 'anthropic',
	'anthropic.web_search_20250305': 'anthropic',
	'anthropic.web_search_20260209': 'anthropic',
	'openai.web_search': 'openai',
} as const satisfies Record<NativeWebSearchProviderTool, NativeWebSearchProvider>;

export const NATIVE_WEB_SEARCH_DEFAULTS_BY_PROVIDER = {
	anthropic: { toolName: 'anthropic.web_search', args: { maxUses: 5 } },
	openai: {
		toolName: 'openai.web_search',
		args: { externalWebAccess: true, searchContextSize: 'medium' },
	},
} as const satisfies Record<
	NativeWebSearchProvider,
	{ toolName: NativeWebSearchCanonicalTool; args: Record<string, unknown> }
>;

/** Media-type families a provider's chat models accept as inline file parts. */
export interface ProviderAttachmentCapabilities {
	image: boolean;
	pdf: boolean;
	audio: boolean;
}

const NO_ATTACHMENTS: ProviderAttachmentCapabilities = { image: false, pdf: false, audio: false };

export interface ProviderCapabilities {
	thinking: false | 'budgetTokens' | 'reasoningEffort';
	/** false = unsupported; 'ttl' = Anthropic (renders TTL select); true = mandatory, no sub-control (OpenAI). */
	promptCaching: false | 'ttl' | true;
	webSearch: false | NativeWebSearchCanonicalTool;
	providerTools: ReadonlyArray<NativeWebSearchCanonicalTool | 'openai.image_generation'>;
	/**
	 * Conservative per-provider defaults (deliberately provider-level, not
	 * per-model): a media-type family is only enabled where the provider's
	 * current chat models broadly accept it.
	 */
	attachments: ProviderAttachmentCapabilities;
}

export const PROVIDER_CAPABILITIES: Record<string, ProviderCapabilities> = {
	anthropic: {
		thinking: 'budgetTokens',
		promptCaching: 'ttl',
		webSearch: 'anthropic.web_search',
		providerTools: ['anthropic.web_search'],
		attachments: { image: true, pdf: true, audio: false },
	},
	// Claude on Vertex — same Messages capabilities as Anthropic; providerTools
	// stay empty because Vertex only exposes a subset and Instance AI does not
	// wire Vertex-specific Anthropic provider tools yet.
	'google-vertex-anthropic': {
		thinking: 'budgetTokens',
		promptCaching: 'ttl',
		webSearch: false,
		providerTools: [],
		attachments: { image: true, pdf: true, audio: false },
	},
	openai: {
		thinking: 'reasoningEffort',
		promptCaching: true,
		webSearch: 'openai.web_search',
		providerTools: ['openai.web_search', 'openai.image_generation'],
		attachments: { image: true, pdf: true, audio: false },
	},
	google: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: { image: true, pdf: true, audio: true },
	},
	xai: {
		thinking: 'reasoningEffort',
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	groq: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	deepseek: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	// Mistral's general-purpose chat models (Large 4, Medium 3.5, Small 4) accept images;
	// @ai-sdk/mistral maps image parts to image_url. Enabled provider-wide on purpose, like
	// the other entries in this map: a text-only Mistral model (e.g. Codestral) will reject
	// image parts, which breaks later calls in the session. Per-model gating would avoid that.
	// PDF stays off until base64 document_url is verified on the chat endpoint.
	mistral: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: { image: true, pdf: false, audio: false },
	},
	openrouter: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	// OpenAI-compatible custom endpoints (N8N_INSTANCE_AI_MODEL_URL / custom/*).
	custom: {
		thinking: 'reasoningEffort',
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	moonshotai: {
		thinking: 'reasoningEffort',
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	alibaba: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	minimax: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	cohere: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
	ollama: {
		thinking: false,
		promptCaching: false,
		webSearch: false,
		providerTools: [],
		attachments: NO_ATTACHMENTS,
	},
};

const DEFAULT_PROVIDER_CAPABILITIES: ProviderCapabilities = {
	thinking: false,
	promptCaching: false,
	webSearch: false,
	providerTools: [],
	attachments: NO_ATTACHMENTS,
};

export interface ResolvedModelCapabilities extends ProviderCapabilities {
	/**
	 * Effective provider whose capabilities apply to this model.
	 * Matches the model's provider prefix for direct providers, or the routed
	 * backend family for multi-vendor gateways (for example `google-vertex/claude-*`
	 * resolves to `google-vertex-anthropic` and `google-vertex/gemini-*` to `google`).
	 */
	effectiveProvider: string | undefined;
}

export function isGoogleVertexAnthropicModel(modelId: string): boolean {
	const { provider, model } = splitModelId(modelId);
	return provider === 'google-vertex' && model.startsWith('claude-');
}

export function isOpenRouterAnthropicModel(modelId: string): boolean {
	const { provider, model } = splitModelId(modelId);
	return provider === 'openrouter' && model.startsWith('anthropic/claude-');
}

/**
 * Prefix of a Claude deployment on Microsoft Foundry, after the provider:
 * `azure-openai/anthropic/<deployment>`. A deployment name is user-chosen, so
 * the prefix records that the deployment answers on the Anthropic Messages API.
 */
export const AZURE_FOUNDRY_ANTHROPIC_PREFIX = 'anthropic/';

export function isAzureFoundryAnthropicModel(modelId: string): boolean {
	const { provider, model } = splitModelId(modelId);
	return provider === 'azure-openai' && model.startsWith(AZURE_FOUNDRY_ANTHROPIC_PREFIX);
}

export function isRoutedAnthropicModel(modelId: string): boolean {
	return (
		isGoogleVertexAnthropicModel(modelId) ||
		isOpenRouterAnthropicModel(modelId) ||
		isAzureFoundryAnthropicModel(modelId)
	);
}

/**
 * Resolve the effective provider key for a `provider/model` ID or bare provider name.
 * Multi-vendor gateways map each recognized model family to the provider entry
 * that describes its underlying API; unrecognized gateway models keep their
 * gateway key so callers fall back conservatively.
 */
export function resolveCapabilityProvider(
	providerOrModelId: string | undefined,
): string | undefined {
	if (!providerOrModelId) return undefined;
	const slashIndex = providerOrModelId.indexOf('/');
	if (slashIndex === -1) return providerOrModelId.split('.')[0] || undefined;
	const { provider: rawProvider, model } = splitModelId(providerOrModelId);
	if (!rawProvider) return undefined;
	// A pre-built AI SDK model reports `<provider>.<api>`, for example `anthropic.messages`.
	const provider = rawProvider.split('.')[0] || rawProvider;

	if (provider === 'google-vertex') {
		if (model.startsWith('gemini-')) return 'google';
		if (model.startsWith('claude-')) return 'google-vertex-anthropic';
		if (model.startsWith('mistral-')) return 'mistral';
		return 'google-vertex';
	}

	return provider;
}

/**
 * Resolve the full static capability set for a `provider/model` ID or bare
 * provider name. Multi-vendor gateways resolve by model family when possible
 * and fall back to conservative defaults otherwise.
 */
export function resolveModelCapabilities(
	providerOrModelId: string | undefined,
): ResolvedModelCapabilities {
	const effectiveProvider = resolveCapabilityProvider(providerOrModelId);
	const base =
		(effectiveProvider ? PROVIDER_CAPABILITIES[effectiveProvider] : undefined) ??
		DEFAULT_PROVIDER_CAPABILITIES;
	const promptCaching =
		providerOrModelId && isRoutedAnthropicModel(providerOrModelId) ? 'ttl' : base.promptCaching;

	return {
		...base,
		promptCaching,
		effectiveProvider,
	};
}

/** Cache support depends on the model when the provider routes to several vendors. */
export function getModelPromptCachingCapability(
	modelId: string,
): ProviderCapabilities['promptCaching'] {
	return resolveModelCapabilities(modelId).promptCaching;
}

/**
 * Attachment support of a provider, or of a `provider/model` ID when the
 * provider routes to several model families (such as `google-vertex/*`).
 * Unknown providers and unrecognized Vertex model families support none.
 */
export function getProviderAttachmentCapabilities(
	providerOrModelId: string | undefined,
): ProviderAttachmentCapabilities {
	return resolveModelCapabilities(providerOrModelId).attachments;
}

// Raster types that every provider with image support accepts. Others, such as SVG, TIFF or HEIC, make the model call fail.
const MODEL_IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/**
 * Whether a media type is accepted as an inline file part given resolved
 * attachment capabilities.
 */
export function isMediaTypeSupportedByCapabilities(
	attachments: ProviderAttachmentCapabilities | undefined,
	mediaType: string | undefined,
): boolean {
	if (!attachments || !mediaType) return false;
	if (mediaType.startsWith('image/'))
		return attachments.image && MODEL_IMAGE_MEDIA_TYPES.has(mediaType);
	if (mediaType === 'application/pdf') return attachments.pdf;
	if (mediaType.startsWith('audio/')) return attachments.audio;
	return false;
}

/**
 * Whether a media type is accepted as an inline file part by the given
 * provider (or `provider/model` ID), per the static capability map. Unknown
 * providers and unmapped media types (e.g. video) return false.
 */
export function isAttachmentMediaTypeSupported(
	providerOrModelId: string | undefined,
	mediaType: string | undefined,
): boolean {
	return isMediaTypeSupportedByCapabilities(
		getProviderAttachmentCapabilities(providerOrModelId),
		mediaType,
	);
}

/** Build a file-input `accept` string from a provider's attachment capabilities. */
export function acceptedMimeTypesFromCapabilities(
	capabilities: ProviderAttachmentCapabilities,
): string {
	return [
		capabilities.image ? [...MODEL_IMAGE_MEDIA_TYPES].join(',') : null,
		capabilities.pdf ? 'application/pdf' : null,
		capabilities.audio ? 'audio/*' : null,
	]
		.filter((entry): entry is string => entry !== null)
		.join(',');
}

export const REASONING_EFFORT_OPTIONS = ['low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORT_OPTIONS)[number];

export const ANTHROPIC_CACHE_TTL_OPTIONS = ['5m', '1h'] as const;
export type AnthropicCacheTtl = (typeof ANTHROPIC_CACHE_TTL_OPTIONS)[number];

export function getValidProviderToolNames(): string[] {
	return [
		...new Set(
			Object.values(PROVIDER_CAPABILITIES).flatMap((capabilities) => capabilities.providerTools),
		),
	];
}

export type ResolvedPromptCachingConfig = z.infer<typeof PromptCachingConfigSchema>;

/**
 * Shared decision for prompt caching. Enables caching for supporting
 * providers by default and keeps an explicit `enabled: false`, so a user can
 * turn it off (e.g. for a proxy that rejects the cache fields). Strips the
 * field (`undefined`) for providers that don't support it. For Anthropic
 * (`capability === 'ttl'`), preserves an explicit TTL from the current
 * config. Callers own the surrounding config plumbing — the editor model
 * picker and the backend write-path normalizer share this rule.
 */
export function resolvePromptCaching(
	current: ResolvedPromptCachingConfig | undefined,
	capability: ProviderCapabilities['promptCaching'],
): ResolvedPromptCachingConfig | undefined {
	if (!capability) return undefined;
	const enabled = current?.enabled !== false;
	if (capability === 'ttl' && current?.anthropic?.ttl) {
		return { enabled, anthropic: { ttl: current.anthropic.ttl } };
	}
	return { enabled };
}
