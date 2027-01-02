import { isRecord } from '../../core/http';

/**
 * The GraphQL document reader of the reference Gym. It is not a GraphQL engine: a document has
 * one root field, its arguments are read by name, and the selection only chooses the top-level
 * fields of the reply. A string longer than its buffer reads as absent, as in the reference Gym.
 */
export interface Doc {
	op: 'query' | 'mutation';
	field: string;
	alias: string;
	args: string;
	selection: string;
	vars: Record<string, unknown>;
}

export function parseDocument(query: string, vars: Record<string, unknown>): Doc | undefined {
	let at = skipSpace(query, 0);
	if (at >= query.length) return undefined;
	let op: Doc['op'] = 'query';
	if (query[at] !== '{') {
		const keyword = readIdent(query, at);
		if (keyword === 'mutation') op = 'mutation';
		else if (keyword !== 'query') return undefined;
		const brace = findOpenBrace(query, at + keyword.length);
		if (brace === undefined) return undefined;
		at = brace;
	}
	at = skipSpace(query, at + 1);
	const first = readIdent(query, at);
	if (!first) return undefined;
	at = skipSpace(query, at + first.length);
	let alias = '';
	let field = first;
	if (query[at] === ':') {
		alias = first;
		at = skipSpace(query, at + 1);
		field = readIdent(query, at);
		if (!field) return undefined;
		at = skipSpace(query, at + field.length);
	}
	let args = '';
	if (query[at] === '(') {
		const end = findMatching(query, at, '(', ')');
		if (end === undefined) return undefined;
		args = query.slice(at + 1, end);
		at = skipSpace(query, end + 1);
	}
	let selection = '';
	if (query[at] === '{') {
		const end = findMatching(query, at, '{', '}');
		if (end === undefined) return undefined;
		selection = query.slice(at + 1, end);
	}
	return { op, field, alias, args, selection, vars };
}

/** `true` when the selection names the field at its top level. An empty selection names each. */
export function selectionHas(selection: string, name: string): boolean {
	if (selection.trim() === '') return true;
	return topLevel(selection, (ident) => ident === name) !== undefined;
}

export function subSelection(selection: string, name: string): string {
	return subField(selection, name).selection;
}

/** A field of a selection as a document, so its arguments read as the ones of a root field. */
export function subField(selection: string, name: string, vars: Doc['vars'] = {}): Doc {
	const doc: Doc = { op: 'query', field: name, alias: '', args: '', selection: '', vars };
	const at = topLevel(selection, (ident) => ident === name);
	if (at === undefined) return doc;
	let i = skipSpace(selection, at + name.length);
	if (selection[i] === '(') {
		const end = findMatching(selection, i, '(', ')');
		if (end === undefined) return doc;
		doc.args = selection.slice(i + 1, end);
		i = skipSpace(selection, end + 1);
	}
	const end = selection[i] === '{' ? findMatching(selection, i, '{', '}') : undefined;
	if (end !== undefined) doc.selection = selection.slice(i + 1, end);
	return doc;
}

/** The position of the first top-level identifier that matches. */
function topLevel(selection: string, matches: (ident: string) => boolean): number | undefined {
	let depth = 0;
	let i = 0;
	while (i < selection.length) {
		i = skipSpace(selection, i);
		if (i >= selection.length) break;
		const char = selection[i];
		if (char === '{') {
			depth++;
			i++;
		} else if (char === '}') {
			if (depth > 0) depth--;
			i++;
		} else if (char === '(') {
			const end = findMatching(selection, i, '(', ')');
			if (end === undefined) break;
			i = end + 1;
		} else if (char === '"') {
			i = skipString(selection, i);
		} else if (depth === 0) {
			const ident = readIdent(selection, i);
			if (!ident) {
				i++;
				continue;
			}
			if (matches(ident)) return i;
			i += ident.length;
		} else {
			i++;
		}
	}
	return undefined;
}

/** A string argument, or a string field of the `input` argument. Longer than `max` is absent. */
export function argStr(doc: Doc, name: string, max: number): string | undefined {
	const raw = findRawArg(doc.args, name);
	if (raw !== undefined) return strValue(raw, doc.vars, max);
	const input = findRawArg(doc.args, 'input');
	if (input === undefined) return undefined;
	return objectField(
		input,
		name,
		doc.vars,
		(value) => fitting(value, max),
		(raw) => strValue(raw, doc.vars, max),
	);
}

