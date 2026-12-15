import { StringDecoder } from 'node:string_decoder';

import { countByLength, createStreamEstimate } from './estimate';
import { createEventStreamReader } from './event-stream-reader';
import { usageOfJson } from './formats';
import { createStreamUsage } from './stream-events';
import { createJsonReader, createNdjsonReader, createSseReader } from './text-readers';
import {
	MAX_BUFFERED_SIZE,
	type BodyReader,
	type ParsedUsage,
	type UsageReader,
	type UsageReaderOptions,
} from './types';

export type { ParsedUsage, TokenCounter, UsageReader, UsageReaderOptions } from './types';

/** The start of an SSE stream: a field name and a colon, or a comment line. */
const SSE_START = /^(data|event|id|retry)?:/;

/** SSE field names are at most 5 characters, so a longer start without a colon is no SSE. */
const MAX_SSE_FIELD_START = 6;

/** A whole body is read in slices, so that a reader stops at its limit before it decodes the rest. */
const READ_SLICE_SIZE = 64 * 1024;

const firstByte = (chunks: Array<Buffer | string>) => {
	const first = chunks.find((chunk) => chunk.length > 0);
	return Buffer.isBuffer(first) ? first[0] : undefined;
};

/**
 * The reader for a body by its start: an AWS event stream, JSON, SSE, or `null` for a body that
 * carries no usage (audio, images). `undefined` while the start is too short to tell.
 */
function readerFor(
	chunks: Array<Buffer | string>,
	text: string,
	options: UsageReaderOptions,
): BodyReader | null | undefined {
	// An AWS event stream starts with its frame length, so with byte 0. JSON and SSE never do.
	if (firstByte(chunks) === 0) return createEventStreamReader(createStreamUsage());
	const start = text.trimStart();
	if (start.startsWith('{') && options.lineDelimitedJson) return createNdjsonReader();
	if (start.startsWith('{') || start.startsWith('[')) return createJsonReader();
	if (SSE_START.test(start)) {
		const { requestBody, countTokens = countByLength } = options;
		const estimate = requestBody && createStreamEstimate(requestBody, countTokens);
		return createSseReader(createStreamUsage(estimate));
	}
	const tooLongToTell = text.length > MAX_BUFFERED_SIZE;
	if (start.length > MAX_SSE_FIELD_START || start.includes('\n') || tooLongToTell) return null;
	return undefined;
}

/**
 * Reads a response body chunk by chunk, and keeps only the usage, never the body. The start of
 * the body picks the reader; the chunks before that are kept and then handed to it.
 */
export function createUsageReader(options: UsageReaderOptions = {}): UsageReader {
	const peek = new StringDecoder('utf8');
	let start: Array<Buffer | string> = [];
	let startText = '';
	// `undefined` until the start of the body shows the format; `null` for a body without usage.
	let reader: BodyReader | null | undefined;
	// Read once: reading again would count the last line of a stream twice.
	let finished: { usage: ParsedUsage | undefined } | undefined;

	const isDone = () => finished !== undefined || reader === null || reader?.done === true;

	return {
		isDone,
		push(chunk) {
			if (isDone()) return;
			if (reader) {
				reader.push(chunk);
				return;
			}
			start.push(chunk);
			startText += typeof chunk === 'string' ? chunk : peek.write(chunk);
			reader = readerFor(start, startText, options);
			if (reader === undefined) return;
			if (reader) for (const kept of start) reader.push(kept);
			start = [];
			startText = '';
		},
		result() {
			finished ??= { usage: reader?.result() };
			return finished.usage;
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
	for (let at = 0; at < body.length && !reader.isDone(); at += READ_SLICE_SIZE) {
		const end = at + READ_SLICE_SIZE;
		reader.push(typeof body === 'string' ? body.slice(at, end) : body.subarray(at, end));
	}
	return reader.result();
}
