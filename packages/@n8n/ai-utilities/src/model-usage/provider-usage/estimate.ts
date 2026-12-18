import { USAGE_DEFAULTS, asRecord, asString } from './formats';
import type { ParsedUsage, TokenCounter } from './types';

/** Without a token counter, a text counts one token for each 4 characters, the usual average. */
const CHARS_PER_TOKEN = 4;
export const countByLength: TokenCounter = (text) => Math.ceil(text.length / CHARS_PER_TOKEN);

/** OpenAI adds 3 tokens for each chat message, and 3 to start the answer. */
const TOKENS_PER_MESSAGE = 3;
const TOKENS_TO_START_ANSWER = 3;

/** The text of message content: a string, or a list of parts. Images and audio have no text. */
function textOfContent(content: unknown): string {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	return content.map((part) => asString(asRecord(part).text) ?? '').join('');
}

/** The text of a function call: its name and its arguments. */
function textOfFunctionCall(call: unknown): string {
	const fn = asRecord(call);
	return (asString(fn.name) ?? '') + (asString(fn.arguments) ?? '');
}

/** The text of the tool calls of an assistant message or of a stream delta. */
function textOfToolCalls(toolCalls: unknown): string {
	if (!Array.isArray(toolCalls)) return '';
	return toolCalls.map((call) => textOfFunctionCall(asRecord(call).function)).join('');
}

/**
 * The tokens of a completion prompt: a text, a list of token IDs, or a batch of either. Each
 * prompt of a batch is counted on its own.
 */
function promptTokens(prompt: unknown, countTokens: TokenCounter): number {
	if (typeof prompt === 'string') return countTokens(prompt);
	if (!Array.isArray(prompt)) return 0;
	if (prompt.every((part) => typeof part === 'number')) return prompt.length;
	return prompt.reduce<number>((tokens, part) => tokens + promptTokens(part, countTokens), 0);
}

/** The input tokens of an OpenAI-format request: its messages, its prompt and its tools. */
function estimateInputTokens(request: Record<string, unknown>, countTokens: TokenCounter) {
	let tokens = 0;
	if (Array.isArray(request.messages)) {
		for (const message of request.messages) {
			const { content, tool_calls: toolCalls, function_call: functionCall } = asRecord(message);
			const text =
				textOfContent(content) + textOfToolCalls(toolCalls) + textOfFunctionCall(functionCall);
			tokens += TOKENS_PER_MESSAGE + countTokens(text);
		}
		tokens += TOKENS_TO_START_ANSWER;
	}
	tokens += promptTokens(request.prompt, countTokens);
	if (Array.isArray(request.tools)) tokens += countTokens(JSON.stringify(request.tools));
	// Legacy function calling: `functions` in the request, `function_call` in the stream.
	if (Array.isArray(request.functions)) tokens += countTokens(JSON.stringify(request.functions));
	return tokens;
}

/** The text that one chunk of an OpenAI-format stream adds to the answer. */
function streamedText(choice: unknown): string {
	const { delta, text } = asRecord(choice);
	// Compatible servers name streamed reasoning `reasoning_content` (DeepSeek) or `reasoning`
	// (OpenRouter, vLLM, Ollama). Some vLLM versions send the same text in both, so only one counts.
	const {
		content,
		refusal,
		reasoning_content: reasoningContent,
		reasoning,
		tool_calls: toolCalls,
		function_call: functionCall,
	} = asRecord(delta);
	// `||`: an empty `reasoning_content` must not hide the text in `reasoning`.
	const streamedReasoning = asString(reasoningContent) || asString(reasoning);
	const parts = [content, refusal, streamedReasoning, text].map((part) => asString(part) ?? '');
	return parts.join('') + textOfToolCalls(toolCalls) + textOfFunctionCall(functionCall);
}

export interface StreamEstimate {
	add(event: Record<string, unknown>): void;
	result(): ParsedUsage | undefined;
}

/**
 * Estimates the usage of an OpenAI-format stream that reports none. OpenAI, Azure OpenAI and many
 * compatible servers send usage in a stream only when the request asks for it
 * (`stream_options.include_usage`). It counts each piece of streamed text as it arrives, and keeps
 * only the counts.
 */
/**
 * The estimate for a stream of this request, or none when the request asks the stream to report
 * its usage: tokenizing that stream would be wasted.
 */
export function estimateFor(
	request: Record<string, unknown> | undefined,
	countTokens: TokenCounter,
): StreamEstimate | undefined {
	if (!request || asRecord(request.stream_options).include_usage === true) return undefined;
	return createStreamEstimate(request, countTokens);
}

function createStreamEstimate(
	request: Record<string, unknown>,
	tokenCounter: TokenCounter,
): StreamEstimate {
	// The counter comes from the caller. If it fails on a text or gives no valid count, the text
	// counts by its length, so that the reader never throws and every count is a whole number.
	const countTokens: TokenCounter = (text) => {
		try {
			const tokens = tokenCounter(text);
			if (Number.isFinite(tokens) && tokens >= 0) return Math.round(tokens);
		} catch {}
		return countByLength(text);
	};
	let outputTokens = 0;
	let model: string | undefined;
	let responseId: string | undefined;
	let isOpenAiStream = false;

	/** A request that cannot be read (for example tools that are no JSON) counts as no input. */
	const inputTokensOf = (requestBody: Record<string, unknown>) => {
		try {
			return estimateInputTokens(requestBody, countTokens);
		} catch {
			return 0;
		}
	};

	return {
		add(event) {
			if (event.object !== 'chat.completion.chunk' && event.object !== 'text_completion') return;
			isOpenAiStream = true;
			model ??= asString(event.model);
			responseId ??= asString(event.id);
			if (!Array.isArray(event.choices)) return;
			for (const choice of event.choices) {
				const text = streamedText(choice);
				if (text) outputTokens += countTokens(text);
			}
		},
		result() {
			if (!isOpenAiStream) return undefined;
			return {
				...USAGE_DEFAULTS,
				provider: 'openai',
				model,
				providerResponseId: responseId,
				inputTokens: inputTokensOf(request),
				outputTokens,
				estimated: true,
			};
		},
	};
}
