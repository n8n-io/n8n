import { callOrReturn, getExtensionField, type JSONContent } from '@tiptap/core';
import { Markdown, type MarkdownManager } from '@tiptap/markdown';

type EncodeTextMethod = (text: string, node: JSONContent, parentNode?: JSONContent) => string;

interface ManagerWithEncodeText extends MarkdownManager {
	encodeTextForMarkdown: EncodeTextMethod;
}

const SPECIAL_CHAR_RE = /[\\`*_[\]~<>&]/;

function hasEncodeTextMethod(manager: MarkdownManager): manager is ManagerWithEncodeText {
	return typeof Reflect.get(manager, 'encodeTextForMarkdown') === 'function';
}

function parsesAsPlainText(
	markdown: string,
	expectedText: string,
	manager: MarkdownManager,
): boolean {
	const blocks = manager.parse(markdown).content;
	const content = blocks?.[0]?.content;

	return (
		blocks?.length === 1 &&
		blocks[0].type === 'paragraph' &&
		Array.isArray(content) &&
		content.every((child) => child.type === 'text' && !child.marks?.length) &&
		content.map((child) => child.text).join('') === expectedText
	);
}

function encodeInline(
	text: string,
	manager: MarkdownManager,
	defaultEncode: (value: string) => string,
): { out: string; verifiedPlain: boolean } {
	if (!SPECIAL_CHAR_RE.test(text) || parsesAsPlainText(text, text, manager)) {
		return { out: text, verifiedPlain: true };
	}

	const tokens = manager.instance.Lexer.lexInline(text, manager.instance.defaults);

	const out = tokens
		.map((token) => {
			if (token.type === 'link' && token.raw === token.text) return token.raw;
			if (
				(token.type === 'text' || token.type === 'html') &&
				(!SPECIAL_CHAR_RE.test(token.raw) ||
					parsesAsPlainText(`a ${token.raw} b`, `a ${token.raw} b`, manager))
			) {
				return token.raw;
			}
			return defaultEncode(token.raw);
		})
		.join('');

	return { out, verifiedPlain: false };
}

function escapeLeadingBlockSyntax(line: string, defaultEncode: (value: string) => string): string {
	return line.replace(
		/^([ \t]{0,3})([`~*_>[<&]+)/,
		(_match, indent: string, run: string) => `${indent}${run === '>' ? '\\>' : defaultEncode(run)}`,
	);
}

function encodeMarkdownText(
	rawText: string,
	node: JSONContent,
	parentNode: JSONContent | undefined,
	manager: MarkdownManager,
	defaultEncode: (value: string) => string,
): string {
	if (!SPECIAL_CHAR_RE.test(rawText)) return rawText;

	const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(rawText);
	const leadingWs = match?.[1] ?? '';
	const coreText = match?.[2] ?? '';
	const trailingWs = match?.[3] ?? '';
	if (!coreText) return rawText;

	const siblings = Array.isArray(parentNode?.content) ? parentNode.content : undefined;
	const index = siblings ? siblings.indexOf(node) : 0;
	const prev = index > 0 ? siblings?.[index - 1] : undefined;
	const next = index >= 0 ? siblings?.[index + 1] : undefined;
	const hasMarks = !!node.marks?.length;
	const isLineStartNode = index <= 0 || prev?.type === 'hardBreak' || leadingWs.includes('\n');
	const following = next?.type === 'text' ? `${trailingWs}${next.text ?? ''}` : '';

	let encoded = coreText
		.split('\n')
		.map((line, lineIndex) => {
			const result = encodeInline(line, manager, defaultEncode);
			let out = result.out;
			if (parentNode?.type === 'paragraph' && !hasMarks && (lineIndex > 0 || isLineStartNode)) {
				const probe = lineIndex === 0 ? `${out}${following}` : out;
				const expected = lineIndex === 0 ? `${line}${following}` : line;
				if (
					!(result.verifiedPlain && probe === line) &&
					!parsesAsPlainText(probe, expected, manager)
				) {
					out = escapeLeadingBlockSyntax(out, defaultEncode);
				}
			}
			return out;
		})
		.join('\n');

	// Literal delimiters must not fuse with adjacent mark syntax.
	if ((hasMarks || (!!prev?.marks?.length && !leadingWs)) && /^[\\`*_[\]~]/.test(encoded)) {
		encoded = encoded.replace(/^([\\`*_[\]~])\1*/, (run) => defaultEncode(run));
	}
	if ((hasMarks || (!!next?.marks?.length && !trailingWs)) && /[\\`*_[\]~]$/.test(encoded)) {
		encoded = encoded.replace(
			/(^|[^\\])((?:\\\\)*)(\\|([`*_[\]~])\4*)$/,
			(_match, prefix: string, backslashes: string, run: string) =>
				`${prefix}${backslashes}${defaultEncode(run)}`,
		);
	}
	if (node.marks?.some((mark) => mark.type === 'link')) {
		encoded = encoded.replace(/(^|[^\\])((?:\\\\)*)([[\]])/g, '$1$2\\$3');
	}

	return `${leadingWs}${encoded}${trailingWs}`;
}

export const MarkdownWithMinimalEscapes = Markdown.extend({
	onBeforeCreate(event) {
		this.parent?.(event);
		const manager = this.editor.markdown;
		if (!manager || !hasEncodeTextMethod(manager)) return;

		const codeTypes = new Set(
			this.editor.extensionManager.extensions
				.filter((extension) => callOrReturn(getExtensionField(extension, 'code')))
				.map((extension) => extension.name),
		);
		const baseEncodeText = manager.encodeTextForMarkdown.bind(manager);
		const defaultEncode = (value: string) => baseEncodeText(value, { type: 'text', text: value });

		manager.encodeTextForMarkdown = (text, node, parentNode) => {
			const isCode =
				(parentNode?.type !== undefined && codeTypes.has(parentNode.type)) ||
				node.marks?.some((mark) => codeTypes.has(mark.type));
			if (isCode) return text;

			return encodeMarkdownText(text, node, parentNode, manager, defaultEncode);
		};
	},
});
