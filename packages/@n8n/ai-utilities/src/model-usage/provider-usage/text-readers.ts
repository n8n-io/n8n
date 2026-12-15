import { isRecord } from '@n8n/utils/is-record';
import { StringDecoder } from 'node:string_decoder';

import { usageOfBody, usageOfJson } from './formats';
import type { StreamUsage } from './stream-events';
import { MAX_BUFFERED_SIZE, type BodyReader, type ParsedUsage } from './types';

/** Parses JSON text. A byte order mark at the start, which `JSON.parse` rejects, is skipped. */
function parseJson(text: string): unknown {
	try {
		return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch {
		return undefined;
	}
}

export const parseRecord = (text: string) => {
	const value = parseJson(text);
	return isRecord(value) ? value : undefined;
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

/** How much of the end of a JSON body over `MAX_BUFFERED_SIZE` is kept, in characters. */
const JSON_TAIL_SIZE = 64 * 1024;

/** The keys of a top-level usage object, which providers send after the content. */
const TOP_LEVEL_USAGE_KEYS = ['"usageMetadata"', '"usage"'];

/**
 * The usage at the end of a JSON body, from its last characters: the top-level usage object and
 * the keys after it, read as an object of their own. A usage object that is not top-level makes
 * this text invalid, so it gives `undefined`.
 */
function usageOfTail(tail: string) {
	for (const key of TOP_LEVEL_USAGE_KEYS) {
		const at = tail.lastIndexOf(key);
		if (at === -1) continue;
		const usage = usageOfJson(parseJson(`{${tail.slice(at)}`));
		if (usage) return usage;
	}
	return undefined;
}

/**
 * Collects a JSON body and parses it once. A body over `MAX_BUFFERED_SIZE` characters, such as a
 * generated image in base64, keeps only its last `JSON_TAIL_SIZE` characters, where the usage is.
 */
export function createJsonReader(): BodyReader {
	let text = '';
	let tooLarge = false;
	// The end of a body that is too large, in parts. They are joined only when they hold twice the
	// tail, so that each character is copied a few times at most.
	let tailParts: string[] = [];
	let tailLength = 0;

	const keepTail = (chunk: string) => {
		tailParts.push(chunk);
		tailLength += chunk.length;
		if (tailLength <= 2 * JSON_TAIL_SIZE) return;
		const tail = tailParts.join('').slice(-JSON_TAIL_SIZE);
		tailParts = [tail];
		tailLength = tail.length;
	};

	return decoding({
		push(chunk) {
			if (tooLarge) return keepTail(chunk);
			text += chunk;
			if (text.length <= MAX_BUFFERED_SIZE) return;
			tooLarge = true;
			keepTail(text.slice(-JSON_TAIL_SIZE));
			text = '';
		},
		done: false,
		result: () =>
			tooLarge
				? usageOfTail(tailParts.join('').slice(-JSON_TAIL_SIZE))
				: usageOfJson(parseJson(text)),
	});
}

/**
 * Reads text line by line. It keeps only the line that is not complete yet, and looks for line
 * ends only in the new text, so a long line that arrives in many chunks costs no more than its
 * length. One line over `MAX_BUFFERED_SIZE`, such as a base64 image, is dropped, and the lines
 * after it are still read, because they carry the usage.
 */
function createLineReader(
	readLine: (line: string) => void,
	result: () => ParsedUsage | undefined,
): BodyReader {
	let partialLine = '';
	let skippingLongLine = false;

	const endLine = (rest: string) => {
		if (skippingLongLine) skippingLongLine = false;
		else readLine(partialLine + rest);
		partialLine = '';
	};

	const keepPartial = (text: string) => {
		if (skippingLongLine) return;
		partialLine += text;
		if (partialLine.length <= MAX_BUFFERED_SIZE) return;
		skippingLongLine = true;
		partialLine = '';
	};

	return decoding({
		push(chunk) {
			let start = 0;
			for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', start)) {
				endLine(chunk.slice(start, end));
				start = end + 1;
			}
			keepPartial(chunk.slice(start));
		},
		done: false,
		result() {
			endLine('');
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
			const body = line.trim() ? parseRecord(line.trim()) : undefined;
			if (body) usage = usageOfBody(body) ?? usage;
		},
		() => usage,
	);
}
