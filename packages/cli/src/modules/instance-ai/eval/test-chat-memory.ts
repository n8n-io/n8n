import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v3';

import { isSecretKey, redactSecretValuePatterns } from './request-sanitizer';

/**
 * What the mocks answered in one test chat: one line for each generated reply, oldest first, by HTTP
 * host or by MCP server. A later call then gets the IDs, times and links that the mock made up.
 */
export type CallMemory = Map<string, string[]>;

const MAX_CHARS_PER_SERVICE = 6_000;
const MAX_SERVICES = 20;
const MAX_REPLY_CHARS = 600;
/** A longer value is left out. A part of an ID or of a URL would be a wrong one. */
const MAX_VALUE_CHARS = 200;
const MAX_VISITED_FIELDS = 2_000;
/** Read past the end of a short copy, so that a secret at its end is still found. */
const SECRET_WINDOW_CHARS = 2_000;

/** The last word of a field name that identifies an object or a moment. */
const IDENTIFYING_WORDS = new Set(
	'id ids uuid guid gid sid iid key ts timestamp url uri href link permalink number slug version at time date created updated'.split(
		' ',
	),
);
/** Such as `OPS-12` of Jira. Its field is `key` or `issueKey`, but it is an ID and no secret. */
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const ISSUE_KEY_FIELD = /^((issue|epic|parent|project|ticket)[_-]?)?key$/i;
/** Starts a line that stands for identical calls. Each of them can have added an object. */
const COUNT = /^\[(\d+) times\] /;

/** Drops the oldest lines of the service and the services used longest ago when there are too many. */
export function rememberCall(memory: CallMemory, service: string, call: string): void {
	const lines = [...(memory.get(service) ?? [])];
	const line = redactSecretValuePatterns(call.slice(0, MAX_CHARS_PER_SERVICE));
	const last = lines.at(-1);
	const isRepeated = last?.replace(COUNT, '') === line;
	if (last !== undefined && isRepeated) lines[lines.length - 1] = joinCalls(last, line);
	else lines.push(line);

	while (lines.length > 1 && lines.join('\n').length > MAX_CHARS_PER_SERVICE) {
		// First join a call with a later identical one, so repeated reads do not push out the writes.
		const calls = lines.map((entry) => entry.replace(COUNT, ''));
		const repeated = calls.findIndex((entry, index) => calls.lastIndexOf(entry) > index);
		if (repeated === -1) {
			lines.shift();
			continue;
		}
		const later = calls.indexOf(calls[repeated], repeated + 1);
		lines[later] = joinCalls(lines[repeated], lines[later]);
		lines.splice(repeated, 1);
	}
	memory.delete(service);
	memory.set(service, lines);
	for (const oldest of memory.keys()) {
		if (memory.size <= MAX_SERVICES) return;
		memory.delete(oldest);
	}
}

function joinCalls(earlier: string, later: string): string {
	const count = [earlier, later]
		.map((line) => Number(COUNT.exec(line)?.[1] ?? 1))
		.reduce((sum, times) => sum + times);
	return `[${count} times] ${later.replace(COUNT, '')}`;
}

/** The memory of a saved test chat. It is empty for a chat saved without one. */
export function readCallMemory(saved: unknown): CallMemory {
	const parsed = z.array(z.tuple([z.string(), z.array(z.string())])).safeParse(saved);
	return new Map(parsed.success ? parsed.data : []);
}

export function lastWordOf(field: string): string {
	const words = field.replace(/([a-z0-9])([A-Z])/g, '$1_$2').split(/[^A-Za-z0-9]+/);
	return (words.at(-1) ?? '').toLowerCase();
}

/**
 * A short copy of a value, with its secrets hidden. A value that is too long becomes a list of its
 * fields by path: first the IDs, times and links, then the other short values. Long texts go.
 */
export function digest(value: unknown, max = MAX_REPLY_CHARS): string {
	const source = typeof value === 'string' ? (parseJson(value) ?? value) : value;
	if (typeof source === 'string') {
		return redactSecretValuePatterns(source.slice(0, max + SECRET_WINDOW_CHARS)).slice(0, max);
	}
	const json = toSafeJson(source);
	if (json.length <= max) return redactSecretValuePatterns(json).slice(0, max);

	const identifying: string[] = [];
	const others: string[] = [];
	const queue: Array<[path: string, field: string, value: unknown]> = [['', '', parseJson(json)]];
	for (let i = 0; i < queue.length; i++) {
		const [path, field, entry] = queue[i];
		if (typeof entry === 'object' && entry !== null) {
			// A deep or long path tells nothing useful, and each child would copy it.
			if (path.length > MAX_VALUE_CHARS) continue;
			for (const [key, child] of Object.entries(entry)) {
				if (queue.length >= MAX_VISITED_FIELDS) break;
				queue.push([path ? `${path}.${key}` : key, isRecord(entry) ? key : field, child]);
			}
		} else if (
			entry !== null &&
			entry !== '' &&
			`${path}${String(entry)}`.length <= MAX_VALUE_CHARS
		) {
			const group = IDENTIFYING_WORDS.has(lastWordOf(field)) ? identifying : others;
			group.push(`${path}: ${String(entry)}`);
		}
	}
	let result = '';
	for (const field of [...identifying, ...others]) {
		const part = redactSecretValuePatterns(field);
		if (result.length + part.length + 2 <= max) result += result ? `, ${part}` : part;
	}
	return result;
}

function isIssueKey(field: string, value: unknown): boolean {
	return typeof value === 'string' && ISSUE_KEY_FIELD.test(field) && ISSUE_KEY.test(value);
}

function toSafeJson(value: unknown): string {
	try {
		return (
			JSON.stringify(value, (key, entry: unknown) =>
				isSecretKey(key) && !isIssueKey(key, entry) ? '<redacted>' : entry,
			) ?? ''
		);
	} catch {
		return '(not serializable)';
	}
}

/** Keeps an integer that a number cannot hold, such as a long chat ID, as its text. */
function keepLargeInteger(_key: string, value: unknown, context?: { source?: string }): unknown {
	const isLarge = Number.isInteger(value) && !Number.isSafeInteger(value);
	return isLarge ? (context?.source ?? value) : value;
}

function parseJson(text: string): unknown {
	try {
		const parsed: unknown = JSON.parse(text, keepLargeInteger);
		return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
	} catch {
		return undefined;
	}
}
