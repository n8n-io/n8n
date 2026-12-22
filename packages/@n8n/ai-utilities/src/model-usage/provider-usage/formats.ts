import { isRecord } from '@n8n/utils/is-record';

import type { ParsedUsage } from './types';

/** Reads the usage of one response body that it knows, or returns `undefined`. */
type UsageFormat = (body: Record<string, unknown>) => ParsedUsage | undefined;

/** What a format sets only when the response reports it. */
export const USAGE_DEFAULTS = {
	reasoningTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	cacheWriteLongTtlTokens: 0,
	estimated: false,
};

/** A token count. A missing, negative or non-number value counts as 0. */
const tokenCount = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0);

/** Whether a usage block has a count. A block without any count, such as `{}`, is no usage. */
const hasCount = (...values: unknown[]) => values.some((value) => typeof value === 'number');

export const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);

export const asRecord = (value: unknown) => (isRecord(value) ? value : {});

/** Anthropic counts cached input apart from `input_tokens`. Thinking is part of the output. */
const anthropicMessage: UsageFormat = (body) => {
	if (body.type !== 'message' || !isRecord(body.usage)) return undefined;
	const { usage } = body;
	if (!hasCount(usage.input_tokens, usage.output_tokens)) return undefined;
	const cacheRead = tokenCount(usage.cache_read_input_tokens);
	const cacheWrite = tokenCount(usage.cache_creation_input_tokens);
	return {
		...USAGE_DEFAULTS,
		provider: 'anthropic',
		model: asString(body.model),
		providerResponseId: asString(body.id),
		inputTokens: tokenCount(usage.input_tokens) + cacheRead + cacheWrite,
		outputTokens: tokenCount(usage.output_tokens),
		cacheReadTokens: cacheRead,
		cacheWriteTokens: cacheWrite,
		cacheWriteLongTtlTokens: tokenCount(asRecord(usage.cache_creation).ephemeral_1h_input_tokens),
	};
};

/**
 * OpenAI Chat Completions, also the format of most OpenAI-compatible providers. Some of them name
 * the cached input their own way: DeepSeek `prompt_cache_hit_tokens`, Moonshot `cached_tokens`.
 */
const openAiChat: UsageFormat = (body) => {
	if (!isRecord(body.usage) || typeof body.usage.prompt_tokens !== 'number') return undefined;
	const { usage } = body;
	const inputTokens = tokenCount(usage.prompt_tokens);
	const completionTokens = tokenCount(usage.completion_tokens);
	const reasoningTokens = tokenCount(asRecord(usage.completion_tokens_details).reasoning_tokens);
	// Some compatible servers (xAI Grok) count reasoning only in the details and the total, not in
	// `completion_tokens`. Reasoning is billed as output. Other parts of the total are not output.
	const reasoningOutsideCompletion =
		tokenCount(usage.total_tokens) >= inputTokens + completionTokens + reasoningTokens;
	return {
		...USAGE_DEFAULTS,
		provider: 'openai',
		model: asString(body.model),
		providerResponseId: asString(body.id),
		inputTokens,
		outputTokens: reasoningOutsideCompletion
			? completionTokens + reasoningTokens
			: Math.max(completionTokens, reasoningTokens),
		reasoningTokens,
		cacheReadTokens: tokenCount(
			asRecord(usage.prompt_tokens_details).cached_tokens ??
				usage.prompt_cache_hit_tokens ??
				usage.cached_tokens,
		),
	};
};

const openAiResponses: UsageFormat = (body) => {
	if (body.object !== 'response' || !isRecord(body.usage)) return undefined;
	const { usage } = body;
	if (typeof usage.input_tokens !== 'number') return undefined;
	return {
		...USAGE_DEFAULTS,
		provider: 'openai',
		model: asString(body.model),
		providerResponseId: asString(body.id),
		inputTokens: tokenCount(usage.input_tokens),
		outputTokens: tokenCount(usage.output_tokens),
		reasoningTokens: tokenCount(asRecord(usage.output_tokens_details).reasoning_tokens),
		cacheReadTokens: tokenCount(asRecord(usage.input_tokens_details).cached_tokens),
	};
};

/** Gemini counts thinking and the input of tool results apart from the other counts. */
const gemini: UsageFormat = (body) => {
	if (!isRecord(body.usageMetadata)) return undefined;
	const metadata = body.usageMetadata;
	if (!hasCount(metadata.promptTokenCount, metadata.candidatesTokenCount)) return undefined;
	const thoughts = tokenCount(metadata.thoughtsTokenCount);
	return {
		...USAGE_DEFAULTS,
		provider: 'google',
		model: asString(body.modelVersion),
		providerResponseId: asString(body.responseId),
		inputTokens:
			tokenCount(metadata.promptTokenCount) + tokenCount(metadata.toolUsePromptTokenCount),
		outputTokens: tokenCount(metadata.candidatesTokenCount) + thoughts,
		reasoningTokens: thoughts,
		cacheReadTokens: tokenCount(metadata.cachedContentTokenCount),
	};
};

