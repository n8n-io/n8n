import { isRecord } from '@n8n/utils/is-record';
import { DEFAULT_PLACEHOLDER } from '@n8n/utils/redaction/redact-text';
import { isSensitiveKey } from '@n8n/utils/redaction/sensitive-key';

/** The limit for one span attribute, and for each text inside it. */
export const MAX_TOOL_CONTENT_LENGTH = 8_000;

/** When the content is too long, each text keeps at least this length. */
const MIN_TEXT_LENGTH = 200;

/** Longer JSON text is not parsed, because that blocks the process. */
const MAX_PARSED_TEXT_LENGTH = 1_000_000;

const MAX_DEPTH = 20;

/** The filter reads this much content of one value and leaves out the rest, so it cannot block n8n. */
const MAX_FILTERED_LENGTH = 1_000_000;
const NOT_FILTERED = '… [cut, too much content]';

/** How much more content the filter can read. The parts of one value share it. */
interface Budget {
	left: number;
}

/** Secret names that `isSensitiveKey` does not know. They apply to the words of a name. */
const MORE_SECRET_NAMES = /(?:^|[^a-z0-9])(?:token|jwt|pwd|passphrase|passcode)$|access[_-]?key/i;

/** The hash that n8n adds to the name of a form field, for example `Bot_Token_cf8c0ac6`. */
const FORM_FIELD_HASH = /_[0-9a-f]{8}$/;

/** A row such as `{ name: 'Authorization', value: '...' }` names its value in another field. */
const ROW_NAME = /^(?:name|key)$/i;
const ROW_VALUE = /values?$/i;
/** `{ path: '/options/password', value: '...' }` names its value in the last part of the path. */
const ROW_PATH = /^path$/i;

/** A quoted name before a colon, in text that is not valid JSON, such as cut JSON. */
const QUOTED_NAME = /"([^"\\\n]{1,100})"\s{0,10}:\s{0,10}/g;

/** Its value: a string, also without its end, or a word. An object or a list takes the rest. */
const FIELD_VALUE = /"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|[{[][\s\S]*|[^\s,}\]]*/y;

