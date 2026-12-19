import type { ProviderOptions } from '@ai-sdk/provider-utils';
import {
	getModelPromptCachingCapability,
	getProviderPrefix,
	isAzureFoundryAnthropicModel,
	isGoogleVertexAnthropicModel,
	splitModelId,
} from '@n8n/ai-utilities/agent-config';
import { isAwsBedrockAnthropicModel } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import type { ModelMessage, SystemModelMessage, ToolSet } from 'ai';
import { createHash } from 'crypto';

import type { PromptCachingConfig } from '../../types/sdk/agent';

/** Anthropic hard-errors past this many `cacheControl` breakpoints in one request. */
const MAX_ANTHROPIC_CACHE_BREAKPOINTS = 4;

/** Shallow-merge provider-specific keys across provider option objects. Later objects win per key. */
export function mergeProviderOptions(
	...options: Array<ProviderOptions | undefined>
): ProviderOptions | undefined {
	const defined = options.filter((o): o is ProviderOptions => o !== undefined);
	if (defined.length === 0) return undefined;

	const merged: ProviderOptions = {};
	for (const opts of defined) {
		for (const [provider, providerOpts] of Object.entries(opts)) {
			merged[provider] = { ...merged[provider], ...providerOpts };
		}
	}
	return merged;
}

/** Resolve the effective Anthropic cache TTL from config. Defaults to `'1h'`. */
function getAnthropicCacheTtl(config: PromptCachingConfig | undefined): '5m' | '1h' {
	const anthropicConfig = config?.anthropic;
	return anthropicConfig && anthropicConfig.ttl ? anthropicConfig.ttl : '1h';
}

/**
 * TTL to use for cache-write cost scaling: only defined when the model is
 * Anthropic and prompt caching is enabled for it. Manual caller markers
 * (without `.promptCaching()`) default to Anthropic's 5m write premium.
 */
export function getEffectiveAnthropicCacheTtl(
	config: PromptCachingConfig | undefined,
	modelId: string,
): '5m' | '1h' | undefined {
	if (
		getModelPromptCachingCapability(modelId) !== 'ttl' ||
		!isEnabledForProvider(config, 'anthropic')
	) {
		return undefined;
	}
	return getAnthropicCacheTtl(config);
}

function isEnabledForProvider(
	config: PromptCachingConfig | undefined,
	provider: 'anthropic' | 'openai',
): boolean {
	if (!config || config.enabled === false) return false;
	return config[provider] !== false;
}

/** Providers that speak the Anthropic Messages API (including Vertex Claude). */
export function isAnthropicMessagesProvider(modelId: string): boolean {
	const provider = getProviderPrefix(modelId);
	return (
		provider === 'anthropic' ||
		provider === 'google-vertex-anthropic' ||
		isGoogleVertexAnthropicModel(modelId) ||
		isAzureFoundryAnthropicModel(modelId)
	);
}

/** Claude models that take Anthropic cache markers. Bedrock gets them as cache points. */
function usesAnthropicCacheMarkers(modelId: string): boolean {
	return isAnthropicMessagesProvider(modelId) || isAwsBedrockAnthropicModel(modelId);
}

/**
 * Deterministic, non-reversible per-agent-version OpenAI `promptCacheKey`.
 * Hashes the agent name, model id, and base instructions together so the key
 * stays stable across runs but changes when any of them change. Never embeds
 * raw agent names, instructions, user input, thread ids, or tenant/user
 * identifiers. Fixed at 64 characters (OpenAI's max) regardless of agent name
 * length.
 */
function createOpenAIPromptCacheKey(input: {
	agentName: string;
	modelId: string;
	instructions: string;
}): string {
	const hash = createHash('sha256')
		.update(`${input.agentName}\n${input.modelId}\n${input.instructions}`)
		.digest('hex')
		.slice(0, 58);
	// Provider-neutral namespace — this is a generic SDK, not an n8n-only surface.
	return `agent:${hash}`;
}

/** `{ anthropic: { cacheControl: { type: 'ephemeral', ttl } } }` using the configured TTL. */
function buildAnthropicCacheControl(config: PromptCachingConfig | undefined): ProviderOptions {
	return {
		anthropic: { cacheControl: { type: 'ephemeral', ttl: getAnthropicCacheTtl(config) } },
	};
}

