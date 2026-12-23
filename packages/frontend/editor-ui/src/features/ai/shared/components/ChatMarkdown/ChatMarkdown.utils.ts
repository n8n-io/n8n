import type { PolicyViolation } from '@n8n/api-types';

export interface ChatResource {
	type: string;
	id: string;
	name: string;
	projectId?: string;
}

/** A node or credential type that a policy blocks, with the name the chat shows for it. */
export interface ChatRestrictedType {
	name: string;
	violation: PolicyViolation;
}

/** The resource type of the links that carry a restriction marker. */
export const RESTRICTED_TYPE_RESOURCE = 'restricted-type';

const RESTRICTED_TYPE_HREF_PREFIX = `n8n-resource://${RESTRICTED_TYPE_RESOURCE}/`;

export function restrictedTypeId(violation: PolicyViolation): string {
	return `${violation.subjectType ?? ''}:${violation.subject ?? ''}`;
}

/** The id of a restriction marker link, or `undefined` for any other link. */
export function parseRestrictedTypeHref(href: string): string | undefined {
	const url = href.startsWith('#') ? href.slice(1) : href;
	if (!url.startsWith(RESTRICTED_TYPE_HREF_PREFIX)) return undefined;
	try {
		return decodeURIComponent(url.slice(RESTRICTED_TYPE_HREF_PREFIX.length));
	} catch {
		return undefined;
	}
}

function escapeMarkdownLinkText(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function isEscaped(content: string, index: number): boolean {
	let backslashCount = 0;
	for (let i = index - 1; i >= 0 && content[i] === '\\'; i--) {
		backslashCount++;
	}
	return backslashCount % 2 === 1;
}

function findCodeSpanEnd(content: string, start: number): number | undefined {
	let tickCount = 0;
	while (content[start + tickCount] === '`') tickCount++;

	const fence = '`'.repeat(tickCount);
	const end = content.indexOf(fence, start + tickCount);
	return end === -1 ? undefined : end + tickCount;
}

function findMarkdownLinkEnd(content: string, start: number): number | undefined {
	let bracketDepth = 1;
	let closeBracketIndex: number | undefined;

	for (let i = start + 1; i < content.length; i++) {
		if (isEscaped(content, i)) continue;
		if (content[i] === '[') {
			bracketDepth++;
		} else if (content[i] === ']') {
			bracketDepth--;
			if (bracketDepth === 0) {
				closeBracketIndex = i;
				break;
			}
		}
	}

	if (closeBracketIndex === undefined || content[closeBracketIndex + 1] !== '(') return undefined;

	let parenDepth = 1;
	for (let i = closeBracketIndex + 2; i < content.length; i++) {
		if (isEscaped(content, i)) continue;
		if (content[i] === '(') {
			parenDepth++;
		} else if (content[i] === ')') {
			parenDepth--;
			if (parenDepth === 0) return i + 1;
		}
	}

	return undefined;
}

const TILDE_FENCE_OPEN = / {0,3}(~{3,})/y;

/**
 * The end of a code block with `~~~` fences that starts at `start`. Without a closing fence,
 * the block continues to the end of the content, as in CommonMark.
 */
function findTildeFenceEnd(content: string, start: number): number | undefined {
	if (start > 0 && content[start - 1] !== '\n') return undefined;
	TILDE_FENCE_OPEN.lastIndex = start;
	const open = TILDE_FENCE_OPEN.exec(content);
	if (!open) return undefined;

	const close = new RegExp(`^ {0,3}~{${open[1].length},}[ \\t]*$`, 'm');
	const lineEnd = content.indexOf('\n', start);
	if (lineEnd === -1) return content.length;
	const match = close.exec(content.slice(lineEnd + 1));
	return match ? lineEnd + 1 + match.index + match[0].length : content.length;
}

/** A bare URL. The chat renders it as a link, so a name inside it must stay plain text. */
const BARE_URL = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)[^\s<>]+/iy;

function findBareUrlEnd(content: string, start: number): number | undefined {
	if (start > 0 && /[\w.+-]/.test(content[start - 1])) return undefined;
	BARE_URL.lastIndex = start;
	return BARE_URL.exec(content) ? BARE_URL.lastIndex : undefined;
}

function findProtectedEnd(content: string, index: number): number | undefined {
	const char = content[index];
	if (char === '`') return findCodeSpanEnd(content, index);
	if (char === '[' && !isEscaped(content, index)) return findMarkdownLinkEnd(content, index);
	return findTildeFenceEnd(content, index) ?? findBareUrlEnd(content, index);
}

/**
 * Calls `replaceSegment` on the text outside code spans, code blocks, links and bare URLs.
 */
