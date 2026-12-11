import { getGoogleVertexUnderlyingProvider, splitModelId } from '@n8n/ai-utilities/agent-config';
import { isAwsBedrockAnthropicModel } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import type { ProviderId } from './provider-credentials';
import type {
	AnthropicThinkingConfig,
	GoogleThinkingConfig,
	JSONObject,
	ModelConfig,
	OpenAIReasoningEffort,
	OpenAIThinkingConfig,
	ThinkingConfig,
	XaiThinkingConfig,
} from '../../types';
import { getModelIdString } from '../../utils/model';

export interface ProviderQuirks {
	/**
	 * Namespace used in AI SDK `providerOptions` / `providerMetadata`.
	 * Defaults to the registry key. Vertex Anthropic still speaks the Anthropic
	 * Messages wire format, so its quirks emit under `anthropic`.
	 */
	providerOptionsNamespace?: string;
	/** providerMetadata keys on reasoning parts that must be copied to providerOptions and survive replay. */
	reasoningReplayKeys?: string[];
	/** Provider merges adjacent assistant messages into one; replayable reasoning may only survive on the last of them. */
	mergesAdjacentAssistantMessages?: boolean;
	/**
	 * Provider replays reasoning from the part's text itself, with no
	 * providerMetadata involved — keep reasoning blocks that carry no replayable
	 * metadata on the current tool chain (after the last user message). Older
	 * turns still drop them.
	 */
	replayReasoningText?: boolean;
	/**
	 * Replay tool-call IDs exactly as the provider returned them. Otherwise the
	 * runtime replaces IDs outside `[A-Za-z0-9_-]` with a hash, because Anthropic
	 * rejects them.
	 */
	keepsToolCallIds?: boolean;
	/** Defaults merged under this provider's namespace into every tool's providerOptions (explicit tool values win). */
	toolProviderOptionDefaults?: JSONObject;
	/** Provider defaults to strict JSON Schema validation for structured output; relax for raw user schemas. */
	relaxStrictJsonSchemaForRawOutput?: boolean;
	/** Translate the agent's thinking config into this provider's providerOptions namespace. */
	thinkingToProviderOptions?: (
		thinking: ThinkingConfig,
		modelId: string,
		endpoint: ThinkingEndpoint,
	) => Record<string, Record<string, unknown>>;
	/** Default providerOptions for background side calls (observation, reflection, consolidation, titles). */
	backgroundCallProviderOptions?: (modelId: string) => Record<string, JSONObject> | undefined;
}

/** Where the model's requests go, for options that only the provider's own API accepts. */
export interface ThinkingEndpoint {
	/** The model calls the provider's own API, not a proxy, gateway, or custom base URL. */
	isOfficialApi: boolean;
}

/**
 * Shared Anthropic Messages thinking mapping (also used by Vertex Anthropic).
 * `blockBinding` applies to the adaptive shape only: the budget shape does not accept it.
 */
function anthropicThinkingToProviderOptions(
	thinking: ThinkingConfig,
	modelId: string,
	blockBinding?: { prefixMismatchBehavior: 'drop_block' },
): { anthropic: { thinking: Record<string, unknown>; effort?: string } } {
	const cfg = thinking as AnthropicThinkingConfig;
	const adaptive = cfg.mode === 'adaptive' ? cfg : undefined;
	if (anthropicUsesAdaptiveThinking(modelId)) {
		return {
			anthropic: {
				thinking: {
					type: 'adaptive',
					display: adaptive?.display ?? 'summarized',
					...(blockBinding !== undefined ? { blockBinding } : {}),
				},
				effort: adaptive?.effort ?? 'medium',
			},
		};
	}
	const budgetTokens = cfg.mode === 'adaptive' ? undefined : cfg.budgetTokens;
	const effort = cfg.mode === 'adaptive' ? undefined : cfg.effort;
	return {
		anthropic: {
			thinking: { type: 'enabled', budgetTokens: budgetTokens ?? 10000 },
			...(effort !== undefined ? { effort } : {}),
		},
	};
}

/**
 * Claude 5+ model ids (family name, then major version 5 or later). These models
 * think by default. Custom aliases such as `claude-team-memory` do not match,
 * because the model they serve may not accept `effort`.
 */
const ANTHROPIC_DEFAULT_THINKING = /claude-[a-z]+-(?:[5-9]|\d{2})/;

/**
 * Shared Anthropic Messages background-call effort cap (also used by Vertex Anthropic).
 * Sending only `effort: 'low'` lowers the default thinking depth without turning thinking on.
 */