export function argInt(doc: Doc, name: string): number | undefined {
	const raw = findRawArg(doc.args, name);
	if (raw !== undefined) return intValue(raw, doc.vars);
	const input = findRawArg(doc.args, 'input');
	if (input === undefined) return undefined;
	return objectField(input, name, doc.vars, toInt, (raw) => intValue(raw, doc.vars));
}

export function argBool(doc: Doc, name: string): boolean | undefined {
	const raw = findRawArg(doc.args, name);
	if (raw !== undefined) return boolValue(raw, doc.vars);
	const input = findRawArg(doc.args, 'input');
	if (input === undefined) return undefined;
	return objectField(
		input,
		name,
		doc.vars,
		(value) => (typeof value === 'boolean' ? value : undefined),
		(raw) => boolValue(raw, doc.vars),
	);
}

/**
 * A list of strings, as GraphQL reads it: one value is a list of one. An item that is not a string,
 * or is longer than `max`, reads as `''`, so the caller can refuse it. `null` is absent.
 */
export function argStrings(doc: Doc, name: string, max: number): string[] | undefined {
	const raw = findRawArg(doc.args, name);
	if (raw !== undefined) return stringsValue(raw, doc.vars, max);
	const input = findRawArg(doc.args, 'input');
	if (input === undefined) return undefined;
	return objectField(
		input,
		name,
		doc.vars,
		(value) => toStrings(value, max),
		(field) => stringsValue(field, doc.vars, max),
	);
}

/** A field of an object argument: a variable that holds an object, or an object literal. */
function objectField<T>(
	raw: string,
	name: string,
	vars: Record<string, unknown>,
	fromVariable: (value: unknown) => T | undefined,
	fromLiteral: (raw: string) => T | undefined,
): T | undefined {
	if (raw.startsWith('$')) {
		const value = vars[raw.slice(1)];
		return isRecord(value) ? fromVariable(value[name]) : undefined;
	}
	if (raw.startsWith('{') && raw.length >= 2) {
		const field = findRawArg(raw.slice(1, -1), name);
		return field === undefined ? undefined : fromLiteral(field);
	}
	return undefined;
}

function filterRaw(doc: Doc): string | undefined {
	return findRawArg(doc.args, 'filter');
}

/** The `eq` or `eqIgnoreCase` string of `filter.outer.inner`, or of `filter.outer`. */
export function filterNestedEq(
	doc: Doc,
	outer: string,
	inner: string,
	max: number,
): string | undefined {
	const leaf = filterNode(doc, inner ? [outer, inner] : [outer]);
	if (!leaf) return undefined;
	if ('value' in leaf) {
		if (!isRecord(leaf.value)) return undefined;
		const eq = leaf.value.eq ?? leaf.value.eqIgnoreCase;
		return typeof eq === 'string' ? fitting(eq, max) : undefined;
	}
	if (!leaf.raw.startsWith('{')) return undefined;
	const eq =
		findRawArg(leaf.raw.slice(1, -1), 'eq') ?? findRawArg(leaf.raw.slice(1, -1), 'eqIgnoreCase');
	return eq === undefined ? undefined : strValue(eq, doc.vars, max);
}

/**
 * The strings of the list at `path` in the `filter` argument. An item that is not a string, or is
 * longer than `max`, reads as `''`, which matches nothing. `undefined` when there is no value.
 */
export function filterStrings(doc: Doc, path: string[], max: number): string[] | undefined {
	const node = filterNode(doc, path);
	if (!node) return undefined;
	return 'raw' in node ? stringsValue(node.raw, doc.vars, max) : toStrings(node.value, max);
}

/** `true` when the document has a `filter` argument, also one that is `null`. */
export function hasFilter(doc: Doc): boolean {
	return filterRaw(doc) !== undefined;
}

/**
 * The field names of the `filter` argument, or of the object at `path` in it, from a variable or
 * from a literal. `undefined` when there is no object there.
 */
