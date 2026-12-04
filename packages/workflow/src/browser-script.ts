/**
 * A browser script is a chain of browser step nodes that replays without a model.
 * Each step keeps the intent it was recorded with, so a failed step can be
 * found again on a changed page.
 */

/** The nodes that may drive the user's browser. No other node can, for example a community node. */
export const BROWSER_NODE_TYPE = '@n8n/n8n-nodes-langchain.browser';
export const BROWSER_NODE_TYPES = [BROWSER_NODE_TYPE];

/** `extract` reads the text of the target element. `exists` checks that the target is on the page. */
export type BrowserScriptAction =
	| 'navigate'
	| 'click'
	| 'type'
	| 'select'
	| 'press'
	| 'extract'
	| 'exists';

/**
 * An element, found by its ARIA role and accessible name. An empty name matches the only
 * element with that role. `selector` is a CSS selector, tried when role and name find nothing.
 */
export interface BrowserScriptTarget {
	role: string;
	name: string;
	selector?: string;
}

/** What the page must show after a step. Every field that is set must match. */
export interface BrowserScriptExpectation {
	urlIncludes?: string;
	textVisible?: string;
}

export interface BrowserScriptStep {
	/** What the step is for, in plain words. Used to find the element again when the target changes. */
	intent: string;
	action: BrowserScriptAction;
	/** Required for `click`, `type`, `select`, `extract` and `exists`. */
	target?: BrowserScriptTarget;
	/** The URL for `navigate`, the text for `type`, the option for `select`, the keys for `press`. */
	value?: string;
	expect?: BrowserScriptExpectation;
	/**
	 * The step is skipped when its target is not on the page, instead of failing. A skipped
	 * step does not call the healer. For things that only sometimes show, like a cookie banner.
	 */
	optional?: boolean;
	/** For `exists`: how long to wait for the target, in milliseconds. */
	waitMs?: number;
	/**
	 * For `extract`: the element's text as a single value, a list with one entry for each row or
	 * list item, or the raw snapshot text (for a model to read). `extract` needs no target when
	 * it reads the whole page.
	 */
	extractAs?: 'single' | 'list' | 'snapshot';
}

/** `healed` means the target was not found, and a model found the element again from the intent. */
/** `skipped` means an optional step's target was not on the page. */
export type BrowserScriptStepStatus = 'succeeded' | 'healed' | 'skipped' | 'failed' | 'notRun';

export interface BrowserScriptStepResult {
	index: number;
	intent: string;
	status: BrowserScriptStepStatus;
	error?: string;
	/** A hint about a step that succeeded, such as a redirect to another page. */
	note?: string;
	/** For an `exists` step: whether the target is on the page. */
	exists?: boolean;
	/** For a healed step: the element that matched the intent. Apply it to the step to stop healing it. */
	healedTarget?: BrowserScriptTarget;
	/**
	 * For a healed step: clicks that healing added before the step to show its element, for
	 * example a menu button. Add them as steps before this one to stop healing it.
	 */
	addedStepsBefore?: BrowserScriptStep[];
	/** For an `extract` step: the text of the element. */
	extracted?: string;
	/** For an `extract` step with `extractAs: 'list'`: one record for each row or list item. */
	extractedEntries?: Array<Record<string, string>>;
	/** For an `extract` step with `extractAs: 'snapshot'`: the accessibility snapshot text. */
	snapshot?: string;
}

/** The most clicks that one repair can make to show a hidden element, such as a menu button. */
export const BROWSER_HEAL_MAX_REVEALS = 2;

export interface BrowserScriptHealRequest {
	step: BrowserScriptStep;
	/** An accessibility snapshot of the page, with `[ref=...]` on each element. */
	snapshot: string;
	/** The clicks that this repair already made to show the element, oldest first. */
	revealed?: BrowserScriptTarget[];
	/** Whether the healer can still ask for a click that shows the element. */
	canReveal?: boolean;
}

/**
 * `target`: the ref of the element that matches the step's intent.
 * `reveal`: the ref of a control (menu button, dropdown, accordion, tab) to click first, because
 * it shows the element. The runner clicks it, reads the page again and asks again.
 */
export interface BrowserScriptHealAnswer {
	kind: 'target' | 'reveal';
	ref: string;
}

/**
 * Called once for each turn of a repair. The runner owns the browser: it clicks a reveal and
 * reads the page again between turns. Returns `undefined` when no element matches.
 */
export type BrowserScriptHealer = (
	request: BrowserScriptHealRequest,
) => Promise<BrowserScriptHealAnswer | undefined>;

export interface BrowserScriptRunOptions {
	/** Without a healer, a step whose target is not found fails. */
	heal?: BrowserScriptHealer;
}

export interface BrowserScriptRunResult {
	status: 'succeeded' | 'failed';
	steps: BrowserScriptStepResult[];
	/** The page URL after the last step that ran. */
	url?: string;
}

/**
 * Reads the role and accessible name of a ref from a snapshot line, such as
 * `- button "Submit" [ref=e12]`. Returns `undefined` when the ref is not in the snapshot.
 */
export function targetForRef(snapshot: string, ref: string): BrowserScriptTarget | undefined {
	for (const line of snapshot.split('\n')) {
		if (!line.includes(`[ref=${ref}]`)) continue;
		const match = /^\s*-\s+([a-z][\w-]*)(?:\s+"((?:[^"\\]|\\.)*)")?/.exec(line);
		if (!match) return undefined;
		return { role: match[1], name: match[2] === undefined ? '' : unquote(match[2]) };
	}
	return undefined;
}

