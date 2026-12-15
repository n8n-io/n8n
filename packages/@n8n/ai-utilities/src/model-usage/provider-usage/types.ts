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

/** Counts the tokens of a text. */
export type TokenCounter = (text: string) => number;

export interface UsageReaderOptions {
	/**
	 * The body is one JSON object per line, as an Ollama stream is. A JSON body cannot show it by
	 * its start, so the caller tells it from the API format of the call.
	 */
	lineDelimitedJson?: boolean;
	/** The parsed request body. With it, a stream that reports no usage gets an estimate. */
	requestBody?: Record<string, unknown>;
	/** Counts tokens for an estimate. Without it, a text counts one token for each 4 characters. */
	countTokens?: TokenCounter;
}

/** Reads one response body chunk by chunk, and keeps only the usage, never the body. */
export interface BodyReader {
	push(chunk: Buffer | string): void;
	/** True when the rest of the body cannot change the result. */
	readonly done: boolean;
	result(): ParsedUsage | undefined;
}

export interface UsageReader {
	/** A chunk as bytes (a Buffer or a `Uint8Array`) or as text. */
	push(chunk: Uint8Array | string): void;
	/** True when the rest of the body cannot change the result. */
	isDone(): boolean;
	result(): ParsedUsage | undefined;
}

/** The longest JSON body, line or frame that a reader keeps, in characters or bytes. */
export const MAX_BUFFERED_SIZE = 1_000_000;
