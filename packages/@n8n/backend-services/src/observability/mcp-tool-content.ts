import { isRecord } from '@n8n/utils/is-record';
import { DEFAULT_PLACEHOLDER } from '@n8n/utils/redaction/redact-text';
import { isSensitiveKey } from '@n8n/utils/redaction/sensitive-key';

/** The limit for one span attribute, and for each text inside it. */
export const MAX_TOOL_CONTENT_LENGTH = 8_000;

/** Longer JSON text is not parsed, because that blocks the process. */
const MAX_PARSED_TEXT_LENGTH = 1_000_000;

const MAX_DEPTH = 20;

/** Secret names that `isSensitiveKey` does not know. They apply to the words of a name. */
const MORE_SECRET_NAMES = /(?:^|[^a-z0-9])(?:token|jwt|pwd|passphrase|passcode)$|access[_-]?key/i;

/** The hash that n8n adds to the name of a form field, for example `Bot_Token_cf8c0ac6`. */
const FORM_FIELD_HASH = /_[0-9a-f]{8}$/;

/** A row such as `{ name: 'Authorization', value: '...' }` names its value in another field. */
const ROW_NAME = /^(?:name|key)$/i;
const ROW_VALUE = /values?$/i;

/** A quoted name before a colon, in text that is not valid JSON, such as cut JSON. */
const QUOTED_NAME = /"([^"\\\n]{1,100})"\s{0,10}:\s{0,10}/g;

/** Its value: a string, also without its end, or a word. An object or a list takes the rest. */
const FIELD_VALUE = /"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|[{[][\s\S]*|[^\s,}\]]*/y;

/** A quote inside a JSON string. */
const ESCAPED_QUOTE = /\\(?:"|u0022)/i;

/** The end of a field name in JSON that is inside a JSON string. */
const ESCAPED_NAME_END = /\\(?:"|u0022)[\s\\nrt]*:/i;

function isSecretName(name: string): boolean {
	const words = name
		.replace(FORM_FIELD_HASH, '')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replace(/\s+/g, '_');
	return isSensitiveKey(name) || isSensitiveKey(words) || MORE_SECRET_NAMES.test(words);
}

function cut(text: string): string {
	if (text.length <= MAX_TOOL_CONTENT_LENGTH) return text;
	const note = `… [cut, ${text.length} characters in total]`;
	const kept = text.slice(0, MAX_TOOL_CONTENT_LENGTH - note.length);
	// Do not keep half of a surrogate pair.
	return kept.replace(/[\uD800-\uDBFF]$/, '') + note;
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
		if (index < position || !isSecretName(name)) continue;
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

function removeSecretsFromText(text: string, depth: number): string {
	const parsed = parseJsonContainer(text);
	if (parsed !== undefined) return cut(JSON.stringify(removeSecrets(parsed, depth + 1)));

	return removeEscapedJson(removeQuotedSecrets(cut(text)));
}

function removeSecrets(value: unknown, depth: number): unknown {
	// Content that is too deep to check does not leave the instance.
	if (depth > MAX_DEPTH) return DEFAULT_PLACEHOLDER;
	if (typeof value === 'string') return removeSecretsFromText(value, depth);
	if (Array.isArray(value)) return value.map((item) => removeSecrets(item, depth + 1));
	if (!isRecord(value)) return value;

	const fields = Object.entries(value);
	const isSecretRow = fields.some(
		([name, item]) => ROW_NAME.test(name) && typeof item === 'string' && isSecretName(item),
	);
	return Object.fromEntries(
		fields.map(([name, item]) => {
			const isSecret = isSecretName(name) || (isSecretRow && ROW_VALUE.test(name));
			return [name, isSecret ? DEFAULT_PLACEHOLDER : removeSecrets(item, depth + 1)];
		}),
	);
}

/**
 * The arguments or the result of a tool call as JSON for a span. The values of fields with secret
 * names are removed first, also in JSON inside a text, and then long values are cut. JSON that cannot
 * be checked is left out. A secret in free text stays.
 */
export function toToolContent(content: unknown): string | undefined {
	try {
		const json: string | undefined = JSON.stringify(removeSecrets(content, 0));
		return json === undefined ? undefined : cut(json);
	} catch {
		// The trace only informs engineers. It must not fail the tool call.
		return undefined;
	}
}
