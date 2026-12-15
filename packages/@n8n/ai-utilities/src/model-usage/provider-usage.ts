import { isRecord } from '@n8n/utils/is-record';
import { StringDecoder } from 'node:string_decoder';

/**
 * Usage read from a raw provider response. The counts follow the model usage record: input and
 * output count everything, so cache and reasoning tokens are parts of them.
 */
export interface ParsedUsage {
	/** The provider of the response format. The caller picks the host that it bills. */
	provider: string;
	model?: string;
	providerResponseId?: string;
	/** All input tokens, cached ones included. */
	inputTokens: number;
	/** All output tokens, reasoning included. */
	outputTokens: number;
	reasoningTokens: number;
	cacheReadTokens: number;
	/** All cache writes, long-lived ones included. */
	cacheWriteTokens: number;
	/** Cache writes that live longer and cost more (Anthropic's one-hour cache). */
	cacheWriteLongTtlTokens: number;
}

/** Reads the usage of one response body that it knows, or returns `undefined`. */
type UsageFormat = (body: Record<string, unknown>) => ParsedUsage | undefined;

/** The longest JSON body or SSE line that a reader keeps, in characters. */
const MAX_BUFFERED_CHARS = 1_000_000;

/** A whole body is read in slices, so that a reader stops at its limit before it decodes the rest. */
const READ_SLICE_SIZE = 64 * 1024;

const NO_EXTRA_TOKENS = {
	reasoningTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	cacheWriteLongTtlTokens: 0,
};

/** A token count. A missing, negative or non-number value counts as 0. */
const tokenCount = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0);

const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);

const asRecord = (value: unknown) => (isRecord(value) ? value : {});

