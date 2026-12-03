/** A fenced block the agent chat can draw, or the original code block. */
export type AgentRichBlock =
	| { kind: 'code'; code: string; language: string }
	| { kind: 'json'; data: unknown }
	| { kind: 'html'; html: string }
	| { kind: 'ui'; node: AgentUiNode };

/** A table, a card, or a vertical stack of those. */
export type AgentUiNode =
	| { type: 'table'; columns: string[]; rows: string[][] }
	| { type: 'card'; title?: string; text?: string }
	| { type: 'stack'; children: AgentUiNode[] };

const MAX_JSON_CHARS = 200_000;
const MAX_HTML_CHARS = 100_000;
const MAX_UI_CHARS = 100_000;
const MAX_COLUMNS = 12;
const MAX_ROWS = 50;
const MAX_CHILDREN = 20;
const MAX_DEPTH = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codeBlock(language: string, code: string): AgentRichBlock {
	return { kind: 'code', code, language };
}

function cellText(value: unknown): string | undefined {
	if (typeof value === 'string') return value;
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (value === null) return '';
	return undefined;
}

function parseTable(value: Record<string, unknown>): AgentUiNode | undefined {
	if (!Array.isArray(value.columns) || value.columns.length === 0) return undefined;
	if (value.columns.length > MAX_COLUMNS) return undefined;
	if (!value.columns.every((column) => typeof column === 'string')) return undefined;
	if (!Array.isArray(value.rows) || value.rows.length > MAX_ROWS) return undefined;

	const width = value.columns.length;
	const rows: string[][] = [];
	for (const row of value.rows) {
		if (!Array.isArray(row)) return undefined;
		const cells: string[] = [];
		for (let index = 0; index < width; index++) {
			const cell = cellText(row[index] ?? null);
			if (cell === undefined) return undefined;
			cells.push(cell);
		}
		rows.push(cells);
	}
	return { type: 'table', columns: value.columns, rows };
}

function parseCard(value: Record<string, unknown>): AgentUiNode | undefined {
	const title = value.title === undefined ? undefined : value.title;
	const text = value.text === undefined ? undefined : value.text;
	if (title !== undefined && typeof title !== 'string') return undefined;
	if (text !== undefined && typeof text !== 'string') return undefined;
	if (!title && !text) return undefined;
	return { type: 'card', title, text };
}

function parseUiNode(value: unknown, depth: number): AgentUiNode | undefined {
	if (!isRecord(value) || depth > MAX_DEPTH) return undefined;
	if (value.type === 'table') return parseTable(value);
	if (value.type === 'card') return parseCard(value);
	if (value.type !== 'stack' || !Array.isArray(value.children)) return undefined;
	if (value.children.length === 0 || value.children.length > MAX_CHILDREN) return undefined;
	const children: AgentUiNode[] = [];
	for (const child of value.children) {
		const node = parseUiNode(child, depth + 1);
		if (!node) return undefined;
		children.push(node);
	}
	return { type: 'stack', children };
}

/**
 * Decide how a fenced code block should render in the agent chat.
 * An unrecognized or invalid block stays a code block.
 */
export function parseAgentRichBlock(language: string, code: string): AgentRichBlock {
	const lang = language.trim().toLowerCase();
	if (lang === 'json') {
		if (code.length > MAX_JSON_CHARS) return codeBlock(language, code);
		try {
			const data: unknown = JSON.parse(code);
			if (data === null || typeof data !== 'object') return codeBlock(language, code);
			return { kind: 'json', data };
		} catch {
			return codeBlock(language, code);
		}
	}
	if (lang === 'html') {
		if (!code.trim() || code.length > MAX_HTML_CHARS) return codeBlock(language, code);
		return { kind: 'html', html: code };
	}
	if (lang === 'n8n-ui') {
		if (code.length > MAX_UI_CHARS) return codeBlock(language, code);
		try {
			const node = parseUiNode(JSON.parse(code), 1);
			if (!node) return codeBlock(language, code);
			return { kind: 'ui', node };
		} catch {
			return codeBlock(language, code);
		}
	}
	return codeBlock(language, code);
}

const RICH_LANGUAGES = new Set(['json', 'html', 'n8n-ui']);

export function isRichLanguage(language: string): boolean {
	return RICH_LANGUAGES.has(language.trim().toLowerCase());
}

/** A fence that has no closing line yet. */
export interface OpenFence {
	language: string;
	code: string;
}

/**
 * The fence that has no closing line yet, or undefined.
 * While a reply streams, the last fence is open until the model closes it.
 * ponytail: a reply that ends with an open fence keeps its spinner. Pass a streaming flag from the message to fix that.
 */
export function openFence(source: string): OpenFence | undefined {
	const lines = source.split('\n');
	let open: number | undefined;
	lines.forEach((line, index) => {
		if (/^\s*```/.test(line)) open = open === undefined ? index : undefined;
	});
	if (open === undefined) return undefined;
	return {
		language: lines[open].replace(/^\s*```/, '').trim(),
		code: lines.slice(open + 1).join('\n'),
	};
}

/**
 * Whether a rendered block is the open fence of the source.
 * The block code comes from the renderer, one render after the source. The two can differ by
 * the newest characters, so match when one starts with the other. An exact match would flip
 * the block between its placeholder and a code block on each streamed token.
 */
export function isOpenFenceBlock(fence: OpenFence | undefined, code: string, language: string) {
	if (!fence || fence.language.toLowerCase() !== language.trim().toLowerCase()) return false;
	const open = fence.code.trimEnd();
	const block = code.trimEnd();
	return open.startsWith(block) || block.startsWith(open);
}
