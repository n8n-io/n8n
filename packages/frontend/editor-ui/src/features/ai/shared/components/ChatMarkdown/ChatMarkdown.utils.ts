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

function replaceUnprotectedMarkdownText(
	content: string,
	replaceSegment: (segment: string) => string,
): string {
	let result = '';
	let segmentStart = 0;
	let index = 0;

	while (index < content.length) {
		const char = content[index];
		const protectedEnd =
			char === '`'
				? findCodeSpanEnd(content, index)
				: char === '[' && !isEscaped(content, index)
					? findMarkdownLinkEnd(content, index)
					: undefined;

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
 * Turns one mention of each restricted type into a link that the chat renders with the
 * restriction marker. The marker goes after the word "restricted" in the first sentence that
 * names the type, as in "The Gmail Trigger node is restricted on this instance". Without such a
 * sentence, for example in another language, it goes after the first mention of the name.
 * The text only places the marker: the scope and the contact come from the violation.
 */
export function decorateRestrictedTypeMentions(
	content: string,
	restrictedTypes: readonly ChatRestrictedType[],
): string {
	const entries = restrictedTypes
		.filter((entry) => entry.name.length >= 3)
		.sort((a, b) => b.name.length - a.name.length);

	let result = content;
	for (const entry of entries) {
		const url = `${RESTRICTED_TYPE_HREF_PREFIX}${encodeURIComponent(restrictedTypeId(entry.violation))}`;
		const name = namePattern(entry.name);
		const inSentence = new RegExp(`(${name}[^.!?\\n]*?)\\b([Rr]estricted)\\b`);
		const alone = new RegExp(`(${name})`);

		let marked = false;
		const mark = (pattern: RegExp, linkGroup: number) => (segment: string) => {
			if (marked) return segment;
			const match = pattern.exec(segment);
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