/** Anthropic counts cached input apart from `input_tokens`. Thinking is part of the output. */
const anthropicMessage: UsageFormat = (body) => {
	if (body.type !== 'message' || !isRecord(body.usage)) return undefined;
	const { usage } = body;
	const cacheRead = tokenCount(usage.cache_read_input_tokens);
	const cacheWrite = tokenCount(usage.cache_creation_input_tokens);
	return {
		...NO_EXTRA_TOKENS,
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

/** OpenAI Chat Completions, also the format of most OpenAI-compatible providers. */
const openAiChat: UsageFormat = (body) => {
	if (!isRecord(body.usage) || typeof body.usage.prompt_tokens !== 'number') return undefined;
	const { usage } = body;
	return {
		...NO_EXTRA_TOKENS,
		provider: 'openai',
		model: asString(body.model),
		providerResponseId: asString(body.id),
		inputTokens: tokenCount(usage.prompt_tokens),
		outputTokens: tokenCount(usage.completion_tokens),
		reasoningTokens: tokenCount(asRecord(usage.completion_tokens_details).reasoning_tokens),
		cacheReadTokens: tokenCount(asRecord(usage.prompt_tokens_details).cached_tokens),
	};
};

const openAiResponses: UsageFormat = (body) => {
	if (body.object !== 'response' || !isRecord(body.usage)) return undefined;
	const { usage } = body;
	if (typeof usage.input_tokens !== 'number') return undefined;
	return {
		...NO_EXTRA_TOKENS,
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
	const thoughts = tokenCount(metadata.thoughtsTokenCount);
	return {
		...NO_EXTRA_TOKENS,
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
 * AWS Bedrock Converse, and InvokeModel of Amazon Nova models. Like Anthropic, it counts cached
 * input apart from `inputTokens`. The body names no model: the request does.
 */
const bedrockConverse: UsageFormat = (body) => {
	if (!isRecord(body.usage) || typeof body.usage.inputTokens !== 'number') return undefined;
	const { usage } = body;
	const cacheRead = tokenCount(usage.cacheReadInputTokens);
	const cacheWrite = tokenCount(usage.cacheWriteInputTokens);
	return {
		...NO_EXTRA_TOKENS,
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
		...NO_EXTRA_TOKENS,
		provider: 'aws-bedrock',
		inputTokens: tokenCount(body.prompt_token_count),
		outputTokens: tokenCount(body.generation_token_count),
	};
};

/** Alibaba Cloud DashScope, its own API. The OpenAI-compatible mode answers like OpenAI. */
const dashScope: UsageFormat = (body) => {
	if (typeof body.request_id !== 'string' || !isRecord(body.usage)) return undefined;
	const { usage } = body;
	if (typeof usage.input_tokens !== 'number') return undefined;
	return {
		...NO_EXTRA_TOKENS,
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
	return {
		...NO_EXTRA_TOKENS,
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
		...NO_EXTRA_TOKENS,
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
	dashScope,
	cohere,
	ollama,
];

function usageOfBody(body: Record<string, unknown>) {
	for (const format of USAGE_FORMATS) {
		const usage = format(body);
		if (usage) return usage;
	}
	return undefined;
}

/** The last element with usage, for example a Gemini stream returned as one JSON array. */
const usageOfArray = (items: unknown[]) =>
	items.reduce<ParsedUsage | undefined>(
		(found, item) => (isRecord(item) ? (usageOfBody(item) ?? found) : found),
		undefined,
	);

const usageOfJson = (value: unknown) =>
	Array.isArray(value) ? usageOfArray(value) : isRecord(value) ? usageOfBody(value) : undefined;

/** Keeps the usage of a stream of events, one event at a time. */
function createEventUsage() {
	let usage: ParsedUsage | undefined;
	// Anthropic sends the message with its usage first, then running totals. A total can also
	// raise the input and cache counts, for example after a server tool.
	let anthropic: Record<string, unknown> | undefined;
	// Cohere names the message at its start and sends the usage with its end.
	let cohereMessageId: unknown;

	const addAnthropicTotals = (totals: Record<string, unknown>) => {
		if (!anthropic) return;
		const numbers = Object.entries(totals).filter(([, value]) => typeof value === 'number');
		anthropic = {
			...anthropic,
			usage: { ...asRecord(anthropic.usage), ...Object.fromEntries(numbers) },
		};
		usage = usageOfBody(anthropic) ?? usage;
	};

	return {
		add(event: Record<string, unknown>) {
			if (event.type === 'message_start' && isRecord(event.message)) {
				anthropic = { ...event.message, type: 'message' };
				usage = usageOfBody(anthropic);
			} else if (event.type === 'message_delta' && isRecord(event.usage)) {
				addAnthropicTotals(event.usage);
			} else if (event.type === 'message-start') {
				cohereMessageId = event.id;
			} else if (event.type === 'message-end' && isRecord(event.delta)) {
				usage = usageOfBody({ ...event.delta, id: cohereMessageId }) ?? usage;
			} else if (typeof event.type === 'string' && event.type.startsWith('response.')) {
				// OpenAI Responses ends with `response.completed`, `.incomplete` or `.failed`, and
				// each carries the usage that is billed.
				if (isRecord(event.response)) usage = usageOfBody(event.response) ?? usage;
			} else {
				usage = usageOfBody(event) ?? usage;
			}
		},
		result: () => usage,
	};
}

interface BodyReader {
	push(text: string): void;
	/** True when the rest of the body cannot change the result. */
	readonly done: boolean;
	result(): ParsedUsage | undefined;
}

/** Collects a JSON body up to `MAX_BUFFERED_CHARS`, then parses it once. */
function createJsonReader(): BodyReader {
	let text = '';
	let tooLarge = false;
	return {
		push(chunk) {
			if (tooLarge) return;
			text += chunk;
			if (text.length > MAX_BUFFERED_CHARS) {
				tooLarge = true;
				text = '';
			}
		},
		get done() {
			return tooLarge;
		},
		result() {
			if (tooLarge) return undefined;
			try {
				return usageOfJson(JSON.parse(text));
			} catch {
				return undefined;
			}
		},
	};
}

/**
 * Splits a body into lines and keeps only the line that is not complete yet. One line over
 * `MAX_BUFFERED_CHARS`, such as a base64 image, is dropped, and the lines after it are still read,
 * because they carry the usage.
 */
function createLineReader(readLine: (line: string) => void, result: () => ParsedUsage | undefined) {
	let partialLine = '';
	let skippingLongLine = false;
	const reader: BodyReader = {
		push(chunk) {
			const text = partialLine + chunk;
			let start = 0;
			for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
				if (skippingLongLine) skippingLongLine = false;
				else readLine(text.slice(start, end));
				start = end + 1;
			}
			partialLine = text.slice(start);
			if (partialLine.length > MAX_BUFFERED_CHARS) {
				skippingLongLine = true;
				partialLine = '';
			}
		},
		done: false,
		result() {
			if (!skippingLongLine) readLine(partialLine);
			return result();
		},
	};
	return reader;
}

const parseRecord = (text: string) => {
	try {
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? value : undefined;
	} catch {
		return undefined;
	}
};

/** Server-sent events: each `data:` line holds one JSON event. */
function createSseReader(): BodyReader {
	const events = createEventUsage();
	return createLineReader((line) => {
		const trimmed = line.trim();
		if (!trimmed.startsWith('data:')) return;
		const data = trimmed.slice('data:'.length).trim();
		if (!data || data === '[DONE]') return;
		const event = parseRecord(data);
		if (event) events.add(event);
	}, events.result);
}

/** Newline-delimited JSON (Ollama streams): the last line with usage holds the totals. */
function createNdjsonReader(): BodyReader {
	let usage: ParsedUsage | undefined;
	return createLineReader(
		(line) => {
			const body = line.trim() ? parseRecord(line) : undefined;
			if (body) usage = usageOfBody(body) ?? usage;
		},
		() => usage,
	);
}

/** The start of an SSE stream: a field name and a colon, or a comment line. */
const SSE_START = /^(data|event|id|retry)?:/;

/** The SSE field names are at most 5 characters, so a longer start without a colon is no SSE. */
const MAX_SSE_FIELD_START = 6;

/**
 * The reader for a body that starts with `head`: JSON, SSE, or `null` for a body that carries no
 * usage (audio, images). `undefined` while `head` is too short to tell.
 */
function readerFor(head: string, lineDelimited: boolean): BodyReader | null | undefined {
	const start = head.trimStart();
	if (start.startsWith('{') && lineDelimited) return createNdjsonReader();
	if (start.startsWith('{') || start.startsWith('[')) return createJsonReader();
	if (SSE_START.test(start)) return createSseReader();
	if (start.length > MAX_SSE_FIELD_START || start.includes('\n')) return null;
	return undefined;
}

export interface UsageReader {
	push(chunk: Buffer | string): void;
	/** True when the rest of the body cannot change the result. */
	isDone(): boolean;
	result(): ParsedUsage | undefined;
}

/** Reads a response body chunk by chunk, and keeps only the usage, never the body. */
export interface UsageReaderOptions {
	/**
	 * The body is one JSON object per line, as an Ollama stream is. A JSON body cannot show it
	 * by its start, so the caller tells it from the API format of the call.
	 */
	lineDelimitedJson?: boolean;
}

export function createUsageReader({
	lineDelimitedJson = false,
}: UsageReaderOptions = {}): UsageReader {
	const decoder = new StringDecoder('utf8');
	let head = '';
	// `undefined` until the first characters show the format; `null` for a body without usage.
	let reader: BodyReader | null | undefined;

	const isDone = () => reader === null || reader?.done === true;

	const pushText = (text: string) => {
		if (reader) {
			reader.push(text);
			return;
		}
		head += text;
		reader = readerFor(head, lineDelimitedJson);
		if (reader) reader.push(head);
		if (reader !== undefined) head = '';
	};

	return {
		isDone,
		push(chunk) {
			if (isDone()) return;
			pushText(typeof chunk === 'string' ? chunk : decoder.write(chunk));
		},
		result() {
			if (reader === null) return undefined;
			pushText(decoder.end());
			return reader?.result();
		},
	};
}

/** Reads usage from a whole response body: a parsed object, a JSON or SSE string, or a Buffer. */
export function parseProviderUsage(
	body: unknown,
	options: UsageReaderOptions = {},
): ParsedUsage | undefined {
	if (typeof body !== 'string' && !Buffer.isBuffer(body)) return usageOfJson(body);
	const reader = createUsageReader(options);
	for (let start = 0; start < body.length && !reader.isDone(); start += READ_SLICE_SIZE) {
		const end = start + READ_SLICE_SIZE;
		reader.push(typeof body === 'string' ? body.slice(start, end) : body.subarray(start, end));
	}
	return reader.result();
}