function anthropicBackgroundCallProviderOptions(
	modelId: string,
): Record<string, JSONObject> | undefined {
	if (!ANTHROPIC_DEFAULT_THINKING.test(modelId)) return undefined;
	return { anthropic: { effort: 'low' } };
}

/** Anthropic model families that take the adaptive thinking API. */
const ANTHROPIC_ADAPTIVE_THINKING = /claude-(?:opus-(?:5|4-6|4-7|4-8)|sonnet-(?:5|4-6)|fable-5)/;
/** Anthropic model families that predate it and still take a fixed token budget. */
const ANTHROPIC_BUDGET_THINKING = /claude-(?:sonnet-4-|opus-4-|haiku-4-5|3|instant|v?2)/;

/**
 * Whether a model wants `thinking: { type: 'adaptive' }` rather than a fixed
 * budget. Mirrors the AI SDK's own classification, including its fallback of
 * treating an unrecognised `claude-` model as adaptive, so we never send a
 * thinking shape the provider it built the request for would reject.
 */
function anthropicUsesAdaptiveThinking(modelId: string): boolean {
	if (ANTHROPIC_ADAPTIVE_THINKING.test(modelId)) return true;
	if (ANTHROPIC_BUDGET_THINKING.test(modelId)) return false;
	return modelId.includes('claude-');
}

/**
 * Claude on Bedrock takes the same thinking shapes as the Anthropic API, in
 * `reasoningConfig`. Other Bedrock model families get no thinking options.
 */
function bedrockThinkingToProviderOptions(
	thinking: ThinkingConfig,
	modelId: string,
): Record<string, Record<string, unknown>> {
	if (!isAwsBedrockAnthropicModel(modelId)) return {};
	const { thinking: reasoningConfig, effort } = anthropicThinkingToProviderOptions(
		thinking,
		modelId,
	).anthropic;
	return { amazonBedrock: { reasoningConfig: { ...reasoningConfig, maxReasoningEffort: effort } } };
}

/** Map effort to top-level `reasoningEffort` (OpenAI-compatible chat). */
function reasoningEffortQuirk(
	provider: ProviderId,
	defaultEffort?: OpenAIReasoningEffort,
): ProviderQuirks {
	return {
		thinkingToProviderOptions: (thinking) => {
			const cfg = thinking as OpenAIThinkingConfig;
			const reasoningEffort = cfg.reasoningEffort ?? defaultEffort;
			if (reasoningEffort === undefined) return {};
			return { [provider]: { reasoningEffort } };
		},
	};
}

/**
 * Declarative registry of provider-specific behavior the AI SDK doesn't
 * normalize away. Each entry documents why the quirk exists and its upstream
 * status, so it reads as a removable shim rather than a mystery branch.
 */
