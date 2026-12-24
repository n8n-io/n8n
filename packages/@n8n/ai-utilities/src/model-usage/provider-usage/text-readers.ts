import { StringDecoder } from 'node:string_decoder';

import { usageOfBody, usageOfJson } from './formats';
import { parseJson, parseRecord } from './json';
import { createLargeJson, type LargeJson } from './large-json';
import type { StreamUsage } from './stream-events';
import { MAX_BUFFERED_SIZE, type BodyReader, type ParsedUsage } from './types';

/** A reader of decoded text. */
interface TextReader {
	push(text: string): void;
	readonly done: boolean;
	result(): ParsedUsage | undefined;
}

/**
 * Decodes the chunks for a text reader. A character can be split across two byte chunks, so the
 * decoder holds its first bytes; a text chunk after them gets them first.
 */
function decoding(reader: TextReader): BodyReader {
	const decoder = new StringDecoder('utf8');
	return {
		push: (chunk) =>
			reader.push(typeof chunk === 'string' ? decoder.end() + chunk : decoder.write(chunk)),
		get done() {
			return reader.done;
		},
		result() {
			reader.push(decoder.end());
			return reader.result();
		},
	};
}

/**
 * Collects a JSON body and parses it once. A body over `MAX_BUFFERED_SIZE` characters, such as a
 * response with a generated image, keeps only its start and its end, which hold the usage.
 */
export function createJsonReader(): BodyReader {
	let text = '';
	let large: LargeJson | undefined;
	return decoding({
		push(chunk) {
			if (large) return large.push(chunk);
			text += chunk;
			if (text.length <= MAX_BUFFERED_SIZE) return;
			large = createLargeJson();
			large.push(text);
			text = '';
		},
		done: false,
		result() {
			if (!large) return usageOfJson(parseJson(text));
			const body = large.body();
			return body && usageOfBody(body);
		},
	});
}

interface LineHandlers {
	readLine(line: string): void;
	/** A line over `MAX_BUFFERED_SIZE`, such as an event with a generated image. */
	readLargeLine(line: LargeJson): void;
	result(): ParsedUsage | undefined;
}

/**
 * Reads text line by line. It keeps only the line that is not complete yet, and looks for line
 * ends only in the new text, so a long line that arrives in many chunks costs no more than its
 * length. A line over `MAX_BUFFERED_SIZE` keeps only its start and its end.
 */
function createLineReader({ readLine, readLargeLine, result }: LineHandlers): BodyReader {
	let partialLine = '';
	let largeLine: LargeJson | undefined;

	const endLine = (rest: string) => {
		// A whole line over the limit can also arrive in one chunk.
		if (!largeLine && partialLine.length + rest.length > MAX_BUFFERED_SIZE) {
			largeLine = createLargeJson();
			largeLine.push(partialLine);
			partialLine = '';
		}
		if (largeLine) {
			largeLine.push(rest);
			readLargeLine(largeLine);
			largeLine = undefined;
		} else {
			readLine(partialLine + rest);
			partialLine = '';
		}
	};

	const keepPartial = (text: string) => {
		if (largeLine) return largeLine.push(text);
		partialLine += text;
		if (partialLine.length <= MAX_BUFFERED_SIZE) return;
		largeLine = createLargeJson();
		largeLine.push(partialLine);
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

/**
 * Server-sent events: `data:` lines hold JSON events. Servers send one event on one line, which is
 * read at once. An event can also span several `data:` lines until a blank line, so lines that do
 * not parse alone are joined, up to `MAX_BUFFERED_SIZE` characters.
 */
export function createSseReader(stream: StreamUsage): BodyReader {
	let eventLines: string[] = [];
	let eventLength = 0;

	const readEvent = () => {
		if (eventLines.length === 0) return;
		const event = parseRecord(eventLines.join('\n'));
		eventLines = [];
		eventLength = 0;
		if (event) stream.add(event);
	};

	const readData = (data: string) => {
		if (!data || data === '[DONE]') return;
		const event = eventLines.length === 0 ? parseRecord(data) : undefined;
		if (event) return stream.add(event);
		eventLines.push(data);
		eventLength += data.length;
		if (eventLength > MAX_BUFFERED_SIZE) {
			eventLines = [];
			eventLength = 0;
		}
	};

	return createLineReader({
		readLine(line) {
			const trimmed = line.trim();
			if (!trimmed) return readEvent();
			if (trimmed.startsWith('data:')) readData(trimmed.slice('data:'.length).trim());
		},
		readLargeLine(line) {
			const body = line.body();
			if (body) stream.addBody(body);
		},
		result() {
			readEvent();
			return stream.result();
		},
	});
}

/** Newline-delimited JSON (Ollama streams): the last line with usage holds the totals. */
export function createNdjsonReader(): BodyReader {
	let usage: ParsedUsage | undefined;
	const add = (body: Record<string, unknown> | undefined) => {
		if (body) usage = usageOfBody(body) ?? usage;
	};
	return createLineReader({
		readLine: (line) => add(line.trim() ? parseRecord(line.trim()) : undefined),
		readLargeLine: (line) => add(line.body()),
		result: () => usage,
	});
}