/**
 * AWS Bedrock Converse, and InvokeModel of Amazon Nova models, which names its cache counts
 * `…TokenCount`. Like Anthropic, it counts cached input apart from `inputTokens`. The body names
 * no model: the request does.
 */
const bedrockConverse: UsageFormat = (body) => {
	if (!isRecord(body.usage) || typeof body.usage.inputTokens !== 'number') return undefined;
	const { usage } = body;
	const cacheRead = tokenCount(usage.cacheReadInputTokens ?? usage.cacheReadInputTokenCount);
	const cacheWrite = tokenCount(usage.cacheWriteInputTokens ?? usage.cacheWriteInputTokenCount);
	return {
		...USAGE_DEFAULTS,
		provider: 'aws-bedrock',
		inputTokens: tokenCount(usage.inputTokens) + cacheRead + cacheWrite,
		outputTokens: tokenCount(usage.outputTokens),
		cacheReadTokens: cacheRead,
		cacheWriteTokens: cacheWrite,
	};
};

/** AWS Bedrock InvokeModel of Meta Llama models. The body names no model: the request does. */
const bedrockLlama: UsageFormat = (body) => {
	if (typeof body.prompt_token_count !== 'number') return undefined;
	return {
		...USAGE_DEFAULTS,
		provider: 'aws-bedrock',
		inputTokens: tokenCount(body.prompt_token_count),
		outputTokens: tokenCount(body.generation_token_count),
	};
};

/** The last event of an AWS Bedrock InvokeModel stream carries the counts of the whole call. */
const bedrockInvocationMetrics: UsageFormat = (body) => {
	const metrics = body['amazon-bedrock-invocationMetrics'];
	if (!isRecord(metrics) || typeof metrics.inputTokenCount !== 'number') return undefined;
	const cacheRead = tokenCount(metrics.cacheReadInputTokenCount);
	const cacheWrite = tokenCount(metrics.cacheWriteInputTokenCount);
	return {
		...USAGE_DEFAULTS,
		provider: 'aws-bedrock',
		inputTokens: tokenCount(metrics.inputTokenCount) + cacheRead + cacheWrite,
		outputTokens: tokenCount(metrics.outputTokenCount),
		cacheReadTokens: cacheRead,
		cacheWriteTokens: cacheWrite,
	};
};

/** Alibaba Cloud DashScope, its own API. The OpenAI-compatible mode answers like OpenAI. */
const dashScope: UsageFormat = (body) => {
	if (typeof body.request_id !== 'string' || !isRecord(body.usage)) return undefined;
	const { usage } = body;
	if (typeof usage.input_tokens !== 'number') return undefined;
	return {
		...USAGE_DEFAULTS,
		provider: 'alibaba',
		providerResponseId: body.request_id,
		inputTokens: tokenCount(usage.input_tokens),
		outputTokens: tokenCount(usage.output_tokens),
		reasoningTokens: tokenCount(asRecord(usage.output_tokens_details).reasoning_tokens),
		cacheReadTokens: tokenCount(asRecord(usage.prompt_tokens_details).cached_tokens),
	};
};

/** Cohere v2 Chat. The billed units are what Cohere charges, which can differ from the tokens. */
const cohere: UsageFormat = (body) => {
	if (!isRecord(body.usage) || !isRecord(body.usage.billed_units)) return undefined;
	const billed = body.usage.billed_units;
	if (!hasCount(billed.input_tokens, billed.output_tokens)) return undefined;
	return {
		...USAGE_DEFAULTS,
		provider: 'cohere',
		providerResponseId: asString(body.id),
		inputTokens: tokenCount(billed.input_tokens),
		outputTokens: tokenCount(billed.output_tokens),
	};
};

/** Ollama, its own API: chat, generate and embed. */
const ollama: UsageFormat = (body) => {
	if (typeof body.prompt_eval_count !== 'number' && typeof body.eval_count !== 'number') {
		return undefined;
	}
	return {
		...USAGE_DEFAULTS,
		provider: 'ollama',
		model: asString(body.model),
		inputTokens: tokenCount(body.prompt_eval_count),
		outputTokens: tokenCount(body.eval_count),
	};
};

/** The response formats, in the order they are tried. Add a provider's format here. */
const USAGE_FORMATS: UsageFormat[] = [
	anthropicMessage,
	openAiChat,
	openAiResponses,
	gemini,
	bedrockConverse,
	bedrockLlama,
	bedrockInvocationMetrics,
	dashScope,
	cohere,
	ollama,
];

/** The usage of one response body or stream event, in the first format that knows it. */
export function usageOfBody(body: Record<string, unknown>) {
	for (const format of USAGE_FORMATS) {
		const usage = format(body);
		if (usage) return usage;
	}
	return undefined;
}

/**
 * The usage of a parsed JSON body. For a list, the last element with usage, as a Gemini stream
 * gives it when it is returned as one JSON array.
 */
export function usageOfJson(value: unknown): ParsedUsage | undefined {
	if (isRecord(value)) return usageOfBody(value);
	if (!Array.isArray(value)) return undefined;
	let found: ParsedUsage | undefined;
	for (const item of value) if (isRecord(item)) found = usageOfBody(item) ?? found;
	return found;
}
