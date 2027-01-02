import { DateTime } from 'luxon';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { isExpression, NodeOperationError } from 'n8n-workflow';

import { getResolvables } from './utilities';

// getNodeParameter() applies this same conversion to its result;
// evaluateExpression() doesn't, so a segment evaluated on its own needs it too.
function toBoundValue(value: unknown): unknown {
	return DateTime.isDateTime(value) ? value.toString() : value;
}

// A match inside a quoted string/identifier is text, not a placeholder or
// identifier reference. Counting ' and " independently can't tell: a stray
// " inside a '...' string throws off the double-quote count and can mask a
// real placeholder after it — so this tracks the one quote (if any) that's
// currently open. '' and "" are the standard escaped-quote forms inside
// their own string. With `bracketIdentifiers`, a SQL Server [identifier] also
// counts: `[` opens it, `]` closes it, and `]]` is an escaped `]`. This does
// not recognize SQL comments (-- or /* */) by default; a $N inside a comment is
// still treated as a placeholder reference. With `bracketIdentifiers`, comments
// are skipped while no quote is open, so a stray ' or [ inside one can't open a
// span and mask a later placeholder: `--` runs to the end of the line and `/*`
// to the next `*/` (no nesting). An index that lies inside a comment returns
// false, so a $N there is still a placeholder reference.
// With `mysqlComments`, MySQL comments are skipped while no quote is open, so a
// stray ' or " inside one can't open a span and mask a later placeholder: `#`
// and `-- ` (the `--` must be followed by whitespace or end of input, so `5--1`
// is arithmetic) run to the end of the line, and `/* */` to the next `*/`. A
// `/*! ... */` executable comment is code, not a comment. An index that lies
// inside a comment is judged on the quotes opened inside that comment only,
// exactly as before: a quoted `'$1'` in a comment stays skipped (so it never
// shifts the `?` binding order) and an unquoted `$1` is still a placeholder.
// `mysqlComments` also applies MySQL's backslash escapes inside '...' and "...":
// a backslash skips the next character, so an escaped quote does not close the
// string and a `#`, `-- ` or `/*` inside a string is never taken for a comment.
export function isInsideQuotes(
	text: string,
	index: number,
	options: { bracketIdentifiers?: boolean; mysqlComments?: boolean } = {},
): boolean {
	let quoteChar: string | null = null;

	for (let i = 0; i < index; i++) {
		const ch = text[i];
		if (quoteChar === null) {
			if (options.mysqlComments) {
				const commentEnd = getMysqlCommentEnd(text, i);
				if (commentEnd !== null) {
					if (index < commentEnd) return isInsideQuotes(text.slice(i, index), index - i);
					i = commentEnd - 1;
					continue;
				}
			}
			if (options.bracketIdentifiers && ch === '-' && text[i + 1] === '-') {
				const lineEnd = text.indexOf('\n', i);
				if (lineEnd === -1 || lineEnd >= index) return false;
				i = lineEnd;
			} else if (options.bracketIdentifiers && ch === '/' && text[i + 1] === '*') {
				const commentEnd = text.indexOf('*/', i + 2);
				if (commentEnd === -1 || commentEnd + 2 > index) return false;
				i = commentEnd + 1;
			} else if (ch === "'" || ch === '"') quoteChar = ch;
			else if (ch === '[' && options.bracketIdentifiers) quoteChar = '[';
		} else {
			const closeChar = quoteChar === '[' ? ']' : quoteChar;
			if (options.mysqlComments && ch === '\\') i++;
			else if (ch === closeChar) {
				if (text[i + 1] === closeChar) i++;
				else quoteChar = null;
			}
		}
	}

	return quoteChar !== null;
}

// If a MySQL comment starts at `start`, returns the index just past it.
function getMysqlCommentEnd(text: string, start: number): number | null {
	const ch = text[start];
	const isDashComment =
		ch === '-' && text[start + 1] === '-' && /^\s?$/.test(text[start + 2] ?? '');
	if (ch === '#' || isDashComment) {
		const lineEnd = text.indexOf('\n', start);
		return lineEnd === -1 ? text.length : lineEnd;
	}
	if (ch === '/' && text[start + 1] === '*' && text[start + 2] !== '!') {
		const close = text.indexOf('*/', start + 2);
		return close === -1 ? text.length : close + 2;
	}
	return null;
}