export function filterFields(doc: Doc, ...path: string[]): string[] | undefined {
	const node = filterNode(doc, path);
	if (!node) return undefined;
	if ('raw' in node) return node.raw.startsWith('{') ? argNames(node.raw.slice(1, -1)) : undefined;
	return isRecord(node.value) ? Object.keys(node.value) : undefined;
}

/** `true` when the value at `path` in the `filter` argument is `null`, or a variable not given. */
export function filterIsNull(doc: Doc, ...path: string[]): boolean {
	const node = filterNode(doc, path);
	if (!node) return false;
	return 'raw' in node ? node.raw === 'null' : node.value === null || node.value === undefined;
}

/**
 * The value at `path` in the `filter` argument: a literal, or a variable value. A literal can
 * hold a variable at any depth, so the walk goes on inside the value of that variable.
 */
function filterNode(doc: Doc, path: string[]): { raw: string } | { value: unknown } | undefined {
	let raw = filterRaw(doc);
	if (raw === undefined) return undefined;
	for (const [at, key] of path.entries()) {
		if (raw.startsWith('$')) return valueAt(doc.vars[raw.slice(1)], path.slice(at));
		if (!raw.startsWith('{')) return undefined;
		raw = findRawArg(raw.slice(1, -1), key);
		if (raw === undefined) return undefined;
	}
	return raw.startsWith('$') ? { value: doc.vars[raw.slice(1)] } : { raw };
}

/** The value at `path` in a variable value. `undefined` when a key on the path is missing. */
function valueAt(value: unknown, path: string[]): { value: unknown } | undefined {
	let current = value;
	for (const key of path) {
		if (!isRecord(current) || !(key in current)) return undefined;
		current = current[key];
	}
	return { value: current };
}

/** GraphQL removes blank outer lines and the common indentation after the first line. */
function blockStringValue(raw: string): string {
	const lines = raw
		.slice(3, -3)
		.replaceAll('\\"""', '"""')
		.split(/\r\n?|\n/);
	let first = -1;
	let last = -1;
	let indent = Infinity;
	for (const [i, line] of lines.entries()) {
		const start = line.search(/[^ \t]/);
		if (start === -1) continue;
		if (first === -1) first = i;
		last = i;
		if (i > 0) indent = Math.min(indent, start);
	}
	if (first === -1) return '';
	for (let i = Math.max(first, 1); i <= last; i++) lines[i] = lines[i].slice(indent);
	return lines.slice(first, last + 1).join('\n');
}

function strValue(raw: string, vars: Record<string, unknown>, max: number): string | undefined {
	if (raw === '' || raw === 'null') return undefined;
	if (raw.startsWith('$')) {
		const value = vars[raw.slice(1)];
		return typeof value === 'string' ? fitting(value, max) : undefined;
	}
	if (raw.startsWith('"""')) return fitting(blockStringValue(raw), max);
	if (raw.startsWith('"')) {
		try {
			const value: unknown = JSON.parse(raw);
			return typeof value === 'string' ? fitting(value, max) : undefined;
		} catch {
			return undefined;
		}
	}
	return fitting(raw, max);
}

function intValue(raw: string, vars: Record<string, unknown>): number | undefined {
	if (raw === '' || raw === 'null') return undefined;
	if (raw.startsWith('$')) return toInt(vars[raw.slice(1)]);
	return /^-?\d+$/.test(raw) ? Number(raw) : undefined;
}

function boolValue(raw: string, vars: Record<string, unknown>): boolean | undefined {
	if (raw === '' || raw === 'null') return undefined;
	if (raw.startsWith('$')) {
		const value = vars[raw.slice(1)];
		return typeof value === 'boolean' ? value : undefined;
	}
	return raw === 'true' ? true : raw === 'false' ? false : undefined;
}

function stringsValue(
	raw: string,
	vars: Record<string, unknown>,
	max: number,
): string[] | undefined {
	if (raw.startsWith('$')) return toStrings(vars[raw.slice(1)], max);
	if (!raw.startsWith('[')) {
		const value = strValue(raw, vars, max);
		return value === undefined ? undefined : [value];
	}
	const source = raw.slice(1, -1);
	const items: string[] = [];
	for (let i = skipSpace(source, 0); i < source.length; ) {
		const end = scanValueEnd(source, i);
		if (end === undefined || end === i) break;
		items.push(strValue(source.slice(i, end), vars, max) ?? '');
		i = skipSpace(source, end);
	}
	return items;
}

