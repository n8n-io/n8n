import { isRecord } from '@n8n/utils/is-record';
import { StringDecoder } from 'node:string_decoder';

import { usageOfBody, usageOfJson } from './formats';
import type { StreamUsage } from './stream-events';
import { MAX_BUFFERED_SIZE, type BodyReader, type ParsedUsage } from './types';

export const parseRecord = (text: string) => {
	try {
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? value : undefined;
	} catch {
		return undefined;
	}
};

/** A reader of decoded text. */
interface TextReader {
	push(text: string): void;
	readonly done: boolean;
	result(): ParsedUsage | undefined;
}

/** Decodes the chunks for a text reader. A character can be split across two chunks. */
function decoding(reader: TextReader): BodyReader {
	const decoder = new StringDecoder('utf8');
	return {
		push: (chunk) => reader.push(typeof chunk === 'string' ? chunk : decoder.write(chunk)),
		get done() {
			return reader.done;
		},
		result() {
			reader.push(decoder.end());
			return reader.result();
		},
	};
}

/** Collects a JSON body up to `MAX_BUFFERED_SIZE` characters, then parses it once. */
export function createJsonReader(): BodyReader {
	let text = '';
	let tooLarge = false;
	return decoding({
		push(chunk) {
			if (tooLarge) return;
			text += chunk;
			if (text.length > MAX_BUFFERED_SIZE) {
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
	});
}

/**
 * Reads text line by line and keeps only the line that is not complete yet. One line over
 * `MAX_BUFFERED_SIZE`, such as a base64 image, is dropped, and the lines after it are still read,
 * because they carry the usage.
 */
function createLineReader(
	readLine: (line: string) => void,
	result: () => ParsedUsage | undefined,
): BodyReader {
	let partialLine = '';
	let skippingLongLine = false;
	return decoding({
		push(chunk) {
			const text = partialLine + chunk;
			let start = 0;
			for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
				if (skippingLongLine) skippingLongLine = false;
				else readLine(text.slice(start, end));
				start = end + 1;
			}
			partialLine = text.slice(start);
			if (partialLine.length > MAX_BUFFERED_SIZE) {
				skippingLongLine = true;
				partialLine = '';
			}
		},
		done: false,
		result() {
			if (!skippingLongLine) readLine(partialLine);
			return result();
		},
	});
}

/** Server-sent events: each `data:` line holds one JSON event. */
export function createSseReader(stream: StreamUsage): BodyReader {
	return createLineReader((line) => {
		const trimmed = line.trim();
		if (!trimmed.startsWith('data:')) return;
		const data = trimmed.slice('data:'.length).trim();
		if (!data || data === '[DONE]') return;
		const event = parseRecord(data);
		if (event) stream.add(event);
	}, stream.result);
}

/** Newline-delimited JSON (Ollama streams): the last line with usage holds the totals. */
export function createNdjsonReader(): BodyReader {
	let usage: ParsedUsage | undefined;
	return createLineReader(
		(line) => {
			const body = line.trim() ? parseRecord(line) : undefined;
			if (body) usage = usageOfBody(body) ?? usage;
		},
		() => usage,
	);
}