/** True when `providerOptions` carries an Anthropic cache marker. */
export function hasAnthropicCacheControl(providerOptions: ProviderOptions | undefined): boolean {
	const anthropic = providerOptions?.anthropic;
	return isRecord(anthropic) && isRecord(anthropic.cacheControl ?? anthropic.cache_control);
}

export function isAnthropicToolDeferred(tool: ToolSet[string]): boolean {
	return tool.providerOptions?.anthropic?.deferLoading === true;
}

/**
 * True when `message` already carries an Anthropic `cacheControl` marker at the
 * position the runtime conversation-history breakpoint would occupy — message-level
 * (which the AI SDK applies to the last content part) or directly on the last
 * content part. Adding our marker there creates no new breakpoint, so it must not
 * be counted against the 4-breakpoint budget, and the caller's marker is left intact.
 */
function lastContentPartHasAnthropicCacheControl(message: ModelMessage): boolean {
	if (hasAnthropicCacheControl(message.providerOptions)) return true;
	if (!Array.isArray(message.content)) return false;
	const lastPart = message.content.at(-1);
	const lastPartProviderOptions =
		lastPart && 'providerOptions' in lastPart ? lastPart.providerOptions : undefined;
	return hasAnthropicCacheControl(lastPartProviderOptions);
}

/**
 * Count Anthropic `cacheControl` breakpoints already present across the system
 * message(s), tool definitions, and conversation messages (message-level and
 * per-content-part) — used to stay within Anthropic's 4-breakpoint limit before
 * adding any runtime-generated breakpoints.
 */
function countAnthropicBreakpoints(
	system: SystemModelMessage | SystemModelMessage[],
	aiTools: ToolSet,
	messages: ModelMessage[],
): number {
	let count = 0;
	const systemMessages = Array.isArray(system) ? system : [system];
	for (const msg of systemMessages) {
		if (hasAnthropicCacheControl(msg.providerOptions)) count++;
	}
	for (const tool of Object.values(aiTools)) {
		if (hasAnthropicCacheControl(tool.providerOptions)) count++;
	}
	for (const msg of messages) {
		if (hasAnthropicCacheControl(msg.providerOptions)) count++;
		if (!Array.isArray(msg.content)) continue;
		for (const part of msg.content) {
			const partProviderOptions = 'providerOptions' in part ? part.providerOptions : undefined;
			if (hasAnthropicCacheControl(partProviderOptions)) count++;
		}
	}
	return count;
}

/** Anthropic instruction-level cache breakpoint. Undefined for non-Anthropic models or when disabled. */
export function buildInstructionPromptCacheOptions(
	config: PromptCachingConfig | undefined,
	modelId: string,
): ProviderOptions | undefined {
	if (!usesAnthropicCacheMarkers(modelId) || !isEnabledForProvider(config, 'anthropic')) {
		return undefined;
	}

	return buildAnthropicCacheControl(config);
}

const HOUR_MS = 60 * 60_000;

/**
 * OpenAI keeps a cache entry for at least 30 minutes by default on GPT-5.6 and later
 * (`prompt_cache_options.ttl`). It may keep it longer.
 */
const OPENAI_DEFAULT_MIN_CACHE_MS = 30 * 60_000;

/**
 * GPT-6 and later do not accept `promptCacheRetention`: the AI SDK drops it and logs
 * a warning on every call, even when the config sets it. Unknown model names keep the
 * retention.
 */
function supportsPromptCacheRetention(modelId: string): boolean {
	const version = /^gpt-(\d+)/.exec(splitModelId(modelId).model);
	return !version || Number(version[1]) < 6;
}

/**
 * How long the provider keeps a prompt cache warm for this model. Anthropic uses
 * the configured TTL. OpenAI uses its retention, 24 hours by default. GPT-6 and later
 * take no retention, so assume the 30 minute minimum lifetime that OpenAI documents
 * for them. A Bedrock cache point lives five minutes. Other providers cache on their own
 * terms, so assume one hour.
 */
export function getPromptCacheRetentionMs(
	config: PromptCachingConfig | undefined,
	modelId: string,
): number {
	const anthropicTtl = getEffectiveAnthropicCacheTtl(config, modelId);
	if (anthropicTtl) return anthropicTtl === '5m' ? 5 * 60_000 : HOUR_MS;
	if (isAwsBedrockAnthropicModel(modelId) && isEnabledForProvider(config, 'anthropic')) {
		return 5 * 60_000;
	}
	if (getProviderPrefix(modelId) === 'openai' && isEnabledForProvider(config, 'openai')) {
		const openaiConfig = typeof config?.openai === 'object' ? config.openai : undefined;
		// The retention is never sent to these models, so a configured one does not apply either.
		if (!supportsPromptCacheRetention(modelId)) return OPENAI_DEFAULT_MIN_CACHE_MS;
		const retention = openaiConfig?.promptCacheRetention ?? '24h';
		return retention === '24h' ? 24 * HOUR_MS : HOUR_MS;
	}
	return HOUR_MS;
}