function replaceUnprotectedMarkdownText(
	content: string,
	replaceSegment: (segment: string) => string,
): string {
	let result = '';
	let segmentStart = 0;
	let index = 0;

	while (index < content.length) {
		const protectedEnd = findProtectedEnd(content, index);

		if (protectedEnd !== undefined) {
			result += replaceSegment(content.slice(segmentStart, index));
			result += content.slice(index, protectedEnd);
			segmentStart = protectedEnd;
			index = protectedEnd;
			continue;
		}

		index++;
	}

	return result + replaceSegment(content.slice(segmentStart));
}

export function decorateResourceNames(content: string, resources: readonly ChatResource[]): string {
	const registry = new Map(resources.map((entry) => [entry.name, entry]));
	if (registry.size === 0) return content;

	const entries = [...registry.values()]
		.filter((entry) => entry.name.length >= 3)
		.sort((a, b) => b.name.length - a.name.length);

	let result = content;
	for (const entry of entries) {
		result = replaceUnprotectedMarkdownText(result, (segment) => {
			const escaped = entry.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

			const startBoundary = /\w/.test(entry.name[0]) ? '\\b' : '(?<=^|[\\s,;:!?])';
			const endBoundary = /\w/.test(entry.name[entry.name.length - 1])
				? '\\b'
				: '(?=$|[\\s,;:!?.])';

			const pattern = new RegExp(
				'(?<!\\/)' + `${startBoundary}(${escaped})${endBoundary}` + '(?!://)',
				'g',
			);

			return segment.replace(pattern, (_match, name: string) => {
				const url = `n8n-resource://${entry.type}/${encodeURIComponent(entry.id)}`;
				return `[${escapeMarkdownLinkText(name)}](${url})`;
			});
		});
	}

	return result;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Matches the name as a whole word or phrase, as `decorateResourceNames` does. */
function namePattern(name: string): string {
	const start = /\w/.test(name[0]) ? '\\b' : '(?<=^|[\\s,;:!?*_])';
	const end = /\w/.test(name[name.length - 1]) ? '\\b' : '(?=$|[\\s,;:!?.*_])';
	return `${start}${escapeRegExp(name)}${end}`;
}

/**
 * The first match of the global `pattern` whose name, at the start of the match, is not part of
 * a match of a `reserved` pattern.
 */
function findUnreservedMatch(
	segment: string,
	pattern: RegExp,
	nameLength: number,
	reserved: readonly RegExp[],
): RegExpExecArray | undefined {
	const taken = reserved.flatMap((reservedPattern) =>
		[...segment.matchAll(reservedPattern)].map((match) => ({
			start: match.index,
			end: match.index + match[0].length,
		})),
	);
	pattern.lastIndex = 0;
	for (let match = pattern.exec(segment); match; match = pattern.exec(segment)) {
		const start = match.index;
		const end = start + nameLength;
		if (!taken.some((range) => start < range.end && range.start < end)) return match;
		// The next match can start inside this one, as in "Gmail Trigger and Gmail are restricted".
		pattern.lastIndex = start + 1;
	}
	return undefined;
}

/**
 * Turns one mention of each restricted type into a link that the chat renders with the
 * restriction marker. The marker goes after the word "restricted" in the first sentence that
 * names the type, as in "The Gmail Trigger node is restricted on this instance". Without such a
 * sentence, for example in another language, it goes after the first mention of the name.
 * The text only places the marker: the scope and the contact come from the violation.
 *
 * Longer names go first. A shorter name never matches in the text of a longer one, so
 * "Gmail Trigger" is not a mention of "Gmail".
 */
export function decorateRestrictedTypeMentions(
	content: string,
	restrictedTypes: readonly ChatRestrictedType[],
): string {
	const entries = restrictedTypes
		.filter((entry) => entry.name.length >= 3)
		.sort((a, b) => b.name.length - a.name.length);

	let result = content;
	for (const [position, entry] of entries.entries()) {
		const url = `${RESTRICTED_TYPE_HREF_PREFIX}${encodeURIComponent(restrictedTypeId(entry.violation))}`;
		const name = namePattern(entry.name);
		const inSentence = new RegExp(`(${name}[^.!?\\n]*?)\\b([Rr]estricted)\\b`, 'g');
		const alone = new RegExp(`(${name})`, 'g');
		const longerNames = entries
			.slice(0, position)
			.map((longer) => new RegExp(namePattern(longer.name), 'g'));

		let marked = false;
		const mark = (pattern: RegExp, linkGroup: number) => (segment: string) => {
			if (marked) return segment;
			const match = findUnreservedMatch(segment, pattern, entry.name.length, longerNames);
			if (!match) return segment;
			marked = true;
			const linkText = match[linkGroup];
			const before = linkGroup === 2 ? match[1] : '';
			return (
				segment.slice(0, match.index) +
				before +
				`[${escapeMarkdownLinkText(linkText)}](${url})` +
				segment.slice(match.index + match[0].length)
			);
		};

		result = replaceUnprotectedMarkdownText(result, mark(inSentence, 2));
		if (!marked) result = replaceUnprotectedMarkdownText(result, mark(alone, 1));
	}

	return result;
}