function findResolvableSpans(text: string): Array<[number, number]> {
	const spans: Array<[number, number]> = [];
	let searchFrom = 0;
	for (const resolvable of getResolvables(text)) {
		const start = text.indexOf(resolvable, searchFrom);
		if (start === -1) continue;
		spans.push([start, start + resolvable.length]);
		searchFrom = start + resolvable.length;
	}
	return spans;
}

// Only commas outside a {{ }} span are delimiters. An empty segment (e.g. the
// leading one in ",foo") is a real positional value, not a gap to drop — only
// a field that is empty outright yields no values at all.
export function splitRawSqlQueryParameters(rawText: string): string[] {
	const text = rawText.replace(/^=+/, '');
	if (text === '') return [];

	const resolvableSpans = findResolvableSpans(text);
	const isInsideResolvable = (index: number) =>
		resolvableSpans.some(([start, end]) => index >= start && index < end);

	const segments: string[] = [];
	let segmentStart = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === ',' && !isInsideResolvable(i)) {
			segments.push(text.slice(segmentStart, i));
			segmentStart = i + 1;
		}
	}
	segments.push(text.slice(segmentStart));

	return segments.map((segment) => segment.trim());
}

// One bound value per segment. A segment that is exactly one expression keeps
// that expression's own type (e.g. a number) when it's the field's only
// segment; anything else — literal text, more than one expression, or a
// collection/array value in a multi-segment field — is rendered to a single
// string, the same way the query text itself is interpolated.
export function evaluateSqlQueryParameterSegments(
	this: IExecuteFunctions,
	segments: string[],
	itemIndex: number,
): unknown[] {
	const renderAsText = (resolvable: string): string => {
		const value = this.evaluateExpression(resolvable, itemIndex);
		if (value === undefined || value === null) return '';
		return typeof value === 'string' ? value : String(toBoundValue(value));
	};

	return segments.map((segment, segmentIndex) => {
		const resolvables = getResolvables(segment);
		if (resolvables.length === 0) return segment;

		if (resolvables.length === 1 && resolvables[0] === segment) {
			const value = toBoundValue(this.evaluateExpression(resolvables[0], itemIndex));
			// A Date is a plain bind value every driver here accepts natively, not
			// a collection — only an array or a plain object needs rejecting below.
			if (
				segments.length === 1 ||
				value === null ||
				value instanceof Date ||
				typeof value !== 'object'
			) {
				// Some drivers (e.g. Snowflake's SDK) only special-case an explicit
				// null, not undefined, so normalize here rather than per driver.
				return value ?? null;
			}

			throw new NodeOperationError(
				this.getNode(),
				'Query Parameters cannot resolve a value with multiple fields (like an array or an object) for one of several comma-separated values. Use a single value for this parameter, or move it to its own expression.',
				{ itemIndex, description: `Parameter ${segmentIndex + 1}` },
			);
		}

		let rendered = segment;
		for (const resolvable of resolvables) {
			rendered = rendered.replace(resolvable, () => renderAsText(resolvable));
		}
		return rendered;
	});
}

// One value per comma-separated segment of the field's text. A fixed-mode
// field (not isExpression) is only ever split on commas and bound as literal
// text; expressions are evaluated solely for a field in expression mode.
export function resolveQueryReplacementSegments(
	this: IExecuteFunctions,
	itemIndex: number,
	literalText: string,
	fieldName = 'queryReplacement',
): unknown[] {
	const options = this.getNode().parameters.options as IDataObject | undefined;
	const rawText = options?.[fieldName];

	if (!isExpression(rawText)) return literalText.split(',').map((entry) => entry.trim());

	const segments = splitRawSqlQueryParameters(rawText);
	return evaluateSqlQueryParameterSegments.call(this, segments, itemIndex);
}

export function resolveSqlQueryParameters(this: IExecuteFunctions, itemIndex: number): unknown[] {
	const evaluated = this.getNodeParameter('options.queryReplacement', itemIndex, '');

	if (Array.isArray(evaluated)) return evaluated;
	if (evaluated === '') return [];
	// Bind null/undefined as NULL; don't treat them as unset.
	if (typeof evaluated !== 'string') return [toBoundValue(evaluated) ?? null];

	return resolveQueryReplacementSegments.call(this, itemIndex, evaluated);
}