/** OpenAI call-level cache options (routing key + retention, where the model takes one). Undefined for non-OpenAI models or when disabled. */
export function buildCallPromptCacheOptions(
	config: PromptCachingConfig | undefined,
	modelId: string,
	context: { agentName: string; instructions: string },
): ProviderOptions | undefined {
	if (getProviderPrefix(modelId) !== 'openai' || !isEnabledForProvider(config, 'openai')) {
		return undefined;
	}

	const openaiConfig = typeof config?.openai === 'object' ? config.openai : undefined;
	// Models that reject the retention get none, even when the config sets one.
	const retention = supportsPromptCacheRetention(modelId)
		? (openaiConfig?.promptCacheRetention ?? '24h')
		: undefined;
	return {
		openai: {
			promptCacheKey:
				openaiConfig?.promptCacheKey ?? createOpenAIPromptCacheKey({ ...context, modelId }),
			...(retention ? { promptCacheRetention: retention } : {}),
		},
	};
}

/**
 * Anthropic-only, opt-in runtime cache breakpoints layered on top of the static
 * instruction breakpoint:
 *  - a moving breakpoint on the last message, so agentic tool loops and
 *    multi-turn conversations read the cached prefix instead of reprocessing
 *    the whole transcript every call;
 *  - a breakpoint on `staticToolCacheName` (when the tool set is fully static),
 *    so a large stable tool block stays cached independently of the
 *    conversation prefix.
 *
 * Anthropic's `cacheControl` marker applies to the *last content part* of a
 * message, whether set directly on that part or (as done here) on the message
 * itself — the AI SDK's Anthropic converter falls back to message-level
 * `providerOptions` for the last part of system/user/assistant/tool messages.
 *
 * Both breakpoints are added only while the running total of Anthropic
 * `cacheControl` markers stays within the 4-breakpoint limit, so pre-existing
 * caller breakpoints (via `.instructions()` / `Tool.providerOptions()`) are
 * never pushed over the limit and always take priority. No-op for non-Anthropic
 * models or when prompt caching is disabled.
 */
export function applyRuntimeCacheBreakpoints(params: {
	system: SystemModelMessage | SystemModelMessage[];
	messages: ModelMessage[];
	aiTools: ToolSet;
	promptCaching: PromptCachingConfig | undefined;
	modelId: string;
	staticToolCacheName: string | undefined;
}): { messages: ModelMessage[]; aiTools: ToolSet } {
	const { system, messages, aiTools, promptCaching, modelId, staticToolCacheName } = params;
	if (!usesAnthropicCacheMarkers(modelId) || !isEnabledForProvider(promptCaching, 'anthropic')) {
		return { messages, aiTools };
	}

	let used = countAnthropicBreakpoints(system, aiTools, messages);
	const cacheControl = buildAnthropicCacheControl(promptCaching);

	let nextMessages = messages;
	if (messages.length > 0 && used < MAX_ANTHROPIC_CACHE_BREAKPOINTS) {
		const lastIndex = messages.length - 1;
		const lastMessage = messages[lastIndex];
		// Skip when the last message is already marked where ours would land: it
		// already anchors the conversation prefix and is counted in `used`, so
		// re-marking would double-count the budget (wrongly suppressing the tool
		// breakpoint below) and evict the caller's marker.
		if (!lastContentPartHasAnthropicCacheControl(lastMessage)) {
			nextMessages = [...messages];
			nextMessages[lastIndex] = {
				...lastMessage,
				providerOptions: mergeProviderOptions(lastMessage.providerOptions, cacheControl),
			};
			used++;
		}
	}

	let nextTools = aiTools;
	if (staticToolCacheName && used < MAX_ANTHROPIC_CACHE_BREAKPOINTS) {
		const staticTool = aiTools[staticToolCacheName];
		// A caller marker on the static tool already anchors this breakpoint (and
		// is counted in `used`); re-marking would evict the caller's cacheControl.
		if (
			staticTool &&
			!isAnthropicToolDeferred(staticTool) &&
			!hasAnthropicCacheControl(staticTool.providerOptions)
		) {
			nextTools = {
				...aiTools,
				[staticToolCacheName]: {
					...staticTool,
					providerOptions: mergeProviderOptions(staticTool.providerOptions, cacheControl),
				},
			};
		}
	}

	return { messages: nextMessages, aiTools: nextTools };
}