export const PROVIDER_QUIRKS: Partial<Record<ProviderId, ProviderQuirks>> = {
	anthropic: {
		// QUIRK(anthropic): Anthropic replays thinking blocks via a `signature`
		// (or `redactedData` when the block was redacted), but the AI SDK only
		// exposes them in providerMetadata, not providerOptions. Shim until the
		// provider copies them itself on replay.
		reasoningReplayKeys: ['signature', 'redactedData'],
		// QUIRK(anthropic): the provider merges adjacent assistant messages into
		// one API message. Thinking blocks are only valid inside the response
		// that produced them, so a merged message with signed reasoning from two
		// responses is rejected with "thinking blocks ... cannot be modified".
		mergesAdjacentAssistantMessages: true,
		// QUIRK(anthropic): defaults every function tool to eager_input_streaming,
		// which forwards the model's raw argument tokens without server-side JSON
		// validation — malformed inputs (e.g. unquoted string values) then reach
		// the runtime and burn a model retry. Opt out so Anthropic buffers and
		// validates tool arguments before emitting them; tools can still
		// explicitly re-enable it via their own providerOptions.
		toolProviderOptionDefaults: { eagerInputStreaming: false },
		// QUIRK(anthropic): the two thinking APIs are mutually exclusive — an
		// adaptive model rejects `type: 'enabled'` and vice versa — so the model
		// decides the shape and the config only fills in its details.
		// QUIRK(anthropic): Anthropic binds signed thinking to the content before
		// it. The runtime rewrites that content on purpose (mid-run observation,
		// deferred tool and skill instructions), so ask Anthropic to drop stale
		// thinking blocks instead of rejecting the request. Only Anthropic's own
		// API accepts `block_binding`: proxies that forward to Vertex reject it.
		thinkingToProviderOptions: (thinking, modelId, { isOfficialApi }) =>
			anthropicThinkingToProviderOptions(
				thinking,
				modelId,
				isOfficialApi ? { prefixMismatchBehavior: 'drop_block' } : undefined,
			),
		backgroundCallProviderOptions: anthropicBackgroundCallProviderOptions,
	},
	// Vertex Claude uses AnthropicLanguageModel under the hood — providerOptions
	// stay under the `anthropic` namespace even though the model id prefix differs.
	'google-vertex-anthropic': {
		providerOptionsNamespace: 'anthropic',
		toolProviderOptionDefaults: { eagerInputStreaming: false },
		thinkingToProviderOptions: (thinking, modelId) =>
			anthropicThinkingToProviderOptions(thinking, modelId),
		backgroundCallProviderOptions: anthropicBackgroundCallProviderOptions,
	},
	'aws-bedrock': {
		providerOptionsNamespace: 'amazonBedrock',
		// QUIRK(aws-bedrock): Converse also merges adjacent assistant messages, so
		// signed Claude reasoning has the same limit as on Anthropic (see above).
		mergesAdjacentAssistantMessages: true,
		thinkingToProviderOptions: (thinking, modelId) =>
			bedrockThinkingToProviderOptions(thinking, modelId),
	},
	openai: {
		// QUIRK(openai): OpenAI-compatible gateways can store data in the
		// tool-call ID and read it back on the next request. LiteLLM stores
		// Gemini's thought signature there in standard base64, so a changed ID
		// makes Gemini reject the request.
		keepsToolCallIds: true,
		// QUIRK(openai): the Responses API pairs each function_call item with a
		// reasoning item; dropping the reasoning part from history makes the next
		// request fail with "function_call was provided without its required
		// 'reasoning' item" — regression fixed 2026-07-02.
		reasoningReplayKeys: ['itemId', 'reasoningEncryptedContent'],
		// QUIRK(openai): defaults to strict JSON Schema validation, which rejects
		// hand-written schemas that don't list every property in `required` or use
		// keywords it doesn't allow. See relaxStrictJsonSchemaIfNeeded's docstring
		// in runtime-context.ts for the full rationale.
		relaxStrictJsonSchemaForRawOutput: true,
		thinkingToProviderOptions: (thinking) => {
			const cfg = thinking as OpenAIThinkingConfig;
			return {
				openai: {
					reasoningEffort: cfg.reasoningEffort ?? 'medium',
					reasoningSummary: null,
				},
			};
		},
	},
	groq: {
		// QUIRK(groq): same strict-schema default as OpenAI (Groq's API follows
		// the OpenAI-compatible spec). See relaxStrictJsonSchemaIfNeeded's
		// docstring in runtime-context.ts for the full rationale.
		relaxStrictJsonSchemaForRawOutput: true,
	},
	google: {
		// Gemini's `thoughtSignature` on tool-call parts is preserved generically
		// by toAiContent's providerMetadata passthrough (messages.ts) — no
		// reasoningReplayKeys entry needed here.
		thinkingToProviderOptions: (thinking) => {
			const cfg = thinking as GoogleThinkingConfig;
			return {
				google: {
					thinkingConfig: {
						...(cfg.thinkingBudget !== undefined && { thinkingBudget: cfg.thinkingBudget }),
						...(cfg.thinkingLevel !== undefined && { thinkingLevel: cfg.thinkingLevel }),
					},
				},
			};
		},
	},
	xai: {
		thinkingToProviderOptions: (thinking) => {
			const cfg = thinking as XaiThinkingConfig;
			return { xai: { reasoningEffort: cfg.reasoningEffort ?? 'high' } };
		},
	},
	// custom/*: only forward an explicit effort — no provider-level default.
	custom: {
		...reasoningEffortQuirk('custom'),
		// QUIRK(custom): OpenAI-compatible vendors return chain-of-thought as
		// `reasoning_content` and expect it back within a tool-call chain
		// (DeepSeek's thinking mode rejects the request without it).
		// @ai-sdk/openai-compatible re-emits `reasoning_content` from replayed
		// reasoning parts on its own, but attaches no providerMetadata to them, so
		// the runtime keeps the parts by text alone, on the current tool chain only.
		replayReasoningText: true,
		// QUIRK(custom): same as openai, see keepsToolCallIds there.
		keepsToolCallIds: true,
	},
	moonshotai: reasoningEffortQuirk('moonshotai'),
	ollama: reasoningEffortQuirk('ollama'),
};

export function getProviderQuirks(providerId: string): ProviderQuirks {
	return PROVIDER_QUIRKS[providerId as ProviderId] ?? {};
}

