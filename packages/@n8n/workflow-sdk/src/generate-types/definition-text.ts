/**
 * Text helpers for generated node definitions.
 *
 * A node definition is plain text that a builder agent reads. It is never
 * compiled. These helpers keep that text short: they clean descriptions, drop
 * text that repeats a name, and pack comments into few lines.
 */

/** One level of nesting in a generated definition. */
export const TAB = '\t';

/**
 * Increase this number when the text of the generated definitions changes.
 * It is part of the generation hash, so existing output is generated again.
 */
export const DEFINITION_FORMAT_VERSION = 3;

const NAMED_ENTITIES: Record<string, string> = {
	lt: '<',
	gt: '>',
	amp: '&',
	quot: '"',
	apos: "'",
	nbsp: ' ',
};

/** Tags that only format text. A tag that is not in this list is content, such as `<token>`. */
const FORMATTING_TAGS = new Set([
	'b',
	'code',
	'div',
	'em',
	'i',
	'ol',
	'p',
	'pre',
	'span',
	'strong',
	'u',
	'ul',
]);

/** Link targets that give a builder agent nothing: general n8n documentation. */
const LOW_VALUE_LINK = /^https?:\/\/docs\.n8n\.io\b/i;

/** Link texts that say nothing without their target. */
const GENERIC_LINK_TEXT = /^(?:more info(?:rmation)?|learn more|read more|see more|here)\.?$/i;

/**
 * Sentences that the editor shows on every parameter with a dynamic list.
 * The `@loadOptionsMethod` tag and the `string` type say the same.
 */
const BOILERPLATE = /\s*Choose from the list,? or specify (?:an )?IDs? using an expression\.?/gi;

/** Words that add nothing to a label: "Options to set" says the same as `options`. */
const FILLER_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'add', 'set']);

function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
		if (code.startsWith('#')) {
			const isHex = code[1] === 'x' || code[1] === 'X';
			const codePoint = Number.parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
			return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
				? String.fromCodePoint(codePoint)
				: match;
		}
		return NAMED_ENTITIES[code.toLowerCase()] ?? match;
	});
}

function stripHtml(text: string): string {
	return (
		text
			// A link keeps its text. The URL stays only when it can help the reader.
			.replace(
				/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
				(
					_match,
					doubleQuoted: string | undefined,
					singleQuoted: string | undefined,
					label: string,
				) => {
					const url = (doubleQuoted ?? singleQuoted ?? '').trim();
					const linkText = label.trim();
					if (!url || LOW_VALUE_LINK.test(url)) {
						return GENERIC_LINK_TEXT.test(linkText) ? '' : linkText;
					}
					if (linkText.includes(url)) return linkText;
					return linkText ? `${linkText} (${url})` : url;
				},
			)
			.replace(/<\/?a\b[^>]*>/gi, '')
			.replace(/<br\s*\/?>/gi, ' ')
			.replace(/<li\b[^>]*>/gi, ' - ')
			.replace(/<\/li>/gi, ' ')
			.replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (match, tag: string) =>
				FORMATTING_TAGS.has(tag.toLowerCase()) ? (tag.toLowerCase() === 'p' ? ' ' : '') : match,
			)
	);
}

/**
 * Turn a description or hint from a node into plain text: no HTML tags, no
 * HTML entities, no blank lines. Line breaks stay, because hints can hold
 * lists and code.
 */
export function cleanText(text: string): string {
	// Tags are removed before and after decoding: nodes hold both `<code>` and `&lt;code&gt;`.
	const plain = stripHtml(decodeEntities(stripHtml(text)))
		.replace(BOILERPLATE, '')
		// A removed link or sentence can leave a period of its own behind.
		.replace(/([.!?:])[ \t]+\.(?=\s|$)/g, '$1');
	return (
		plain
			.split(/\r?\n/)
			// Deeper indentation stays: it is the layout of a code example.
			.map((line) =>
				line
					.replace(/[ \t]+$/g, '')
					.replace(/^ (?=\S)/, '')
					.replace(/([^\s])[ \t]{2,}/g, '$1 '),
			)
			.filter((line) => line.trim() !== '')
			.join('\n')
			.trim()
	);
}

function words(text: string): string[] {
	return text
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word));
}

/**
 * True when a label says nothing that the property name does not say:
 * "Subject" on `subject`, "Email Type" on `emailType`, "Value" on `stringValue`.
 */
export function repeatsName(label: string, name: string): boolean {
	const nameWords = new Set(words(name));
	return words(label).every((word) => nameWords.has(word) || FILLER_WORDS.has(word));
}

function normalize(text: string): string {
	return text
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.replace(/[.\s]+$/, '')
		.trim();
}

/** True when `text` holds all of `part`, ignoring case, spacing and a final period. */
export function includesText(text: string, part: string): boolean {
	return normalize(text).includes(normalize(part));
}

/**
 * The text of a `@default` tag, or undefined when the default says nothing.
 * A multi-line default is left out: it is code, and it is long.
 */
export function formatDefault(value: unknown): string | undefined {
	let text: string;
	if (typeof value === 'string') {
		text = value;
	} else if (typeof value === 'number' || typeof value === 'boolean') {
		text = String(value);
	} else if (typeof value === 'object' && value !== null) {
		text = JSON.stringify(value);
	} else {
		return undefined;
	}
	return text === '' || text.includes('\n') ? undefined : text;
}

/** A string that reads the same with and without quotes. */
const BARE_STRING = /^[A-Za-z_][\w.\-/:]*$/;
const LITERAL_WORDS = new Set(['true', 'false', 'null', 'undefined']);

function formatConditionValue(value: unknown): string {
	if (typeof value === 'string' && BARE_STRING.test(value) && !LITERAL_WORDS.has(value)) {
		return value;
	}
	return JSON.stringify(value) ?? 'undefined';
}

/**
 * `mode=list|id, sendBody=true` for a displayOptions `show` or `hide` record:
 * every key must match, and a key matches any of its values. A value that is
 * not a plain word is JSON, so the string "true" differs from the boolean.
 */
export function formatConditions(conditions: Record<string, unknown[]>): string {
	return Object.entries(conditions)
		.map(([key, values]) => `${key}=${values.map(formatConditionValue).join('|')}`)
		.join(', ');
}

/**
 * Pack comment parts into `//` lines. The parts go on one line. A part that
 * has line breaks continues on the next comment lines.
 */
export function commentLines(parts: Array<string | undefined>, indent: string): string[] {
	let text = '';
	for (const part of parts) {
		if (!part || part.trim() === '') continue;
		// A part that starts or ends with a line break wants lines of its own.
		const isJoined = text !== '' && !text.endsWith('\n') && !part.startsWith('\n');
		text += isJoined ? ` ${part}` : part;
	}
	return text
		.split('\n')
		.filter((line) => line.trim() !== '')
		.map((line) => `${indent}// ${line.replace(/\s+$/, '')}`);
}

/** A single-quoted string literal. */
export function quote(value: string): string {
	const escaped = value
		.replace(/\\/g, '\\\\')
		.replace(/'/g, "\\'")
		.replace(/\n/g, '\\n')
		.replace(/\r/g, '\\r')
		.replace(/\t/g, '\\t');
	return `'${escaped}'`;
}

/** Remove duplicates and keep the first position of each value. */
export function unique<T>(values: T[]): T[] {
	return [...new Set(values)];
}
