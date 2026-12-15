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
	/** The counts are estimated, because the response reported no usage. */
	estimated: boolean;
}

/** Reads the usage of one response body that it knows, or returns `undefined`. */
type UsageFormat = (body: Record<string, unknown>) => ParsedUsage | undefined;

/** The longest JSON body or SSE line that a reader keeps, in characters. */
const MAX_BUFFERED_CHARS = 1_000_000;

/** A whole body is read in slices, so that a reader stops at its limit before it decodes the rest. */
const READ_SLICE_SIZE = 64 * 1024;

/** What a format sets only when the response reports it. */
const USAGE_DEFAULTS = {
	reasoningTokens: 0,
	cacheReadTokens: 0,
	cacheWriteTokens: 0,
	cacheWriteLongTtlTokens: 0,
	estimated: false,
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

/** OpenAI Chat Completions, also the format of most OpenAI-compatible providers. */
const openAiChat: UsageFormat = (body) => {
	if (!isRecord(body.usage) || typeof body.usage.prompt_tokens !== 'number') return undefined;
	const { usage } = body;
	return {
		...USAGE_DEFAULTS,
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
 * AWS Bedrock Converse, and InvokeModel of Amazon Nova models. Like Anthropic, it counts cached
 * input apart from `inputTokens`. The body names no model: the request does.
 */
const bedrockConverse: UsageFormat = (body) => {
	if (!isRecord(body.usage) || typeof body.usage.inputTokens !== 'number') return undefined;
	const { usage } = body;
	const cacheRead = tokenCount(usage.cacheReadInputTokens);
	const cacheWrite = tokenCount(usage.cacheWriteInputTokens);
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

/** Counts the tokens of a text. */
export type TokenCounter = (text: string) => number;

/** Without a token counter, a text counts one token for each 4 characters, the usual average. */
const CHARS_PER_TOKEN = 4;
const countByLength: TokenCounter = (text) => Math.ceil(text.length / CHARS_PER_TOKEN);

/** OpenAI adds 3 tokens for each chat message, and 3 to start the answer. */
const TOKENS_PER_MESSAGE = 3;
const TOKENS_TO_START_ANSWER = 3;

/** The text of message content: a string, or a list of parts. Images and audio have no text. */
const textOfContent = (content: unknown): string => {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	return content.map((part) => asString(asRecord(part).text) ?? '').join('');
};

/** The text of the tool calls of an assistant message or of a stream delta. */
const textOfToolCalls = (toolCalls: unknown) =>
	Array.isArray(toolCalls)
		? toolCalls
				.map((call) => {
					const fn = asRecord(asRecord(call).function);
					return (asString(fn.name) ?? '') + (asString(fn.arguments) ?? '');
				})
				.join('')
		: '';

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

/**
 * Estimates the usage of an OpenAI-format stream that reports none. OpenAI, Azure OpenAI and many
 * compatible servers send usage in a stream only when the request asks for it
 * (`stream_options.include_usage`). It counts each piece of streamed text as it arrives, and keeps
 * only the counts.
 */
function createStreamEstimate(request: Record<string, unknown>, countTokens: TokenCounter) {
	let outputTokens = 0;
	let model: string | undefined;
	let responseId: string | undefined;
	let isOpenAiStream = false;

	return {
		add(event: Record<string, unknown>) {
			if (event.object !== 'chat.completion.chunk' && event.object !== 'text_completion') return;
			isOpenAiStream = true;
			model ??= asString(event.model);
			responseId ??= asString(event.id);
			if (!Array.isArray(event.choices)) return;
			for (const choice of event.choices) {
				const { delta, text } = asRecord(choice);
				const {
					content,
					refusal,
					reasoning_content: reasoning,
					tool_calls: toolCalls,
				} = asRecord(delta);
				const streamed =
					[content, refusal, reasoning, text].map((part) => asString(part) ?? '').join('') +
					textOfToolCalls(toolCalls);
				if (streamed) outputTokens += countTokens(streamed);
			}
		},
		result(): ParsedUsage | undefined {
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

/**
 * Keeps the usage of a stream of events, one event at a time. A later event can carry the totals
 * without the response ID and model that an earlier one named (AWS Bedrock streams), so these are
 * kept: the call identity needs the response ID.
 */
function createEventUsage(estimate?: ReturnType<typeof createStreamEstimate>) {
	let usage: ParsedUsage | undefined;
	const keep = (next: ParsedUsage | undefined) => {
		if (!next) return;
		usage = {
			...next,
			model: next.model ?? usage?.model,
			providerResponseId: next.providerResponseId ?? usage?.providerResponseId,
		};
	};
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
		keep(usageOfBody(anthropic));
	};

	return {
		add(event: Record<string, unknown>) {
			estimate?.add(event);
			if (event.type === 'message_start' && isRecord(event.message)) {
				anthropic = { ...event.message, type: 'message' };
				keep(usageOfBody(anthropic));
			} else if (event.type === 'message_delta' && isRecord(event.usage)) {
				addAnthropicTotals(event.usage);
			} else if (event.type === 'message-start') {
				cohereMessageId = event.id;
			} else if (event.type === 'message-end' && isRecord(event.delta)) {
				keep(usageOfBody({ ...event.delta, id: cohereMessageId }));
			} else if (typeof event.type === 'string' && event.type.startsWith('response.')) {
				// OpenAI Responses ends with `response.completed`, `.incomplete` or `.failed`, and
				// each carries the usage that is billed.
				if (isRecord(event.response)) keep(usageOfBody(event.response));
			} else {
				keep(usageOfBody(event));
			}
		},
		/** The reported usage, else an estimate of it. */
		result: () => usage ?? estimate?.result(),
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
function createSseReader(estimate?: ReturnType<typeof createStreamEstimate>): BodyReader {
	const events = createEventUsage(estimate);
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

/** An AWS event stream frame starts with 12 bytes: its length, its header length and a checksum. */
const FRAME_PRELUDE_BYTES = 12;
/** Each frame ends with a checksum of the frame. */
const FRAME_CHECKSUM_BYTES = 4;
/** The largest frame that a reader keeps. A larger one, such as an image, is skipped. */
const MAX_FRAME_BYTES = MAX_BUFFERED_CHARS;

/** The JSON payload of one frame. An InvokeModel stream wraps the model's own event in base64. */
function eventOfFramePayload(payload: Buffer) {
	const frame = parseRecord(payload.toString('utf8'));
	if (!frame || typeof frame.bytes !== 'string') return frame;
	return parseRecord(Buffer.from(frame.bytes, 'base64').toString('utf8'));
}

/**
 * Reads an AWS event stream (`application/vnd.amazon.eventstream`), the binary stream of AWS
 * Bedrock. It reads only the JSON payload of each frame, so it skips the headers and does not
 * check the checksums. It keeps at most one frame.
 */
function createEventStreamReader() {
	const events = createEventUsage();
	let frame: Buffer = Buffer.alloc(0);
	let bytesToSkip = 0;
	let malformed = false;

	const readFrames = () => {
		while (frame.length >= FRAME_PRELUDE_BYTES) {
			const frameBytes = frame.readUInt32BE(0);
			const headerBytes = frame.readUInt32BE(4);
			if (frameBytes < FRAME_PRELUDE_BYTES + headerBytes + FRAME_CHECKSUM_BYTES) {
				malformed = true;
				return;
			}
			if (frameBytes > MAX_FRAME_BYTES) {
				// Too large to keep: drop what is here, and the rest of it as it arrives.
				const dropped = Math.min(frameBytes, frame.length);
				frame = frame.subarray(dropped);
				bytesToSkip = frameBytes - dropped;
				if (bytesToSkip > 0) return;
				continue;
			}
			if (frame.length < frameBytes) return;
			const payload = frame.subarray(
				FRAME_PRELUDE_BYTES + headerBytes,
				frameBytes - FRAME_CHECKSUM_BYTES,
			);
			const event = eventOfFramePayload(payload);
			if (event) events.add(event);
			frame = frame.subarray(frameBytes);
		}
	};

	return {
		push(bytes: Buffer) {
			if (malformed) return;
			const skipped = Math.min(bytesToSkip, bytes.length);
			bytesToSkip -= skipped;
			if (bytesToSkip > 0) return;
			const rest = bytes.subarray(skipped);
			frame = frame.length ? Buffer.concat([frame, rest]) : rest;
			readFrames();
		},
		get done() {
			return malformed;
		},
		result: () => (malformed ? undefined : events.result()),
	};
}

/** The start of an SSE stream: a field name and a colon, or a comment line. */
const SSE_START = /^(data|event|id|retry)?:/;

/** The SSE field names are at most 5 characters, so a longer start without a colon is no SSE. */
const MAX_SSE_FIELD_START = 6;

/**
 * The reader for a body that starts with `head`: JSON, SSE, or `null` for a body that carries no
 * usage (audio, images). `undefined` while `head` is too short to tell.
 */
function readerFor(head: string, options: UsageReaderOptions): BodyReader | null | undefined {
	const start = head.trimStart();
	if (start.startsWith('{') && options.lineDelimitedJson) return createNdjsonReader();
	if (start.startsWith('{') || start.startsWith('[')) return createJsonReader();
	if (SSE_START.test(start)) {
		const { requestBody, countTokens = countByLength } = options;
		return createSseReader(requestBody && createStreamEstimate(requestBody, countTokens));
	}
	if (start.length > MAX_SSE_FIELD_START || start.includes('\n')) return null;
	return undefined;
}

export interface UsageReader {
	push(chunk: Buffer | string): void;
	/** True when the rest of the body cannot change the result. */
	isDone(): boolean;
	result(): ParsedUsage | undefined;
}

export interface UsageReaderOptions {
	/**
	 * The body is one JSON object per line, as an Ollama stream is. A JSON body cannot show it
	 * by its start, so the caller tells it from the API format of the call.
	 */
	lineDelimitedJson?: boolean;
	/** The parsed request body. With it, a stream that reports no usage gets an estimate. */
	requestBody?: Record<string, unknown>;
	/** Counts tokens for an estimate. Without it, a text counts one token for each 4 characters. */
	countTokens?: TokenCounter;
}

/** Reads a response body chunk by chunk, and keeps only the usage, never the body. */
export function createUsageReader(options: UsageReaderOptions = {}): UsageReader {
	const decoder = new StringDecoder('utf8');
	let head = '';
	// `undefined` until the first characters show the format; `null` for a body without usage.
	let reader: BodyReader | null | undefined;
	let eventStream: ReturnType<typeof createEventStreamReader> | undefined;

	const isDone = () => reader === null || reader?.done === true || eventStream?.done === true;

	/** An AWS event stream starts with its frame length, so with byte 0. JSON and SSE never do. */
	const startsEventStream = (chunk: Buffer | string): chunk is Buffer =>
		reader === undefined && head === '' && Buffer.isBuffer(chunk) && chunk[0] === 0;

	const pushText = (text: string) => {
		if (reader) {
			reader.push(text);
			return;
		}
		head += text;
		reader = readerFor(head, options);
		if (reader) reader.push(head);
		if (reader !== undefined) head = '';
	};

	return {
		isDone,
		push(chunk) {
			if (isDone()) return;
			if (!eventStream && startsEventStream(chunk)) eventStream = createEventStreamReader();
			if (eventStream) {
				eventStream.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
				return;
			}
			pushText(typeof chunk === 'string' ? chunk : decoder.write(chunk));
		},
		result() {
			if (eventStream) return eventStream.result();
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
