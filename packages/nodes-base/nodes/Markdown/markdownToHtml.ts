import MarkdownIt from 'markdown-it';
import emojiPlugin from 'markdown-it-emoji';
import type Token from 'markdown-it/lib/token.mjs';

export interface MarkdownToHtmlOptions {
	openLinksInNewWindow?: boolean;
	simplifiedAutoLink?: boolean;
	backslashEscapesHTMLTags?: boolean;
	completeHTMLDocument?: boolean;
	customizedHeaderId?: boolean;
	emoji?: boolean;
	encodeEmails?: boolean;
	excludeTrailingPunctuationFromURLs?: boolean;
	ghCodeBlocks?: boolean;
	ghCompatibleHeaderId?: boolean;
	ghMentions?: boolean;
	ghMentionsLink?: string;
	tasklists?: boolean;
	headerLevelStart?: number;
	requireSpaceBeforeHeadingText?: boolean;
	literalMidWordAsterisks?: boolean;
	literalMidWordUnderscores?: boolean;
	noHeaderId?: boolean;
	parseImgDimensions?: boolean;
	prefixHeaderId?: string | boolean;
	rawHeaderId?: boolean;
	rawPrefixHeaderId?: boolean;
	simpleLineBreaks?: boolean;
	smartIndentationFix?: boolean;
	disableForced4SpacesIndentedSublists?: boolean;
	splitAdjacentBlockquotes?: boolean;
	strikethrough?: boolean;
	tables?: boolean;
	tablesHeaderId?: boolean;
}

const DEFAULT_MENTION_LINK = 'https://github.com/{u}';

function encodeEmailToEntities(email: string): string {
	let encoded = '';
	for (let i = 0; i < email.length; i++) {
		encoded += `&#${email.charCodeAt(i)};`;
	}
	return encoded;
}

