import {
	callOrReturn,
	createDocument,
	getExtensionField,
	getSchema,
	type JSONContent,
} from '@tiptap/core';
import { Markdown, type MarkdownManager } from '@tiptap/markdown';
import type { Node as ProseMirrorNode, Schema } from '@tiptap/pm/model';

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

// Matches HTML block openers (CommonMark types 1–6) that Marked treats as raw HTML blocks.
const LINE_START_HTML_BLOCK_RE =
	/^<(?:!--|\?|![a-z]|!\[cdata\[|\/?(?:script|pre|style|textarea|address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$))/i;

// Matches CommonMark link reference definitions (`[label]: url`), excluding plain notes like `[NOTE]: do this`.
const LINK_REF_DEF_RE =
	/^\[(?:\\[\s\S]|[^[\]\\])+\]: *(?:\n[ \t]*)?(?:[^<\s][^\s]*|<[^\n>]*>)(?:[ \t]*(?:"(?:\\"?|[^"\\])*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*(?:\n|$)/;

const MAX_REPAIR_CHECKS = 64;

interface TextAnalysisOptions {
	escapeStart: boolean;
	escapeEnd: boolean;
	escapeLinkBrackets: boolean;
	isBlockParagraph: boolean;
	startsAtLineStart: boolean;
	startsBulletListItem: boolean;
}

interface TextNodeAnalysis {
	coreText: string;
	chars: string[];
	minimalText: string;
	strictText?: string;
	candidateIndices: number[];
}

interface EscapeSite {
	node: JSONContent;
	charIndex: number;
}

interface RenderSession {
	analyses: Map<JSONContent, TextNodeAnalysis>;
	strict: boolean;
	extraByNode: ReadonlyMap<JSONContent, ReadonlySet<number>>;
}

const EMPTY_EXTRA_MAP: ReadonlyMap<JSONContent, ReadonlySet<number>> = new Map();

function isSpecialChar(char: string): boolean {
	return Object.hasOwn(SPECIAL_CHAR_ESCAPES, char);
}

function escapeSpecialChar(char: string): string {
	return SPECIAL_CHAR_ESCAPES[char] ?? char;
}

function isLiteralText(text: string, manager: MarkdownManager): boolean {
	const blocks = manager.parse(text).content;
	const content = blocks?.[0]?.content;
	return (
		blocks?.length === 1 &&
		blocks[0].type === 'paragraph' &&
		Array.isArray(content) &&
		content.every((node) => node.type === 'text' && !node.marks?.length) &&
		content.map((node) => node.text).join('') === text
	);
}

function escapeLineStartBlocks(
	text: string,
	escapeAt: (index: number, replacement?: string) => void,
	escapeRange: (start: number, end: number) => void,
	startsAtLineStart: boolean,
	startsBulletListItem: boolean,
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

			const fenceMatch = /^(`{3,}|~{3,})/.exec(rest);
			if (fenceMatch) {
				escapeRange(contentStart, contentStart + fenceMatch[1].length);
			} else if (/^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(rest)) {
				escapeRange(contentStart, lineEnd);
			} else if (/^\*(?=\s|$)/.test(rest)) {
				escapeAt(contentStart);
			} else if (/^>/.test(rest)) {
				escapeAt(contentStart, '\\>');
			} else if (LINK_REF_DEF_RE.test(text.slice(contentStart))) {
				escapeAt(contentStart);
			} else if (LINE_START_HTML_BLOCK_RE.test(rest)) {
				escapeAt(contentStart);
			} else if (startsBulletListItem && lineStart === 0 && /^\[[ xX]\](?:\s|$)/.test(rest)) {
				escapeAt(contentStart);
			}
		}

		if (nextNewline === -1) break;
		lineStart = nextNewline + 1;
	}
}

function analyzeText(
	text: string,
	manager: MarkdownManager,
	options: TextAnalysisOptions,
): TextNodeAnalysis {
	const chars = text.split('');
	const autolinkIndices = new Set<number>();

	const escapeAt = (index: number, replacement?: string) => {
		if (index < 0 || index >= text.length) return;
		if (replacement !== undefined) {
			chars[index] = replacement;
		} else if (isSpecialChar(text[index])) {
			chars[index] = escapeSpecialChar(text[index]);
		}
	};

	const escapeRange = (start: number, end: number) => {
		for (let i = start; i < end; i += 1) {
			escapeAt(i);
		}
	};

	const tokens = manager.instance.Lexer.lexInline(text, manager.instance.defaults);
	const keepWholeLiteralHtml =
		tokens.some((token) => token.type === 'html') && isLiteralText(text, manager);

	if (!keepWholeLiteralHtml) {
		let offset = 0;
		for (const token of tokens) {
			const start = offset;
			const end = start + token.raw.length;
			offset = end;

			if (token.type === 'link' && token.raw === token.text) {
				// Escaping inside a bare GFM autolink inserts literal backslashes into the URL.
				if (!options.escapeLinkBrackets) {
					for (let i = start; i < end; i += 1) {
						autolinkIndices.add(i);
					}
				}
				continue;
			}

			if (token.type === 'text') {
				for (const match of token.raw.matchAll(/&(?:lt|gt|quot|amp);/g)) {
					if (match.index !== undefined) {
						escapeAt(start + match.index, '&amp;');
					}
				}
				continue;
			}

			if (token.type === 'html') {
				if (!isLiteralText(`Before ${token.raw} after`, manager)) {
					for (let i = start; i < end; i += 1) {
						if (text[i] === '<' || text[i] === '>') {
							escapeAt(i);
						}
					}
					for (const match of token.raw.matchAll(/&(?:lt|gt|quot|amp);/g)) {
						if (match.index !== undefined) {
							escapeAt(start + match.index, '&amp;');
						}
					}
				}
				continue;
			}

			escapeRange(start, end);
		}
	}

	// Literal delimiters must not join the markup of an adjacent mark.
	if (options.escapeStart && text.length > 0 && /^[\\`*_[\]~]/.test(text[0])) {
		escapeAt(0);
	}
	if (options.escapeEnd && text.length > 0 && /[\\`*_[\]~]$/.test(text[text.length - 1])) {
		escapeAt(text.length - 1);
	}

	if (options.escapeLinkBrackets) {
		for (let i = 0; i < text.length; i += 1) {
			if (text[i] === '[' || text[i] === ']') {
				escapeAt(i);
			}
		}
	}

	if (options.isBlockParagraph) {
		escapeLineStartBlocks(
			text,
			escapeAt,
			escapeRange,
			options.startsAtLineStart,
			options.startsBulletListItem,
		);
	}

	const candidateIndices: number[] = [];
	for (let i = 0; i < text.length; i += 1) {
		if (chars[i] === text[i] && isSpecialChar(text[i]) && !autolinkIndices.has(i)) {
			candidateIndices.push(i);
		}
	}

	return {
		coreText: text,
		chars,
		minimalText: chars.join(''),
		candidateIndices,
	};
}

function getStrictText(analysis: TextNodeAnalysis): string {
	if (analysis.strictText === undefined) {
		if (analysis.candidateIndices.length === 0) {
			analysis.strictText = analysis.minimalText;
		} else {
			const chars = analysis.chars.slice();
			for (const index of analysis.candidateIndices) {
				chars[index] = escapeSpecialChar(analysis.coreText[index]);
			}
			analysis.strictText = chars.join('');
		}
	}
	return analysis.strictText;
}

function renderAnalysis(
	node: JSONContent,
	analysis: TextNodeAnalysis,
	session: RenderSession,
): string {
	if (session.strict) {
		return getStrictText(analysis);
	}
	const extra = session.extraByNode.get(node);
	if (!extra || extra.size === 0) {
		return analysis.minimalText;
	}
	const chars = analysis.chars.slice();
	for (const index of extra) {
		chars[index] = escapeSpecialChar(analysis.coreText[index]);
	}
	return chars.join('');
}

function toVerifiableDoc(node: JSONContent, schema: Schema): JSONContent | null {
	if (node.type !== 'doc') return null;
	const content = node.content ?? [];
	if (content.length === 0) return { type: 'doc', content: [] };
	const isInlineOnly = content.every(
		(child) => child.type !== undefined && schema.nodes[child.type]?.isInline,
	);
	return isInlineOnly ? { type: 'doc', content: [{ type: 'paragraph', content }] } : node;
}

function toPmNode(doc: JSONContent, schema: Schema): ProseMirrorNode | null {
	try {
		return createDocument(doc, schema);
	} catch {
		return null;
	}
}

function parseToPmNode(
	markdown: string,
	manager: MarkdownManager,
	schema: Schema,
): ProseMirrorNode | null {
	try {
		return createDocument(manager.parse(markdown), schema);
	} catch {
		return null;
	}
}

function collectSites(
	node: JSONContent,
	analyses: ReadonlyMap<JSONContent, TextNodeAnalysis>,
	sites: EscapeSite[] = [],
): EscapeSite[] {
	const analysis = analyses.get(node);
	if (analysis) {
		for (const charIndex of analysis.candidateIndices) {
			sites.push({ node, charIndex });
		}
	}
	if (Array.isArray(node.content)) {
		for (const child of node.content) {
			collectSites(child, analyses, sites);
		}
	}
	return sites;
}

function toExtraByNode(sites: Iterable<EscapeSite>): Map<JSONContent, Set<number>> {
	const extraByNode = new Map<JSONContent, Set<number>>();
	for (const { node, charIndex } of sites) {
		let indices = extraByNode.get(node);
		if (!indices) {
			indices = new Set<number>();
			extraByNode.set(node, indices);
		}
		indices.add(charIndex);
	}
	return extraByNode;
}

// Finds a minimal subset of unescaped sites whose escaping satisfies `passes`.
// Precondition: `passes(all sites)` is true. If the check budget runs out, returns
// the remaining unsearched candidates so the invariant `passes(result)` still holds.
function findMinimalEscapes(
	sites: EscapeSite[],
	passes: (escaped: EscapeSite[]) => boolean,
): EscapeSite[] {
	let remainingChecks = MAX_REPAIR_CHECKS;

	const check = (escaped: EscapeSite[]): boolean => {
		if (remainingChecks <= 0) return false;
		remainingChecks -= 1;
		return passes(escaped);
	};

	const solve = (
		required: EscapeSite[],
		candidates: EscapeSite[],
		requiredAlreadyFailed: boolean,
	): EscapeSite[] => {
		if (candidates.length === 0) return [];
		if (remainingChecks <= 0) return candidates;
		if (!requiredAlreadyFailed && check(required)) return [];
		if (candidates.length === 1) return candidates;

		const mid = Math.ceil(candidates.length / 2);
		const left = candidates.slice(0, mid);
		const right = candidates.slice(mid);

		const neededRight = solve([...required, ...left], right, false);
		const neededLeft = solve(
			[...required, ...neededRight],
			left,
			requiredAlreadyFailed && neededRight.length === 0,
		);

		return [...neededLeft, ...neededRight];
	};

	return solve([], sites, true);
}

export const MarkdownWithMinimalEscapes = Markdown.extend({
	onBeforeCreate(event) {
		this.parent?.(event);
		const manager = this.editor.markdown;
		if (!manager) return;

		const codeTypes = new Set(
			this.editor.extensionManager.extensions
				.filter((extension) => callOrReturn(getExtensionField(extension, 'code')))
				.map((extension) => extension.name),
		);
		const isCode = (node: JSONContent, parent?: JSONContent) =>
			(parent?.type !== undefined && codeTypes.has(parent.type)) ||
			node.marks?.some((mark) => codeTypes.has(mark.type));

		let cachedSchema: Schema | undefined;
		const getEditorSchema = (): Schema => {
			if (this.editor.schema) return this.editor.schema;
			cachedSchema ??= getSchema(this.editor.extensionManager.baseExtensions);
			return cachedSchema;
		};

		const bulletListFirstParagraphs = new WeakSet<JSONContent>();
		const tableCellParagraphs = new WeakSet<JSONContent>();
		let activeSession: RenderSession | null = null;

		const getOrAnalyze = (
			node: JSONContent,
			coreText: string,
			options: TextAnalysisOptions,
		): TextNodeAnalysis => {
			if (activeSession) {
				const cached = activeSession.analyses.get(node);
				if (cached) return cached;
				const analysis = analyzeText(coreText, manager, options);
				activeSession.analyses.set(node, analysis);
				return analysis;
			}
			return analyzeText(coreText, manager, options);
		};

		const encodeTextNode = (
			node: JSONContent,
			coreText: string,
			options: TextAnalysisOptions,
		): string => {
			const analysis = getOrAnalyze(node, coreText, options);
			return activeSession ? renderAnalysis(node, analysis, activeSession) : analysis.minimalText;
		};

		const splitAndEncodeText = (
			node: JSONContent,
			parent: JSONContent | undefined,
			siblings?: JSONContent[],
			index = 0,
		): { leadingWs: string; encoded: string; trailingWs: string } | null => {
			const rawText = node.text ?? '';
			const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(rawText);
			const leadingWs = match?.[1] ?? '';
			const coreText = match?.[2] ?? '';
			const trailingWs = match?.[3] ?? '';
			if (!coreText) return null;

			const hasMarks = !!node.marks?.length;
			const isBlockParagraph = parent?.type === 'paragraph' && !tableCellParagraphs.has(parent);
			const hasNewlineInLeadingWs = leadingWs.includes('\n');
			const indentAfterNewline = hasNewlineInLeadingWs
				? leadingWs.slice(leadingWs.lastIndexOf('\n') + 1)
				: leadingWs;
			const previousNode = siblings?.[index - 1];
			const nextNode = siblings?.[index + 1];
			const isLineStartNode =
				index === 0 || previousNode?.type === 'hardBreak' || hasNewlineInLeadingWs;

			return {
				leadingWs,
				encoded: encodeTextNode(node, coreText, {
					escapeStart: hasMarks || (!!previousNode?.marks?.length && leadingWs.length === 0),
					escapeEnd: hasMarks || (!!nextNode?.marks?.length && trailingWs.length === 0),
					escapeLinkBrackets: !!node.marks?.some((mark) => mark.type === 'link'),
					isBlockParagraph,
					startsAtLineStart:
						isBlockParagraph &&
						!hasMarks &&
						isLineStartNode &&
						/^[ \t]{0,3}$/.test(indentAfterNewline),
					startsBulletListItem:
						parent !== undefined &&
						bulletListFirstParagraphs.has(parent) &&
						index === 0 &&
						!hasMarks &&
						!hasNewlineInLeadingWs &&
						/^[ \t]{0,3}$/.test(leadingWs),
				}),
				trailingWs,
			};
		};

		const baseRenderNode = manager.renderNodeToMarkdown.bind(manager);
		manager.renderNodeToMarkdown = (node, parent, ...args) => {
			if (
				node.type === 'listItem' &&
				parent?.type === 'bulletList' &&
				node.content?.[0]?.type === 'paragraph'
			) {
				bulletListFirstParagraphs.add(node.content[0]);
			} else if (node.type === 'table' && Array.isArray(node.content)) {
				for (const row of node.content) {
					for (const cell of row.content ?? []) {
						for (const child of cell.content ?? []) {
							if (child.type === 'paragraph') {
								tableCellParagraphs.add(child);
							}
						}
					}
				}
			}

			if (node.type === 'text' && !isCode(node, parent)) {
				const parts = splitAndEncodeText(node, parent);
				return parts ? `${parts.leadingWs}${parts.encoded}${parts.trailingWs}` : (node.text ?? '');
			}

			return baseRenderNode(node, parent, ...args);
		};

		const baseRenderNodes = manager.renderNodes.bind(manager);

		// Tiptap handles text before extension renderers. Bypass its blanket text encoder.
		manager.renderNodes = (nodes, parent, ...args) => {
			if (
				!Array.isArray(nodes) ||
				!nodes.some((node) => node.type === 'text' && !isCode(node, parent))
			) {
				return baseRenderNodes(nodes, parent, ...args);
			}

			let prefix = 'n8nMarkdownText';
			const json = JSON.stringify(nodes);
			while (json.includes(prefix)) prefix += 'x';
			const replacements: string[] = [];

			const protectText = (node: JSONContent, index: number): JSONContent => {
				if (node.type === 'text' && node.text && !isCode(node, parent)) {
					const parts = splitAndEncodeText(node, parent, nodes, index);
					if (!parts) return node;

					const placeholder = `${prefix}${replacements.length}End`;
					replacements.push(parts.encoded);

					// Keep edge spaces so Tiptap can place mark delimiters correctly.
					return {
						...node,
						text: `${parts.leadingWs}${placeholder}${parts.trailingWs}`,
					};
				}

				return node;
			};

			// Restore text before parent renderers format tables or indent lists.
			return baseRenderNodes(nodes.map(protectText), parent, ...args).replace(
				new RegExp(`${prefix}(\\d+)End`, 'g'),
				(_placeholder, index: string) => replacements[Number(index)],
			);
		};

		const baseSerialize = manager.serialize.bind(manager);
		manager.serialize = (docOrContent: JSONContent) => {
			if (!docOrContent) return '';

			const previousSession = activeSession;
			const analyses = new Map<JSONContent, TextNodeAnalysis>();

			const renderWith = (
				target: JSONContent,
				strict: boolean,
				extraByNode: ReadonlyMap<JSONContent, ReadonlySet<number>> = EMPTY_EXTRA_MAP,
			): string => {
				activeSession = { analyses, strict, extraByNode };
				return baseSerialize(target);
			};

			try {
				const minimalMd = renderWith(docOrContent, false);
				const allSites = collectSites(docOrContent, analyses);
				if (allSites.length === 0) return minimalMd;

				const schema = getEditorSchema();
				const verifiableDoc = toVerifiableDoc(docOrContent, schema);
				if (!verifiableDoc) return minimalMd;

				const sourcePm = toPmNode(verifiableDoc, schema);
				const parsedMinimal = parseToPmNode(minimalMd, manager, schema);
				if (sourcePm && parsedMinimal?.eq(sourcePm)) {
					return minimalMd;
				}

				const strictMd = renderWith(docOrContent, true);
				const parsedStrict = parseToPmNode(strictMd, manager, schema);
				if (!parsedStrict || parsedMinimal?.eq(parsedStrict)) {
					return minimalMd;
				}

				const matchesDocTarget = (md: string): boolean => {
					const parsed = parseToPmNode(md, manager, schema);
					return (
						parsed !== null &&
						((sourcePm !== null && parsed.eq(sourcePm)) || parsed.eq(parsedStrict))
					);
				};

				// Repair failing top-level blocks individually so unrelated blocks keep zero extra escapes.
				const repairedSites: EscapeSite[] = [];
				const blocks =
					docOrContent.type === 'doc' &&
					verifiableDoc === docOrContent &&
					Array.isArray(docOrContent.content)
						? docOrContent.content
						: [];

				if (blocks.length > 1) {
					for (const block of blocks) {
						const blockSites = collectSites(block, analyses);
						if (blockSites.length === 0) continue;

						const blockDoc: JSONContent = { type: 'doc', content: [block] };
						const minBlockMd = renderWith(blockDoc, false);
						const blockSourcePm = toPmNode(blockDoc, schema);
						const parsedMinBlock = parseToPmNode(minBlockMd, manager, schema);
						if (blockSourcePm && parsedMinBlock?.eq(blockSourcePm)) continue;

						const strictBlockMd = renderWith(blockDoc, true);
						const parsedStrictBlock = parseToPmNode(strictBlockMd, manager, schema);
						if (!parsedStrictBlock || parsedMinBlock?.eq(parsedStrictBlock)) continue;

						const blockFixes = findMinimalEscapes(blockSites, (escaped) => {
							const candidateMd = renderWith(blockDoc, false, toExtraByNode(escaped));
							const parsed = parseToPmNode(candidateMd, manager, schema);
							return (
								parsed !== null &&
								((blockSourcePm !== null && parsed.eq(blockSourcePm)) ||
									parsed.eq(parsedStrictBlock))
							);
						});
						repairedSites.push(...blockFixes);
					}
				}

				if (repairedSites.length > 0) {
					const repairedMd = renderWith(docOrContent, false, toExtraByNode(repairedSites));
					if (matchesDocTarget(repairedMd)) {
						return repairedMd;
					}
				}

				const fullFixes = findMinimalEscapes(allSites, (escaped) =>
					matchesDocTarget(renderWith(docOrContent, false, toExtraByNode(escaped))),
				);
				const finalMd = renderWith(docOrContent, false, toExtraByNode(fullFixes));
				return matchesDocTarget(finalMd) ? finalMd : strictMd;
			} finally {
				activeSession = previousSession;
			}
		};
	},
});
