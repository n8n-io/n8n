import type { MarkdownManager, MarkdownTextEncoderContext } from '@tiptap/markdown';

const SPECIAL_CHAR_ESCAPES: Record<string, string> = {
	'\\': '\\\\',
	'`': '\\`',
	'*': '\\*',
	_: '\\_',
	'[': '\\[',
	']': '\\]',
	'~': '\\~',
	'<': '&lt;',
	'>': '&gt;',
	'&': '&amp;',
};

const ENTITY_RE = /&(?:lt|gt|quot|amp|nbsp);/g;

// Matches HTML block openers (CommonMark types 1-6) that Marked parses as raw HTML blocks.
const LINE_START_HTML_BLOCK_RE =
	/^<(?:!--|\?|![a-z]|!\[cdata\[|\/?(?:script|pre|style|textarea|address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$))/i;

// Matches CommonMark link reference definitions (`[label]: url`), excluding plain notes like `[NOTE]: do this`.
const LINK_REF_DEF_RE =
	/^\[(?:\\[\s\S]|[^[\]\\])+\]: *(?:\n[ \t]*)?(?:[^<\s][^\s]*|<[^\n>]*>)(?:[ \t]*(?:"(?:\\"?|[^"\\])*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*(?:\n|$)/;

function isLiteralText(text: string, manager: MarkdownManager): boolean {
	const blocks = manager.parse(text).content;
	const content = blocks?.[0]?.content;

	return (
		blocks?.length === 1 &&
		blocks[0].type === 'paragraph' &&
		Array.isArray(content) &&
		content.every((child) => child.type === 'text' && !child.marks?.length) &&
		content.map((child) => child.text).join('') === text
	);
}

function escapeLineStartBlocks(
	text: string,
	startsAtLineStart: boolean,
	followingLineText: string,
	escapeAt: (index: number, replacement?: string) => void,
	escapeRange: (start: number, end: number) => void,
): void {
	let lineStart = 0;

	while (lineStart <= text.length) {
		const nextNewline = text.indexOf('\n', lineStart);
		const lineEnd = nextNewline === -1 ? text.length : nextNewline;

		if (lineStart > 0 || startsAtLineStart) {
			const line = text.slice(lineStart, lineEnd);
			const indentMatch = /^[ \t]{0,3}/.exec(line);
			const contentStart = lineStart + (indentMatch ? indentMatch[0].length : 0);
			const rest = text.slice(contentStart, lineEnd);
			const linkRefCandidate =
				nextNewline === -1
					? `${text.slice(contentStart)}${followingLineText}`
					: text.slice(contentStart);

			const fenceMatch = /^(`{3,}|~{3,})/.exec(rest);
			if (fenceMatch) {
				escapeRange(contentStart, contentStart + fenceMatch[1].length);
			} else if (/^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(rest)) {
				escapeRange(contentStart, lineEnd);
			} else if (/^\*(?=\s|$)/.test(rest)) {
				escapeAt(contentStart);
			} else if (/^>/.test(rest)) {
				escapeAt(contentStart, '\\>');
			} else if (LINK_REF_DEF_RE.test(linkRefCandidate)) {
				escapeAt(contentStart);
			} else if (LINE_START_HTML_BLOCK_RE.test(rest)) {
				escapeAt(contentStart);
			}
		}

		if (nextNewline === -1) break;
		lineStart = nextNewline + 1;
	}
}

/**
 * Encodes non-code text nodes for Markdown serialization while escaping only
 * characters that Marked would otherwise parse as Markdown or HTML syntax.
 */
export function encodeMarkdownText(
	rawText: string,
	{ node, parentNode, siblings, index, manager }: MarkdownTextEncoderContext,
): string {
	const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(rawText);
	const leadingWs = match?.[1] ?? '';
	const coreText = match?.[2] ?? '';
	const trailingWs = match?.[3] ?? '';
	if (!coreText) return rawText;

	const chars = coreText.split('');

	const escapeAt = (charIndex: number, replacement?: string) => {
		if (charIndex < 0 || charIndex >= coreText.length) return;
		if (replacement !== undefined) {
			chars[charIndex] = replacement;
		} else if (Object.hasOwn(SPECIAL_CHAR_ESCAPES, coreText[charIndex])) {
			chars[charIndex] = SPECIAL_CHAR_ESCAPES[coreText[charIndex]];
		}
	};

	const escapeRange = (start: number, end: number) => {
		for (let i = start; i < end; i += 1) {
			escapeAt(i);
		}
	};

	const tokens = manager.instance.Lexer.lexInline(coreText, manager.instance.defaults);
	const keepWholeLiteralHtml =
		tokens.some((token) => token.type === 'html') && isLiteralText(coreText, manager);

	if (!keepWholeLiteralHtml) {
		let offset = 0;

		for (const token of tokens) {
			const start = offset;
			const end = start + token.raw.length;
			offset = end;

			if (token.type === 'link' && token.raw === token.text) {
				// Leave bare GFM autolinks unescaped so URLs do not gain literal backslashes.
				continue;
			}

			if (token.type === 'text') {
				for (const entityMatch of token.raw.matchAll(ENTITY_RE)) {
					if (entityMatch.index !== undefined) {
						escapeAt(start + entityMatch.index, '&amp;');
					}
				}
				continue;
			}

			if (token.type === 'html') {
				if (!isLiteralText(`Before ${token.raw} after`, manager)) {
					for (let i = start; i < end; i += 1) {
						if (coreText[i] === '<' || coreText[i] === '>') {
							escapeAt(i);
						}
					}
					for (const entityMatch of token.raw.matchAll(ENTITY_RE)) {
						if (entityMatch.index !== undefined) {
							escapeAt(start + entityMatch.index, '&amp;');
						}
					}
				}
				continue;
			}

			escapeRange(start, end);
		}
	}

	const hasMarks = !!node.marks?.length;
	const previousNode = siblings?.[index - 1];
	const nextNode = siblings?.[index + 1];

	// Literal delimiters must not fuse with adjacent mark syntax.
	if (
		(hasMarks || (!!previousNode?.marks?.length && leadingWs.length === 0)) &&
		/^[\\`*_[\]~]/.test(coreText[0])
	) {
		escapeAt(0);
	}
	if (
		(hasMarks || (!!nextNode?.marks?.length && trailingWs.length === 0)) &&
		/[\\`*_[\]~]$/.test(coreText[coreText.length - 1])
	) {
		escapeAt(coreText.length - 1);
	}

	if (node.marks?.some((mark) => mark.type === 'link')) {
		for (let i = 0; i < coreText.length; i += 1) {
			if (coreText[i] === '[' || coreText[i] === ']') {
				escapeAt(i);
			}
		}
	}

	if (parentNode?.type === 'paragraph') {
		const hasNewlineInLeadingWs = leadingWs.includes('\n');
		const indentAfterNewline = hasNewlineInLeadingWs
			? leadingWs.slice(leadingWs.lastIndexOf('\n') + 1)
			: leadingWs;
		const isLineStartNode =
			index === 0 || previousNode?.type === 'hardBreak' || hasNewlineInLeadingWs;
		const startsAtLineStart =
			!hasMarks && isLineStartNode && /^[ \t]{0,3}$/.test(indentAfterNewline);
		const followingLineText = `${trailingWs}${nextNode?.type === 'text' ? (nextNode.text ?? '') : ''}`;

		escapeLineStartBlocks(coreText, startsAtLineStart, followingLineText, escapeAt, escapeRange);
	}

	return `${leadingWs}${chars.join('')}${trailingWs}`;
}