/** A quote inside a JSON string. */
const ESCAPED_QUOTE = /\\(?:"|u0022)/i;

/** The end of a field name in JSON that is inside a JSON string. */
const ESCAPED_NAME_END = /\\(?:"|u0022)[\s\\nrt]*:/i;

/** A text without named secrets. It is not complete if its source was too long to keep. */
class SafeText {
	constructor(
		readonly text: string,
		readonly sourceLength: number,
		readonly isComplete = true,
		/** The same content without named secrets, if the text is JSON. */
		readonly parsed?: unknown,
	) {}
}

function isSecretName(name: string): boolean {
	const words = name
		.replace(FORM_FIELD_HASH, '')
		.replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replace(/\s+/g, '_');
	return isSensitiveKey(name) || isSensitiveKey(words) || MORE_SECRET_NAMES.test(words);
}

/** Whether a field of a row, such as `name`, says that the value of the row is a secret. */
function namesSecret(field: string, item: unknown): boolean {
	if (typeof item !== 'string') return false;
	if (ROW_NAME.test(field)) return isSecretName(item);
	if (!ROW_PATH.test(field)) return false;
	// The number of a list item is not a name.
	const lastName = item.split(/[/.[\]]/).findLast((part) => part !== '' && !/^\d+$/.test(part));
	return lastName !== undefined && isSecretName(lastName);
}

function cut({ text, sourceLength, isComplete }: SafeText, limit: number): string {
	if (isComplete && text.length <= limit) return text;
	const note = `… [cut, ${sourceLength} characters in total]`;
	const kept = text.slice(0, limit - note.length);
	// Do not keep half of a surrogate pair.
	return kept.replace(/[\uD800-\uDBFF]$/, '') + note;
}

/** With `cutInsideJson`, a JSON text stays valid JSON and only the texts inside it are cut. */
function toJson(
	safeContent: unknown,
	textLimit: number,
	cutInsideJson = false,
): string | undefined {
	return JSON.stringify(safeContent, (_, value: unknown) => {
		if (!(value instanceof SafeText)) return value;
		if (cutInsideJson && value.parsed !== undefined) return toJson(value.parsed, textLimit, true);
		return cut(value, textLimit);
	});
}

function parseJsonContainer(text: string): unknown {
	if (text.length > MAX_PARSED_TEXT_LENGTH || !/^\s*["{[]/.test(text)) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function removeQuotedSecrets(text: string): string {
	let safe = '';
	let position = 0;
	for (const { 0: field, 1: name, index } of text.matchAll(QUOTED_NAME)) {
		// The name of a row can come after its value or be cut off, so no row value stays.
		if (index < position || !(isSecretName(name) || ROW_VALUE.test(name))) continue;
		const valueStart = index + field.length;
		FIELD_VALUE.lastIndex = valueStart;
		const value = FIELD_VALUE.exec(text)?.[0] ?? '';
		safe += `${text.slice(position, valueStart)}"${DEFAULT_PLACEHOLDER}"`;
		position = valueStart + value.length;
	}
	return safe + text.slice(position);
}

/** Removes the text from the first escaped quote, if the text has JSON that we cannot check. */
function removeEscapedJson(text: string): string {
	if (!ESCAPED_NAME_END.test(text)) return text;
	return text.slice(0, text.search(ESCAPED_QUOTE)) + DEFAULT_PLACEHOLDER;
}

function removeSecretsFromText(text: string, depth: number, budget: Budget): SafeText {
	const parsed = text.length <= budget.left ? parseJsonContainer(text) : undefined;
	budget.left -= Math.min(text.length, parsed === undefined ? MAX_TOOL_CONTENT_LENGTH : Infinity);
	if (parsed !== undefined) {
		const safeContent = removeSecrets(parsed, depth + 1, budget);
		const json = toJson(safeContent, MAX_TOOL_CONTENT_LENGTH) ?? '';
		return new SafeText(json, text.length, true, safeContent);
	}

	const start = text.slice(0, MAX_TOOL_CONTENT_LENGTH);
	const safe = removeEscapedJson(removeQuotedSecrets(start));
	return new SafeText(safe, text.length, start.length === text.length);
}

function removeSecretsFromList(items: unknown[], depth: number, budget: Budget): unknown[] {
	const safe: unknown[] = [];
	for (const item of items) {
		if (budget.left <= 0) return [...safe, NOT_FILTERED];
		safe.push(removeSecrets(item, depth + 1, budget));
	}
	return safe;
}

function removeSecrets(value: unknown, depth: number, budget: Budget): unknown {
	// Content that is too deep to check does not leave the instance.
	if (depth > MAX_DEPTH) return DEFAULT_PLACEHOLDER;
	budget.left--;
	if (typeof value === 'string') return removeSecretsFromText(value, depth, budget);
	// The short fields next to a large value stay, but no other list or object is read.
	if (budget.left <= 0 && typeof value === 'object' && value !== null) return NOT_FILTERED;
	if (Array.isArray(value)) return removeSecretsFromList(value, depth, budget);
	if (!isRecord(value)) return value;

	const fields = Object.entries(value);
	const isSecretRow = fields.some(([name, item]) => namesSecret(name, item));
	return Object.fromEntries(
		fields.map(([name, item]) => {
			budget.left -= name.length;
			const isSecret = isSecretName(name) || (isSecretRow && ROW_VALUE.test(name));
			return [name, isSecret ? DEFAULT_PLACEHOLDER : removeSecrets(item, depth + 1, budget)];
		}),
	);
}

/** Shortens only the long texts, and only as much as needed. Gives nothing if that is not enough. */
function shortenTexts(safeContent: unknown, cutInsideJson: boolean): string | undefined {
	let best = toJson(safeContent, MIN_TEXT_LENGTH, cutInsideJson) ?? '';
	if (best.length > MAX_TOOL_CONTENT_LENGTH) return undefined;

	let fits = MIN_TEXT_LENGTH;
	let tooLong = MAX_TOOL_CONTENT_LENGTH;
	while (tooLong - fits > 50) {
		const limit = Math.floor((fits + tooLong) / 2);
		const candidate = toJson(safeContent, limit, cutInsideJson) ?? '';
		if (candidate.length > MAX_TOOL_CONTENT_LENGTH) {
			tooLong = limit;
		} else {
			fits = limit;
			best = candidate;
		}
	}
	return best;
}

function fitToLimit(safeContent: unknown): string | undefined {
	const json = toJson(safeContent, MAX_TOOL_CONTENT_LENGTH);
	if (json === undefined || json.length <= MAX_TOOL_CONTENT_LENGTH) return json;

	// First keep the short fields of JSON inside a text too. If that is too long, cut that JSON.
	const shortened = shortenTexts(safeContent, true) ?? shortenTexts(safeContent, false);
	if (shortened !== undefined) return shortened;

	const shortest = toJson(safeContent, MIN_TEXT_LENGTH) ?? '';
	const short = cut(new SafeText(shortest, json.length), MAX_TOOL_CONTENT_LENGTH);
	// A slice keeps its full source in memory. The span needs a copy of the short text only.
	return Buffer.from(short).toString();
}

/**
 * The arguments or the result of a tool call as JSON for a span. The values of fields with secret
 * names are removed first, also in JSON inside a text, and then long values are cut. JSON that cannot
 * be checked is left out. A secret in free text stays.
 */
export function toToolContent(content: unknown): string | undefined {
	try {
		return fitToLimit(removeSecrets(content, 0, { left: MAX_FILTERED_LENGTH }));
	} catch {
		// The trace only informs engineers. It must not fail the tool call.
		return undefined;
	}
}
