import { usageOfBody } from './formats';
import { parseRecord } from './json';

/** How much of the start and of the end of a JSON text too large to keep is kept, in characters. */
const KEPT_SIZE = 64 * 1024;

/**
 * The top-level keys that name a response and its format. Providers send them before the content,
 * so they are read from the start of the text.
 */
const IDENTITY_KEYS = ['type', 'object', 'id', 'model', 'request_id', 'responseId', 'modelVersion'];

/** The keys of a usage object. Providers send it after the content. */
const USAGE_KEYS = ['"usageMetadata"', '"usage"'];

/** How many places of a usage key are tried, from the end. A nested key or a string can match too. */
const MAX_USAGE_KEY_TRIES = 5;

/** How many closing brackets after the usage object are dropped, for a usage object in an array or an object. */
const MAX_CLOSING_BRACKETS = 3;

const WHITESPACE = new Set([' ', '\n', '\r', '\t']);

/** Where the JSON string that starts at `at` ends, or -1 when the text ends first. */
function endOfString(text: string, at: number) {
	for (let index = at + 1; index < text.length; index++) {
		if (text[index] === '\\') index++;
		else if (text[index] === '"') return index;
	}
	return -1;
}

/** Where the JSON object or list that starts at `at` closes, or -1 when the text ends first. */
function endOfContainer(text: string, at: number) {
	let depth = 0;
	for (let index = at; index < text.length; index++) {
		const char = text[index];
		if (char === '"') {
			index = endOfString(text, index);
			if (index === -1) return -1;
		} else if (char === '{' || char === '[') {
			depth++;
		} else if (char === '}' || char === ']') {
			depth--;
			if (depth === 0) return index;
		}
	}
	return -1;
}

/**
 * The usage object alone, without the keys after it. The keys after it can close objects that
 * start before the kept text and then go on, as in `…},"sequence_number":42}`.
 */
function usageValueOf(end: string, keyAt: number, key: string) {
	let at = keyAt + key.length;
	while (WHITESPACE.has(end[at])) at++;
	if (end[at] !== ':') return undefined;
	at++;
	while (WHITESPACE.has(end[at])) at++;
	if (end[at] !== '{') return undefined;
	const close = endOfContainer(end, at);
	return close === -1 ? undefined : parseRecord(`{${key}:${end.slice(at, close + 1)}}`);
}

/**
 * The first string value of each identity key of the response, in the start of the text. Only the
 * keys of the response itself count: a nested key, such as the type of an output item or a key of
 * a tool input, can name another format. The response is the top-level object, each object of a
 * top-level list, or the `response` object of an OpenAI Responses stream event.
 */
function identityOf(start: string) {
	const identity: Record<string, string> = {};
	// One entry for each object or list that is open at this place of the text.
	const open: Array<{ list: boolean; response: boolean }> = [];
	let key: string | undefined;

	for (let at = 0; at < start.length; at++) {
		const char = start[at];
		if (char === '"') {
			const end = endOfString(start, at);
			if (end === -1) break;
			const text = start.slice(at + 1, end);
			let next = end + 1;
			while (WHITESPACE.has(start[next])) next++;
			const parent = open.at(-1);
			if (start[next] === ':' && parent && !parent.list) {
				key = text;
				at = next;
				continue;
			}
			if (parent?.response && key && IDENTITY_KEYS.includes(key) && !(key in identity)) {
				if (!text.includes('\\')) identity[key] = text;
			}
			key = undefined;
			at = end;
		} else if (char === '{' || char === '[') {
			const parent = open.at(-1);
			const response =
				char === '{' &&
				(!parent ||
					(open.length === 1 && (parent.list || (parent.response && key === 'response'))));
			open.push({ list: char === '[', response });
			key = undefined;
		} else if (char === '}' || char === ']') {
			open.pop();
			key = undefined;
		} else if (char === ',') {
			key = undefined;
		}
	}
	return identity;
}

/**
 * The usage object and the keys after it, read from the end of the text as an object of their
 * own. A usage object one or more levels deep leaves closing brackets after it, which are dropped.
 * When the keys after it still do not parse, the usage object is read alone.
 */
function usageObjectOf(end: string, identity: Record<string, string>) {
	// A match counts only when it holds usage: a `usage` key can also be a plain field, such as in
	// echoed metadata. Then an earlier match is tried.
	const isUsage = (value: Record<string, unknown> | undefined) =>
		value !== undefined && usageOfBody({ ...identity, ...value }) !== undefined;

	for (const key of USAGE_KEYS) {
		let at = end.length;
		for (let tries = 0; tries < MAX_USAGE_KEY_TRIES; tries++) {
			at = end.lastIndexOf(key, at - 1);
			if (at === -1) break;
			let text = `{${end.slice(at)}`.trimEnd();
			for (let dropped = 0; dropped <= MAX_CLOSING_BRACKETS; dropped++) {
				const value = parseRecord(text);
				if (isUsage(value)) return value;
				if (!/[}\]]$/.test(text)) break;
				text = text.slice(0, -1).trimEnd();
			}
			const usage = usageValueOf(end, at, key);
			if (isUsage(usage)) return usage;
		}
	}
	return undefined;
}

export interface LargeJson {
	push(text: string): void;
	/** The response that the kept text shows: its identity keys and its usage object. */
	body(): Record<string, unknown> | undefined;
}

/**
 * Keeps the start and the end of a JSON text too large to keep whole, such as a response with a
 * generated image in base64. The end is kept in parts, which are joined only when they hold twice
 * `KEPT_SIZE`, so each character is copied a few times at most.
 */
export function createLargeJson(): LargeJson {
	let start = '';
	let endParts: string[] = [];
	let endLength = 0;

	return {
		push(text) {
			if (start.length < KEPT_SIZE) start += text.slice(0, KEPT_SIZE - start.length);
			endParts.push(text);
			endLength += text.length;
			if (endLength <= 2 * KEPT_SIZE) return;
			const end = endParts.join('').slice(-KEPT_SIZE);
			endParts = [end];
			endLength = end.length;
		},
		body() {
			const identity = identityOf(start);
			const usage = usageObjectOf(endParts.join('').slice(-KEPT_SIZE), identity);
			return usage && { ...identity, ...usage };
		},
	};
}