function toStrings(value: unknown, max: number): string[] | undefined {
	if (value === undefined || value === null) return undefined;
	return (Array.isArray(value) ? value : [value]).map((item) => fitting(item, max) ?? '');
}

function toInt(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

/** The reference Gym reads a value into a fixed buffer. A longer value does not fit and is absent. */
function fitting(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	return max > 0 && Buffer.byteLength(value) > max ? undefined : value;
}

function findRawArg(source: string, target: string): string | undefined {
	let found: string | undefined;
	eachRawArg(source, (name, raw) => {
		if (name !== target) return true;
		found = raw;
		return false;
	});
	return found;
}

function argNames(source: string): string[] {
	const names: string[] = [];
	eachRawArg(source, (name) => names.push(name) > 0);
	return names;
}

/** Walks the `name: value` pairs of an argument list until `visit` returns `false`. */
function eachRawArg(source: string, visit: (name: string, raw: string) => boolean) {
	let i = 0;
	for (let steps = 0; i < source.length && steps < 64; steps++) {
		i = skipSpace(source, i);
		if (i >= source.length) return;
		const name = readIdent(source, i);
		if (!name) return;
		i = skipSpace(source, i + name.length);
		if (source[i] !== ':') return;
		i = skipSpace(source, i + 1);
		const end = scanValueEnd(source, i);
		if (end === undefined) return;
		if (!visit(name, source.slice(i, end))) return;
		i = end;
	}
}

function scanValueEnd(source: string, start: number): number | undefined {
	if (start >= source.length) return undefined;
	const char = source[start];
	if (char === '"') return scanStringEnd(source, start);
	if (char === '{' || char === '[') {
		const end = findMatching(source, start, char, char === '{' ? '}' : ']');
		return end === undefined ? undefined : end + 1;
	}
	let i = start;
	while (i < source.length && !' \t\n\r,)}]'.includes(source[i])) i++;
	return i;
}

function scanStringEnd(source: string, start: number): number | undefined {
	if (source.startsWith('"""', start)) {
		let end = source.indexOf('"""', start + 3);
		while (end !== -1 && source[end - 1] === '\\') {
			end = source.indexOf('"""', end + 3);
		}
		return end === -1 ? undefined : end + 3;
	}
	for (let i = start + 1; i < source.length; i++) {
		if (source[i] === '\\') i++;
		else if (source[i] === '"') return i + 1;
	}
	return undefined;
}

function skipString(source: string, start: number): number {
	return scanStringEnd(source, start) ?? source.length;
}

function findOpenBrace(source: string, start: number): number | undefined {
	let i = start;
	for (let steps = 0; i < source.length && steps < 2048; steps++) {
		i = skipSpace(source, i);
		if (i >= source.length) return undefined;
		if (source[i] === '{') return i;
		if (source[i] === '(') {
			const end = findMatching(source, i, '(', ')');
			if (end === undefined) return undefined;
			i = end + 1;
			continue;
		}
		i++;
	}
	return undefined;
}

function findMatching(source: string, start: number, open: string, close: string) {
	let depth = 0;
	for (let i = start; i < source.length; i++) {
		const char = source[i];
		if (char === '"') {
			const end = scanStringEnd(source, i);
			if (end === undefined) return undefined;
			i = end - 1;
		} else if (char === open) {
			depth++;
		} else if (char === close) {
			depth--;
			if (depth === 0) return i;
		}
	}
	return undefined;
}

function skipSpace(source: string, start: number): number {
	let i = start;
	while (i < source.length) {
		const char = source[i];
		if (char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === ',') {
			i++;
		} else if (char === '#') {
			while (i < source.length && source[i] !== '\n') i++;
		} else {
			break;
		}
	}
	return i;
}

function readIdent(source: string, start: number): string {
	let i = start;
	while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) i++;
	return source.slice(start, i);
}