/** Resolve the quirks entry for a model, unwrapping Google Vertex to its underlying API. */
export function getModelProviderQuirks(model: ModelConfig): ProviderQuirks {
	const { provider, model: modelName } = splitModelId(getModelIdString(model));
	const sdk =
		typeof model === 'object' && 'sdk' in model && typeof model.sdk === 'string'
			? model.sdk
			: undefined;
	// `googleVertex` is the AI SDK provider prefix of a pre-built Vertex model.
	const quirksProvider =
		provider === 'google-vertex' || provider === 'googleVertex'
			? getGoogleVertexUnderlyingProvider(modelName, sdk)
			: provider;
	return getProviderQuirks(quirksProvider);
}

/**
 * Default completion-token cap for reasoning-heavy models whose providers
 * otherwise apply a much lower fallback.
 * Context windows are often 131072 shared input+output; requesting the full
 * window as max_tokens overflows once any prompt tokens are present.
 */
export const HIGH_REASONING_DEFAULT_MAX_OUTPUT_TOKENS = 65_536;

/**
 * Provider/model-specific default for AI SDK `maxOutputTokens`. Unknown models
 * otherwise fall back to a 4096 cap that reasoning-heavy agent turns can exhaust
 * before emitting text or tool calls.
 */
export function resolveDefaultMaxOutputTokens(modelId: string): number | undefined {
	const normalizedModelId = modelId.toLowerCase();
	if (normalizedModelId.includes('kimi-k3') || normalizedModelId.startsWith('minimax/')) {
		return HIGH_REASONING_DEFAULT_MAX_OUTPUT_TOKENS;
	}
	return undefined;
}

/** Anthropic rejects a fixed thinking budget below this value. */
const ANTHROPIC_MIN_THINKING_BUDGET = 1024;

/** Where a fixed thinking budget sits: Anthropic `thinking`, or `reasoningConfig` for Claude on Bedrock. */
const THINKING_BUDGET_FIELDS = [
	{ namespace: 'anthropic', key: 'thinking' },
	{ namespace: 'amazonBedrock', key: 'reasoningConfig' },
] as const;

/**
 * The Anthropic and Bedrock SDKs add a fixed thinking budget on top of `maxOutputTokens`.
 * Split the limit between the two, so that the request carries the limit itself.
 * The budget gets at most half of the limit, so the answer keeps the other half.
 * A limit too small for the minimum budget turns thinking off.
 */
export function fitThinkingBudgetIntoOutputLimit(
	limit: number,
	providerOptions: Record<string, Record<string, unknown>> | undefined,
): {
	maxOutputTokens: number;
	providerOptions: Record<string, Record<string, unknown>> | undefined;
} {
	for (const { namespace, key } of THINKING_BUDGET_FIELDS) {
		const { [key]: thinking, ...options } = providerOptions?.[namespace] ?? {};
		if (
			!isRecord(thinking) ||
			thinking.type !== 'enabled' ||
			typeof thinking.budgetTokens !== 'number'
		) {
			continue;
		}
		const budgetTokens = Math.min(thinking.budgetTokens, Math.floor(limit / 2));
		if (budgetTokens < ANTHROPIC_MIN_THINKING_BUDGET) {
			return {
				maxOutputTokens: limit,
				providerOptions: { ...providerOptions, [namespace]: options },
			};
		}
		return {
			maxOutputTokens: limit - budgetTokens,
			providerOptions: {
				...providerOptions,
				[namespace]: { ...options, [key]: { ...thinking, budgetTokens } },
			},
		};
	}
	return { maxOutputTokens: limit, providerOptions };
}

/** Resolve providerOptions for background LLM calls via the model's registered provider quirks. */
export function resolveBackgroundCallProviderOptions(
	model: ModelConfig,
): Record<string, JSONObject> | undefined {
	return getModelProviderQuirks(model).backgroundCallProviderOptions?.(getModelIdString(model));
}

/** Merge every registered tool providerOptions default under its provider namespace; explicit tool values win. */
export function applyToolProviderOptionDefaults(
	toolProviderOptions: Record<string, JSONObject> | undefined,
): Record<string, JSONObject> {
	const result = { ...toolProviderOptions };
	for (const [provider, quirks] of Object.entries(PROVIDER_QUIRKS)) {
		if (!quirks.toolProviderOptionDefaults) continue;
		const namespace = quirks.providerOptionsNamespace ?? provider;
		result[namespace] = { ...quirks.toolProviderOptionDefaults, ...result[namespace] };
	}
	return result;
}