/**
 * Moves a call-level Anthropic `cacheControl` onto the last user or tool message.
 * The call-level form is a request-level field that caches up to the last block.
 * A marker on that block does the same, and some gateways forward block-level
 * markers only.
 */
export function moveCallCacheControlToLastMessage(params: {
	system: SystemModelMessage | SystemModelMessage[];
	messages: ModelMessage[];
	aiTools: ToolSet;
	providerOptions: ProviderOptions | undefined;
	modelId: string;
}): { messages: ModelMessage[]; providerOptions: ProviderOptions | undefined } {
	const { system, messages, aiTools, providerOptions, modelId } = params;
	const { cacheControl, ...callOptions } = providerOptions?.anthropic ?? {};
	const lastMessage = messages.at(-1);
	if (
		!usesAnthropicCacheMarkers(modelId) ||
		!isRecord(cacheControl) ||
		(lastMessage?.role !== 'user' && lastMessage?.role !== 'tool')
	) {
		return { messages, providerOptions };
	}

	// The request-level field is one more breakpoint, so drop it even when no marker is added.
	const nextProviderOptions = { ...providerOptions, anthropic: callOptions };
	if (
		lastContentPartHasAnthropicCacheControl(lastMessage) ||
		countAnthropicBreakpoints(system, aiTools, messages) >= MAX_ANTHROPIC_CACHE_BREAKPOINTS
	) {
		return { messages, providerOptions: nextProviderOptions };
	}

	const marked = {
		...lastMessage,
		providerOptions: mergeProviderOptions(lastMessage.providerOptions, {
			anthropic: { cacheControl },
		}),
	};
	return { messages: [...messages.slice(0, -1), marked], providerOptions: nextProviderOptions };
}

/** No TTL: Bedrock's 5-minute default works on every Claude model that caches, 1 hour on some only. */
const BEDROCK_CACHE_POINT: ProviderOptions = { amazonBedrock: { cachePoint: { type: 'default' } } };

function withBedrockCachePoint<T extends { providerOptions?: ProviderOptions }>(item: T): T {
	if (!hasAnthropicCacheControl(item.providerOptions)) return item;
	return {
		...item,
		providerOptions: mergeProviderOptions(item.providerOptions, BEDROCK_CACHE_POINT),
	};
}

type MessagePart = Exclude<ModelMessage['content'], string>[number];

function partWithBedrockCachePoint<T extends MessagePart>(part: T): T {
	if (!('providerOptions' in part) || !hasAnthropicCacheControl(part.providerOptions)) return part;
	return {
		...part,
		providerOptions: mergeProviderOptions(part.providerOptions, BEDROCK_CACHE_POINT),
	};
}

/** A marker can be on the message or on one of its content parts. Each role has its own part types. */
function withBedrockCachePoints(message: ModelMessage): ModelMessage {
	const marked = withBedrockCachePoint(message);
	if (marked.role === 'system' || typeof marked.content === 'string') return marked;
	if (marked.role === 'user') {
		return { ...marked, content: marked.content.map(partWithBedrockCachePoint) };
	}
	if (marked.role === 'assistant') {
		return { ...marked, content: marked.content.map(partWithBedrockCachePoint) };
	}
	return { ...marked, content: marked.content.map(partWithBedrockCachePoint) };
}

/**
 * Claude on Bedrock ignores Anthropic markers and caches at cache points. Add a
 * cache point to each system message, message and content part that has a
 * marker, so the breakpoints and their budget stay the same. The SDK sends no
 * cache point on a tool, so a tool marker has no effect.
 */
export function applyBedrockCachePoints(params: {
	system: SystemModelMessage | SystemModelMessage[];
	messages: ModelMessage[];
	modelId: string;
}): { system: SystemModelMessage | SystemModelMessage[]; messages: ModelMessage[] } {
	const { system, messages, modelId } = params;
	if (!isAwsBedrockAnthropicModel(modelId)) return { system, messages };
	return {
		system: Array.isArray(system)
			? system.map(withBedrockCachePoint)
			: withBedrockCachePoint(system),
		messages: messages.map(withBedrockCachePoints),
	};
}
