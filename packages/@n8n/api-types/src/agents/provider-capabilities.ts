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
		thinking: 'reasoningEffort',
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

const VERTEX_MAAS_MODEL_PREFIXES = [
	'deepseek-ai/deepseek-',
	'google/gemma-',
	'meta/llama-',
	'minimax/minimax-',
	'moonshotai/kimi-',
	'openai/gpt-oss-',
	'qwen/qwen',
	'zai-org/glm-',
];

/** Keep saved Google Vertex models usable when catalog metadata is unavailable. */
export function resolveGoogleVertexSdk(model: string, sdk?: string): string | undefined {
	if (sdk !== undefined) return sdk;
	if (model.startsWith('gemini-')) return '@ai-sdk/google-vertex';
	if (model.startsWith('claude-')) return '@ai-sdk/google-vertex/anthropic';
	if (model.startsWith('mistral-') || model.startsWith('codestral-')) return '@ai-sdk/mistral';
	if (
		model.startsWith('xai/grok-') ||
		(model.endsWith('-maas') &&
			VERTEX_MAAS_MODEL_PREFIXES.some((prefix) => model.startsWith(prefix)))
	) {
		return '@ai-sdk/openai-compatible';
	}
	return undefined;
}

/** Map a Google Vertex model name (or catalog SDK) to its underlying provider key. */
export function getGoogleVertexUnderlyingProvider(model: string, sdk?: string): string {
	switch (resolveGoogleVertexSdk(model, sdk)) {
		case '@ai-sdk/google-vertex':
			return 'google';
		case '@ai-sdk/google-vertex/anthropic':
			return 'google-vertex-anthropic';
		case '@ai-sdk/mistral':
			return 'mistral';
		default:
			return 'google-vertex';
	}
}

export function isGoogleVertexAnthropicModel(modelId: string): boolean {
	const { provider, model } = splitModelId(modelId);
	return (
		provider === 'google-vertex' &&
		getGoogleVertexUnderlyingProvider(model) === 'google-vertex-anthropic'
	);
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

/** Claude 3.5 and earlier take no extended thinking, and Bedrock caches no prompt for most of them. */
const LEGACY_CLAUDE_MODEL = /claude-(?:instant|v?2|3-(?:5-)?(?:haiku|sonnet|opus))(?=[-.:]|$)/;

/**
 * Claude 3.7 or later on Amazon Bedrock. The model can be a model ID, a
 * cross-region inference profile such as `us.anthropic.claude-…`, or an ARN
 * that contains one of these. An application inference profile ARN does not
 * name its model, so it does not match.
 */
export function isAwsBedrockAnthropicModel(modelId: string): boolean {
	const { provider, model } = splitModelId(modelId);
	return (
		provider === 'aws-bedrock' &&
		/(?:^|[./])anthropic\.claude-/.test(model) &&
		!LEGACY_CLAUDE_MODEL.test(model)
	);
}

/**
 * Claude on Bedrock's Converse API. PDFs stay off: Converse takes at most five
 * documents of 4.5 MB each in one request, so a PDF in the history could make
 * later turns fail.
 */
const AWS_BEDROCK_ANTHROPIC_CAPABILITIES: ProviderCapabilities = {
	thinking: 'budgetTokens',
	promptCaching: true,
	webSearch: false,
	providerTools: [],
	attachments: { image: true, pdf: false, audio: false },
};

/**
 * A Claude deployment on Microsoft Foundry, on the Anthropic Messages API. PDFs stay off,
 * because n8n does not test PDF input on Foundry.
 */
const AZURE_FOUNDRY_ANTHROPIC_CAPABILITIES: ProviderCapabilities = {
	thinking: 'budgetTokens',
	promptCaching: 'ttl',
	webSearch: false,
	providerTools: [],
	attachments: { image: true, pdf: false, audio: false },
};

export function isRoutedAnthropicModel(modelId: string): boolean {
	return (
		isGoogleVertexAnthropicModel(modelId) ||
		isOpenRouterAnthropicModel(modelId) ||
		isAzureFoundryAnthropicModel(modelId)
	);
}

function getOwnProviderCapabilities(provider: string): ProviderCapabilities | undefined {
	return Object.hasOwn(PROVIDER_CAPABILITIES, provider)
		? PROVIDER_CAPABILITIES[provider]
		: undefined;
}

function lookupCapabilityProfile(
	providerOrModelId: string | undefined,
): ProviderCapabilities | undefined {
	if (!providerOrModelId) return undefined;
	const slashIndex = providerOrModelId.indexOf('/');
	if (slashIndex === -1) {
		const provider = providerOrModelId.split('.')[0];
		return provider ? getOwnProviderCapabilities(provider) : undefined;
	}
	const { provider: rawProvider, model } = splitModelId(providerOrModelId);
	if (!rawProvider) return undefined;
	// A pre-built AI SDK model reports `<provider>.<api>`, for example `anthropic.messages`.
	const provider = rawProvider.split('.')[0] || rawProvider;

	if (provider === 'google-vertex') {
		// Codestral models are text-only, so do not inherit Mistral image attachments.
		if (model.startsWith('codestral-')) return undefined;
		const underlying = getGoogleVertexUnderlyingProvider(model);
		return underlying !== 'google-vertex' ? getOwnProviderCapabilities(underlying) : undefined;
	}

	// Other Bedrock model families keep the conservative defaults.
	if (provider === 'aws-bedrock') {
		return isAwsBedrockAnthropicModel(providerOrModelId)
			? AWS_BEDROCK_ANTHROPIC_CAPABILITIES
			: undefined;
	}

	// Other Foundry deployments keep the conservative defaults, because the name does not say what they can do.
	if (isAzureFoundryAnthropicModel(providerOrModelId)) return AZURE_FOUNDRY_ANTHROPIC_CAPABILITIES;

	return getOwnProviderCapabilities(provider);
}

/**
 * Resolve the static capabilities for a `provider/model` ID or bare provider name.
 * Multi-vendor gateways resolve by model family when recognized and fall back to
 * conservative defaults otherwise.
 */
export function resolveModelCapabilities(
	providerOrModelId: string | undefined,
): ProviderCapabilities {
	const base = lookupCapabilityProfile(providerOrModelId) ?? DEFAULT_PROVIDER_CAPABILITIES;
	if (providerOrModelId && isRoutedAnthropicModel(providerOrModelId)) {
		return { ...base, promptCaching: 'ttl' };
	}
	return base;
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