function slugifyHeaderId(
	rawText: string,
	options: MarkdownToHtmlOptions,
	customId?: string,
): string {
	const rawPrefix =
		typeof options.prefixHeaderId === 'string'
			? options.prefixHeaderId
			: options.prefixHeaderId === true
				? 'section'
				: '';

	const base = customId ?? rawText;

	const cleanSegment = (value: string): string => {
		if (options.rawHeaderId) {
			return value.replace(/['"]/g, '').replace(/\s+/g, '-').toLowerCase();
		}
		if (options.ghCompatibleHeaderId) {
			return value
				.trim()
				.toLowerCase()
				.replace(/[^\p{L}\p{N}\s_-]/gu, '')
				.replace(/\s+/g, '-');
		}
		return value.toLowerCase().replace(/[^\w]/g, '');
	};

	const prefix = options.rawPrefixHeaderId ? rawPrefix : cleanSegment(rawPrefix);
	const body = customId !== undefined ? customId.trim() : cleanSegment(base);

	return `${prefix}${body}`;
}

function extractInlineText(token: Token): string {
	if (!token.children) return token.content;
	let text = '';
	for (const child of token.children) {
		if (child.type === 'text' || child.type === 'code_inline') {
			text += child.content;
		} else if (child.type === 'softbreak' || child.type === 'hardbreak') {
			text += ' ';
		}
	}
	return text;
}

const HTML_BLOCK_END_PATTERNS: Record<string, RegExp> = {
	pre: /<\/pre>/i,
	script: /<\/script>/i,
	style: /<\/style>/i,
	textarea: /<\/textarea>/i,
};

function preprocessOutsideFences(input: string, transformLine: (line: string) => string): string {
	const lines = input.split('\n');
	let fenceChar = '';
	let fenceLen = 0;
	let htmlBlockEnd: RegExp | null = null;
	const result: string[] = [];

	for (const line of lines) {
		if (!htmlBlockEnd) {
			const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
			if (fenceMatch) {
				const marker = fenceMatch[1];
				if (!fenceChar) {
					fenceChar = marker[0];
					fenceLen = marker.length;
				} else if (
					marker[0] === fenceChar &&
					marker.length >= fenceLen &&
					/^\s*$/.test(line.slice(fenceMatch[0].length))
				) {
					fenceChar = '';
					fenceLen = 0;
				}
				result.push(line);
				continue;
			}
		}

		if (fenceChar) {
			result.push(line);
			continue;
		}

		if (htmlBlockEnd) {
			result.push(line);
			if (htmlBlockEnd.test(line)) {
				htmlBlockEnd = null;
			}
			continue;
		}

		const rawHtmlOpen = /^ {0,3}<(pre|script|style|textarea)(?=[\s>]|$)/i.exec(line);
		if (rawHtmlOpen) {
			const endTag = HTML_BLOCK_END_PATTERNS[rawHtmlOpen[1].toLowerCase()];
			if (endTag && !endTag.test(line)) {
				htmlBlockEnd = endTag;
			}
			result.push(line);
			continue;
		}
		if (/^ {0,3}<!--/.test(line)) {
			if (!/-->/.test(line)) {
				htmlBlockEnd = /-->/;
			}
			result.push(line);
			continue;
		}

		result.push(transformLine(line));
	}
	return result.join('\n');
}

function transformOutsideCodeSpans(line: string, transform: (segment: string) => string): string {
	let output = '';
	let i = 0;
	let plainStart = 0;

	while (i < line.length) {
		if (line[i] === '`') {
			let tickCount = 0;
			while (i + tickCount < line.length && line[i + tickCount] === '`') {
				tickCount++;
			}
			const closingIndex = line.indexOf('`'.repeat(tickCount), i + tickCount);
			if (closingIndex !== -1) {
				if (plainStart < i) {
					output += transform(line.slice(plainStart, i));
				}
				const end = closingIndex + tickCount;
				output += line.slice(i, end);
				i = end;
				plainStart = i;
				continue;
			}
			i += tickCount;
			continue;
		}
		i++;
	}

	if (plainStart < line.length) {
		output += transform(line.slice(plainStart));
	}
	return output;
}

function preprocessMarkdown(markdown: string, options: MarkdownToHtmlOptions): string {
	let text = markdown;

	if (options.smartIndentationFix) {
		text = preprocessOutsideFences(text, (line) => {
			if (/^ {1,3}\S/.test(line) && !/^ {1,3}(?:[-*+]|\d+\.)\s/.test(line)) {
				return line.replace(/^ {1,3}/, '');
			}
			return line;
		});
	}

	if (!options.requireSpaceBeforeHeadingText) {
		text = preprocessOutsideFences(text, (line) =>
			line.replace(/^( {0,3}#{1,6})([^\s#])/, '$1 $2'),
		);
	}

	if (options.backslashEscapesHTMLTags) {
		text = preprocessOutsideFences(text, (line) =>
			transformOutsideCodeSpans(line, (segment) =>
				segment.replace(/\\<(\/?[a-zA-Z][^>\n]*)>/g, '&lt;$1&gt;'),
			),
		);
	}

	if (options.literalMidWordAsterisks) {
		text = preprocessOutsideFences(text, (line) =>
			transformOutsideCodeSpans(line, (segment) => segment.replace(/(?<=\w)\*(?=\w)/g, '\\*')),
		);
	}

	if (options.parseImgDimensions) {
		text = preprocessOutsideFences(text, (line) =>
			transformOutsideCodeSpans(line, (segment) =>
				segment.replace(
					/!\[([^\]]*)\]\((\S+)\s+=(\d+(?:px|em|rem|%)?|\*)x(\d+(?:px|em|rem|%)?|\*)\)/g,
					'![$1]($2 "__n8n_dim__$3x$4")',
				),
			),
		);
	}

	if (options.splitAdjacentBlockquotes) {
		const lines = text.split('\n');
		let fenceChar = '';
		let fenceLen = 0;
		const out: string[] = [];
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
			if (fenceMatch) {
				const marker = fenceMatch[1];
				if (!fenceChar) {
					fenceChar = marker[0];
					fenceLen = marker.length;
				} else if (
					marker[0] === fenceChar &&
					marker.length >= fenceLen &&
					/^\s*$/.test(line.slice(fenceMatch[0].length))
				) {
					fenceChar = '';
					fenceLen = 0;
				}
				out.push(line);
				continue;
			}
			out.push(line);
			if (
				!fenceChar &&
				line.startsWith('>') &&
				i + 2 < lines.length &&
				lines[i + 1].trim() === ''
			) {
				let next = i + 1;
				while (next < lines.length && lines[next].trim() === '') next++;
				if (next < lines.length && lines[next].startsWith('>')) {
					out.push('', '<!-- -->', '');
					i = next - 1;
				}
			}
		}
		text = out.join('\n');
	}

	return text;
}

function applyHeadingRules(md: MarkdownIt, options: MarkdownToHtmlOptions): void {
	const levelStart =
		typeof options.headerLevelStart === 'number' && options.headerLevelStart >= 1
			? Math.floor(options.headerLevelStart)
			: 1;

	md.core.ruler.push('n8n_headings', (state) => {
		const seenIds = new Map<string, number>();

		for (let i = 0; i < state.tokens.length; i++) {
			const token = state.tokens[i];
			if (token.type !== 'heading_open') continue;

			const currentLevel = Number(token.tag.slice(1));
			if (levelStart > 1 && Number.isFinite(currentLevel)) {
				const shifted = Math.min(6, currentLevel + levelStart - 1);
				token.tag = `h${shifted}`;
				for (let j = i + 1; j < state.tokens.length; j++) {
					if (state.tokens[j].type === 'heading_close') {
						state.tokens[j].tag = `h${shifted}`;
						break;
					}
				}
			}

			const inlineToken = state.tokens[i + 1];
			if (!inlineToken || inlineToken.type !== 'inline') continue;

			let customId: string | undefined;
			if (options.customizedHeaderId && inlineToken.children && inlineToken.children.length > 0) {
				const lastChild = inlineToken.children[inlineToken.children.length - 1];
				if (lastChild.type === 'text') {
					const match = /\s*\{#?([^{}\s]+)\}\s*$/.exec(lastChild.content);
					if (match) {
						customId = match[1];
						lastChild.content = lastChild.content.slice(0, match.index);
					}
				}
			}

			if (!options.noHeaderId) {
				const headingText = extractInlineText(inlineToken);
				const baseId = slugifyHeaderId(headingText, options, customId);
				if (baseId) {
					const count = seenIds.get(baseId) ?? 0;
					seenIds.set(baseId, count + 1);
					const uniqueId = count === 0 ? baseId : `${baseId}-${count}`;
					token.attrSet('id', uniqueId);
				}
			}
		}
	});
}

function applyTableHeaderIdRule(md: MarkdownIt, options: MarkdownToHtmlOptions): void {
	if (!options.tables || !options.tablesHeaderId) return;

	md.core.ruler.push('n8n_table_header_ids', (state) => {
		for (let i = 0; i < state.tokens.length; i++) {
			const token = state.tokens[i];
			if (token.type !== 'th_open') continue;
			const inlineToken = state.tokens[i + 1];
			if (!inlineToken || inlineToken.type !== 'inline') continue;
			const id = slugifyHeaderId(extractInlineText(inlineToken), {
				ghCompatibleHeaderId: options.ghCompatibleHeaderId,
				rawHeaderId: options.rawHeaderId,
			});
			if (id) {
				token.attrSet('id', id);
			}
		}
	});
}

function applyTasklistRule(md: MarkdownIt): void {
	md.core.ruler.push('n8n_tasklists', (state) => {
		const tokens = state.tokens;
		for (let i = 2; i < tokens.length; i++) {
			const token = tokens[i];
			if (
				token.type !== 'inline' ||
				tokens[i - 1].type !== 'paragraph_open' ||
				tokens[i - 2].type !== 'list_item_open' ||
				!token.children ||
				token.children.length === 0
			) {
				continue;
			}
			const first = token.children[0];
			if (first.type !== 'text') continue;
			const match = /^\[([ xX])\]\s+/.exec(first.content);
			if (!match) continue;

			const checked = match[1].toLowerCase() === 'x';
			first.content = first.content.slice(match[0].length);

			const checkbox = new state.Token('html_inline', '', 0);
			checkbox.content = `<input type="checkbox" disabled style="margin: 0px 0.35em 0.25em -1.6em; vertical-align: middle;"${checked ? ' checked' : ''}> `;
			token.children.unshift(checkbox);

			const listItem = tokens[i - 2];
			listItem.attrJoin('class', 'task-list-item');
			listItem.attrSet('style', 'list-style-type: none;');
		}
	});
}

function applyGhMentionsRule(md: MarkdownIt, options: MarkdownToHtmlOptions): void {
	if (!options.ghMentions) return;
	const template =
		typeof options.ghMentionsLink === 'string' && options.ghMentionsLink.length > 0
			? options.ghMentionsLink
			: DEFAULT_MENTION_LINK;

	md.core.ruler.before('text_join', 'n8n_gh_mentions', (state) => {
		for (const blockToken of state.tokens) {
			if (blockToken.type !== 'inline' || !blockToken.children) continue;
			let insideLink = 0;
			const updated: Token[] = [];

			for (const child of blockToken.children) {
				if (child.type === 'link_open') {
					insideLink++;
					updated.push(child);
					continue;
				}
				if (child.type === 'link_close') {
					insideLink = Math.max(0, insideLink - 1);
					updated.push(child);
					continue;
				}
				if (child.type !== 'text' || insideLink > 0 || !child.content.includes('@')) {
					updated.push(child);
					continue;
				}

				const regex = /(^|[^\w/@])@([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)/g;
				let lastIndex = 0;
				let match: RegExpExecArray | null;
				while ((match = regex.exec(child.content)) !== null) {
					const prefixEnd = match.index + match[1].length;
					if (prefixEnd > lastIndex) {
						const before = new state.Token('text', '', 0);
						before.content = child.content.slice(lastIndex, prefixEnd);
						updated.push(before);
					}
					const username = match[2];
					const href = template.replace(/\{u\}/g, encodeURIComponent(username));
					const open = new state.Token('link_open', 'a', 1);
					open.attrSet('href', href);
					const label = new state.Token('text', '', 0);
					label.content = `@${username}`;
					const close = new state.Token('link_close', 'a', -1);
					updated.push(open, label, close);
					lastIndex = match.index + match[0].length;
				}
				if (lastIndex < child.content.length) {
					const tail = new state.Token('text', '', 0);
					tail.content = child.content.slice(lastIndex);
					updated.push(tail);
				}
			}

			blockToken.children = updated;
		}
	});
}

function applyEllipsisRule(md: MarkdownIt): void {
	md.core.ruler.push('n8n_ellipsis', (state) => {
		for (const blockToken of state.tokens) {
			if (blockToken.type !== 'inline' || !blockToken.children) continue;
			for (const child of blockToken.children) {
				if (child.type === 'text' && child.content.includes('...')) {
					child.content = child.content.replace(/\.{3}/g, '…');
				}
			}
		}
	});
}

function applyListIndentation(md: MarkdownIt, relaxed: boolean): void {
	// Only adjust actual list markers. Code blocks and raw HTML can contain the same text.
	md.core.ruler.after('block', 'n8n_list_indent', (state) => {
		if (state.inlineMode) return;
		let lines: string[] | undefined;
		let changed = false;
		let listEnd = 0;
		let base = 0;
		for (const token of state.tokens) {
			if (!token.map) continue;
			const [line, end] = token.map;
			if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
				lines ??= state.src.split('\n');
				if (line >= listEnd) {
					listEnd = end;
					base = /^ */.exec(lines[line])?.[0].length ?? 0;
				}
			}
			if (!lines || line >= listEnd) continue;
			// markdown-it can treat an indented numbered item as paragraph continuation.
			if (token.type !== 'list_item_open' && token.type !== 'paragraph_open') continue;
			const start = token.type === 'list_item_open' ? line : line + 1;
			const stop = token.type === 'list_item_open' ? line + 1 : end;
			for (let i = start; i < stop; i++) {
				const marker = /^((?: {0,3}> ?)*)( *)(?:[-+*]|\d{1,9}\.)[ \t]/.exec(lines[i]);
				if (!marker) continue;
				const [, quote, spaces] = marker;
				// Showdown outdents four columns per level. Relaxed lists also nest with a shorter indent.
				const depth = relaxed
					? Math.ceil(Math.max(0, spaces.length - base) / 4)
					: Math.floor(spaces.length / 4);
				if (spaces.length === depth * 4) continue;
				lines[i] = quote + '    '.repeat(depth) + lines[i].slice(quote.length + spaces.length);
				changed = true;
			}
		}
		if (changed && lines) {
			state.tokens = [];
			md.block.parse(lines.join('\n'), md, state.env, state.tokens);
		}
	});
}

function applyUnderscoreEmphasis(md: MarkdownIt): void {
	// Linkify runs after emphasis. Keep underscores within an address out of the delimiter list.
	let current: MarkdownIt.StateInline | undefined;
	let links: Array<{ index: number; lastIndex: number }> = [];
	md.inline.ruler.before('emphasis', 'n8n_underscores', (state, silent) => {
		if (silent || state.src[state.pos] !== '_') return false;
		if (md.options.linkify) {
			if (current !== state) {
				current = state;
				links = md.linkify.match(state.src)?.reverse() ?? [];
			}
			while (links.length && links[links.length - 1].lastIndex <= state.pos) links.pop();
			if (links.length && links[links.length - 1].index <= state.pos) return false;
		}

		// Use the same word boundaries as asterisks. markdown-it pairs and renders the delimiters.
		const run = state.scanDelims(state.pos, true);
		for (let i = 0; i < run.length; i++) {
			state.push('text', '', 0).content = '_';
			state.delimiters.push({
				marker: '_'.charCodeAt(0),
				length: run.length,
				token: state.tokens.length - 1,
				end: -1,
				open: run.can_open,
				close: run.can_close,
			});
		}
		state.pos += run.length;
		return true;
	});
}

function applyAutoLinks(md: MarkdownIt, excludeTrailing: boolean): void {
	md.linkify.set({ fuzzyLink: false });
	md.linkify.add('www.', {
		validate(text, pos, linkify) {
			const length = linkify.testSchemaAt(text, '//', pos);
			return /^[^/?#]*@/.test(text.slice(pos, pos + length)) ? 0 : length;
		},
		normalize(match) {
			match.url = `http://${match.raw}`;
		},
	});

	md.core.ruler.after('linkify', 'n8n_url_punctuation', (state) => {
		for (const blockToken of state.tokens) {
			if (blockToken.type !== 'inline' || !blockToken.children) continue;
			const children = blockToken.children;
			for (let i = 0; i < children.length - 2; i++) {
				const open = children[i];
				const text = children[i + 1];
				const close = children[i + 2];
				if (
					open.type !== 'link_open' ||
					open.markup !== 'linkify' ||
					text.type !== 'text' ||
					close.type !== 'link_close'
				) {
					continue;
				}
				const href = open.attrGet('href');
				if (!href || href.startsWith('mailto:')) continue;
				// Linkify may already have put punctuation in the next text token.
				const next = children[i + 3];
				const outside =
					next?.type === 'text' ? (/^[.!?,()\[\]]+(?=\s|$)/.exec(next.content)?.[0] ?? '') : '';
				if (outside) {
					const include = excludeTrailing ? outside.slice(0, -1) : outside;
					text.content += include;
					open.attrSet('href', href + include);
					next.content = next.content.slice(include.length);
				} else if (
					excludeTrailing &&
					/[.!?,()\[\]]$/.test(text.content) &&
					href.endsWith(text.content.slice(-1))
				) {
					const suffix = new state.Token('text', '', 0);
					suffix.content = text.content.slice(-1);
					text.content = text.content.slice(0, -1);
					open.attrSet('href', href.slice(0, -1));
					children.splice(i + 3, 0, suffix);
				}
			}
		}
	});
}

export function convertMarkdownToHtml(
	markdown: string,
	options: MarkdownToHtmlOptions = {},
): string {
	const md = new MarkdownIt({
		html: true,
		breaks: Boolean(options.simpleLineBreaks),
		linkify: Boolean(options.simplifiedAutoLink),
	});

	if (options.simplifiedAutoLink) {
		applyAutoLinks(md, Boolean(options.excludeTrailingPunctuationFromURLs));
	}
	if (!options.literalMidWordUnderscores) {
		applyUnderscoreEmphasis(md);
	}
	applyListIndentation(md, Boolean(options.disableForced4SpacesIndentedSublists));
	if (options.ghCodeBlocks === false) {
		md.disable('fence');
	}
	if (!options.tables) {
		md.disable('table');
	}
	if (!options.strikethrough) {
		md.disable('strikethrough');
	}
	if (options.emoji) {
		md.use(emojiPlugin, { shortcuts: {} });
	}

	applyHeadingRules(md, options);
	applyTableHeaderIdRule(md, options);
	if (options.tasklists) {
		applyTasklistRule(md);
	}
	applyGhMentionsRule(md, options);
	applyEllipsisRule(md);

	const shouldEncodeEmails = options.encodeEmails !== false;
	const defaultLinkOpen =
		md.renderer.rules.link_open ??
		((tokens, idx, renderOptions, _env, self) => self.renderToken(tokens, idx, renderOptions));

	md.renderer.rules.link_open = (tokens, idx, renderOptions, env, self) => {
		const token = tokens[idx];
		if (options.openLinksInNewWindow) {
			token.attrSet('rel', 'noopener noreferrer');
			token.attrSet('target', '_blank');
		}
		if (shouldEncodeEmails) {
			const href = token.attrGet('href');
			if (href?.startsWith('mailto:')) {
				const email = href.slice('mailto:'.length);
				const encodedHref = `${encodeEmailToEntities('mailto:')}${encodeEmailToEntities(email)}`;
				const extraAttrs = (token.attrs ?? [])
					.filter(([name]) => name !== 'href')
					.map(([name, val]) => ` ${name}="${md.utils.escapeHtml(val)}"`)
					.join('');
				const nextToken = tokens[idx + 1];
				if (nextToken && nextToken.type === 'text' && nextToken.content === email) {
					nextToken.type = 'html_inline';
					nextToken.content = encodeEmailToEntities(email);
				}
				return `<a href="${encodedHref}"${extraAttrs}>`;
			}
		}
		return defaultLinkOpen(tokens, idx, renderOptions, env, self);
	};

	if (options.parseImgDimensions) {
		const defaultImage =
			md.renderer.rules.image ??
			((tokens, idx, renderOptions, _env, self) => self.renderToken(tokens, idx, renderOptions));

		md.renderer.rules.image = (tokens, idx, renderOptions, env, self) => {
			const token = tokens[idx];
			const title = token.attrGet('title');
			const dimMatch = title
				? /^__n8n_dim__(\d+(?:px|em|rem|%)?|\*)x(\d+(?:px|em|rem|%)?|\*)$/.exec(title)
				: null;
			if (dimMatch) {
				if (token.attrs) {
					token.attrs = token.attrs.filter(([name]) => name !== 'title');
				}
				if (dimMatch[1] !== '*') token.attrSet('width', dimMatch[1]);
				if (dimMatch[2] !== '*') token.attrSet('height', dimMatch[2]);
			}
			return defaultImage(tokens, idx, renderOptions, env, self);
		};
	}

	const prepared = preprocessMarkdown(markdown, options);
	let rendered = md.render(prepared).trimEnd();

	if (options.splitAdjacentBlockquotes) {
		rendered = rendered.replace(/\n<!-- -->\n/g, '\n');
	}

	if (options.completeHTMLDocument) {
		rendered = `<!DOCTYPE HTML>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n${rendered}\n</body>\n</html>`;
	}

	return rendered;
}
