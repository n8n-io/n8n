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

/** The first string value of each identity key in the start of the text. */
function identityOf(start: string) {
	const identity: Record<string, string> = {};
	for (const key of IDENTITY_KEYS) {
		const value = new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]*)"`).exec(start)?.[1];
		if (value !== undefined) identity[key] = value;
	}
	return identity;
}

/**
 * The usage object and the keys after it, read from the end of the text as an object of their
 * own. A usage object one or more levels deep leaves closing brackets after it, which are dropped.
 */
function usageObjectOf(end: string) {
	for (const key of USAGE_KEYS) {
		let at = end.length;
		for (let tries = 0; tries < MAX_USAGE_KEY_TRIES; tries++) {
			at = end.lastIndexOf(key, at - 1);
			if (at === -1) break;
			let text = `{${end.slice(at)}`.trimEnd();
			for (let dropped = 0; dropped <= MAX_CLOSING_BRACKETS; dropped++) {
				const value = parseRecord(text);
				if (value) return value;
				if (!/[}\]]$/.test(text)) break;
				text = text.slice(0, -1).trimEnd();
			}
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
			const usage = usageObjectOf(endParts.join('').slice(-KEPT_SIZE));
			return usage && { ...identityOf(start), ...usage };
		},
	};
}
