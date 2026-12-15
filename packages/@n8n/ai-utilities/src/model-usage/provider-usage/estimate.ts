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

/** The text of the tool calls of an assistant message or of a stream delta. */
function textOfToolCalls(toolCalls: unknown): string {
	if (!Array.isArray(toolCalls)) return '';
	return toolCalls
		.map((call) => {
			const fn = asRecord(asRecord(call).function);
			return (asString(fn.name) ?? '') + (asString(fn.arguments) ?? '');
		})
		.join('');
}

/** The input tokens of an OpenAI-format request: its messages, its prompt and its tools. */
function estimateInputTokens(request: Record<string, unknown>, countTokens: TokenCounter) {
	let tokens = 0;
	if (Array.isArray(request.messages)) {
		for (const message of request.messages) {
			const { content, tool_calls: toolCalls } = asRecord(message);
			tokens +=
				TOKENS_PER_MESSAGE + countTokens(textOfContent(content) + textOfToolCalls(toolCalls));
		}
		tokens += TOKENS_TO_START_ANSWER;
	}
	if (typeof request.prompt === 'string') tokens += countTokens(request.prompt);
	if (Array.isArray(request.tools)) tokens += countTokens(JSON.stringify(request.tools));
	return tokens;
}

/** The text that one chunk of an OpenAI-format stream adds to the answer. */
function streamedText(choice: unknown): string {
	const { delta, text } = asRecord(choice);
	const { content, refusal, reasoning_content: reasoning, tool_calls: toolCalls } = asRecord(delta);
	const parts = [content, refusal, reasoning, text].map((part) => asString(part) ?? '');
	return parts.join('') + textOfToolCalls(toolCalls);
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
export function createStreamEstimate(
	request: Record<string, unknown>,
	countTokens: TokenCounter,
): StreamEstimate {
	let outputTokens = 0;
	let model: string | undefined;
	let responseId: string | undefined;
	let isOpenAiStream = false;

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
				inputTokens: estimateInputTokens(request, countTokens),
				outputTokens,
				estimated: true,
			};
		},
	};
}