/**
 * Turns an accessibility snapshot of an element into plain text: the text of its parts, one
 * for each line. Containers' names and links' URLs are left out.
 */
export function snapshotToText(snapshot: string): string {
	const lines = snapshot.split('\n');
	const texts: string[] = [];
	for (const [index, line] of lines.entries()) {
		const match =
			/^\s*-\s+(?:([a-z][\w-]*|\/url)\b)?(?:\s+"((?:[^"\\]|\\.)*)")?[^:]*(?::\s*(.*))?$/.exec(line);
		if (!match || match[1] === '/url') continue;
		// A container's name repeats its children's text (a row's name is its cells), so keep the children.
		const name = match[2] === undefined || hasChildText(lines, index) ? '' : unquote(match[2]);
		const text = match[3] ? unquoteValue(match[3]) : '';
		for (const part of [name, text]) {
			if (part && texts.at(-1) !== part) texts.push(part);
		}
	}
	return texts.join('\n');
}

/** Whether the line has a child line other than a link's URL. */
function hasChildText(lines: string[], index: number): boolean {
	const indent = lines[index].search(/\S/);
	for (const next of lines.slice(index + 1)) {
		if (next.search(/\S/) <= indent) return false;
		if (!/^\s*-\s+\/url:/.test(next)) return true;
	}
	return false;
}

function unquoteValue(value: string): string {
	const trimmed = value.trim();
	return trimmed.startsWith('"') && trimmed.endsWith('"') ? unquote(trimmed.slice(1, -1)) : trimmed;
}

function unquote(quoted: string): string {
	try {
		const parsed: unknown = JSON.parse(`"${quoted}"`);
		return typeof parsed === 'string' ? parsed : quoted;
	} catch {
		return quoted;
	}
}

interface SnapshotNode {
	role: string;
	name: string;
	text: string;
	children: SnapshotNode[];
}

/** Parses an accessibility snapshot into a tree, by the indentation of its lines. */
function parseSnapshot(snapshot: string): SnapshotNode[] {
	const roots: SnapshotNode[] = [];
	const stack: Array<{ indent: number; node: SnapshotNode }> = [];
	for (const line of snapshot.split('\n')) {
		const match =
			/^(\s*)-\s+([a-z][\w-]*|\/url)\b(?:\s+"((?:[^"\\]|\\.)*)")?[^:]*(?::\s*(.*))?$/.exec(line);
		if (!match || match[2] === '/url') continue;
		const indent = match[1].length;
		const node: SnapshotNode = {
			role: match[2],
			name: match[3] === undefined ? '' : unquote(match[3]),
			text: match[4] ? unquoteValue(match[4]) : '',
			children: [],
		};
		while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
		const parent = stack.at(-1)?.node;
		if (parent) parent.children.push(node);
		else roots.push(node);
		stack.push({ indent, node });
	}
	return roots;
}

/** The node's own name or text, or else the text of its children, joined by spaces. */
function nodeText(node: SnapshotNode): string {
	if (node.name) return node.name;
	if (node.text) return node.text;
	// No space before punctuation that starts the next part, as in "2026-12-01: 4 h".
	return node.children
		.map(nodeText)
		.filter(Boolean)
		.join(' ')
		.replace(/\s+([:;,.!?])/g, '$1');
}

/** The nodes with one of the roles, without looking inside a match. */
function findAll(nodes: SnapshotNode[], roles: Set<string>): SnapshotNode[] {
	return nodes.flatMap((node) => (roles.has(node.role) ? [node] : findAll(node.children, roles)));
}

const ROW_ROLES = new Set(['row']);
const CELL_ROLES = new Set(['cell', 'gridcell', 'rowheader']);
const HEADER_ROLES = new Set(['columnheader']);
const ENTRY_ROLES = new Set(['listitem', 'article', 'option', 'treeitem']);

/**
 * Turns an accessibility snapshot of an element into one record for each entry. Table and
 * grid rows become records with fields named from the column headers (`column1`, `column2` …
 * when there are none). List items, articles and options become `{ text }` records. Without
 * any of these, each child of the element is an entry.
 */
export function snapshotToEntries(snapshot: string): Array<Record<string, string>> {
	const roots = parseSnapshot(snapshot);

	const rows = findAll(roots, ROW_ROLES);
	if (rows.length > 0) {
		const headerRow = rows.find((row) => findAll(row.children, HEADER_ROLES).length > 0);
		const headers = headerRow ? findAll(headerRow.children, HEADER_ROLES).map(nodeText) : [];
		return rows
			.filter((row) => row !== headerRow)
			.map((row) => findAll(row.children, CELL_ROLES).map(nodeText))
			.filter((cells) => cells.length > 0)
			.map((cells) =>
				Object.fromEntries(
					cells.map((value, i) => [headers[i] || `column${i + 1}`, value] as const),
				),
			);
	}

	const entries = findAll(roots, ENTRY_ROLES);
	const items = entries.length > 0 ? entries : (roots[0]?.children ?? []);
	return items.map((node) => ({ text: nodeText(node) })).filter((entry) => entry.text);
}
