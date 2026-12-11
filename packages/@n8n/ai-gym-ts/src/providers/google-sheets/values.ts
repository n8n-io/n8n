import { isRecord, type ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceReply } from '../../core/service';
import { decodePath, formatRange, parseA1, quoteSheet, type Range } from './a1';
import { clearCells, readRow, sheetBounds, writeRow } from './cells';
import {
	type Cell,
	changed,
	type Doc,
	MAX_CELL,
	type Row,
	type SheetMeta,
	sortedSheets,
} from './model';
import { cellTooLong, invalid, reply } from './replies';

export interface Resolved {
	sheet: SheetMeta;
	range: Range;
}

export function resolveRange(doc: Doc, raw: string): Resolved | ServiceReply {
	const decoded = decodePath(raw);
	const range = parseA1(decoded);
	if (!range.valid) return invalid(`Unable to parse range: ${decoded}`);
	const sheets = sortedSheets(doc);
	if (sheets.length === 0) return invalid('spreadsheet has no sheets');
	if (!range.hasSheet || range.sheet === '') return { sheet: sheets[0], range };
	const sheet = sheets.find((candidate) => candidate.title === range.sheet);
	if (!sheet) return invalid(`Sheet with name ${range.sheet} not found`);
	return { sheet, range };
}

export function getValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
	raw: string,
): ServiceReply {
	const resolved = resolveRange(doc, raw);
	if ('response' in resolved) return resolved;
	return reply(200, valueRange(context, request, doc, resolved));
}

/** The cells of a range, read row by row within the bounds of the sheet: no walk over the sheet. */
export function valueRange(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
	{ sheet, range }: Resolved,
) {
	const unformatted =
		(request.query.get('valueRenderOption') ?? '').toUpperCase() === 'UNFORMATTED_VALUE';
	const byColumns = (request.query.get('majorDimension') ?? '').toUpperCase() === 'COLUMNS';
	const bounds = sheetBounds(context, doc.id, sheet.sid);
	const r1 = Math.max(range.rowStart, 1);
	const c1 = Math.max(range.colStart, 1);
	const r2 = range.rowEnd > 0 ? Math.min(range.rowEnd, bounds.maxRow) : bounds.maxRow;
	const c2 = range.colEnd > 0 ? Math.min(range.colEnd, bounds.maxCol) : bounds.maxCol;
	const out: Record<string, unknown> = {
		range: formatRange(sheet.title, range),
		majorDimension: byColumns ? 'COLUMNS' : 'ROWS',
	};
	if (bounds.maxRow === 0 || bounds.maxCol === 0 || r1 > r2 || c1 > c2) return out;
	const show = (cell: Cell | undefined) => cellJson(cell, unformatted);
	const rows: unknown[][] = [];
	if (byColumns) {
		const read: Row[] = [];
		for (let row = r1; row <= r2; row++) read.push(readRow(context, doc.id, sheet.sid, row));
		for (let col = c1; col <= c2; col++) rows.push(read.map((cells) => show(cells[col - 1])));
	} else {
		for (let row = r1; row <= r2; row++) {
			const cells = readRow(context, doc.id, sheet.sid, row);
			let last = Math.min(c2, cells.length);
			while (last >= c1 && cells[last - 1] === undefined) last--;
			rows.push(
				Array.from({ length: Math.max(0, last - c1 + 1) }, (_, at) => show(cells[c1 - 1 + at])),
			);
		}
	}
	out.values = rows;
	return out;
}

function cellJson(cell: Cell | undefined, unformatted: boolean): unknown {
	if (cell === undefined) return '';
	if (typeof cell === 'string') return cell;
	if (unformatted) return cell;
	if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
	return String(cell);
}

interface WriteCounts {
	rows: number;
	/** The rows that got at least one cell. A row of `null` only, with `skipNull`, gets none. */
	writtenRows: number;
	maxCols: number;
	cells: number;
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Checks each cell before the first write, so a refused matrix changes nothing. */
export function checkMatrix(values: unknown): ServiceReply | undefined {
	if (!Array.isArray(values)) return undefined;
	for (const row of values) {
		if (!Array.isArray(row)) continue;
		for (const cell of row) {
			const stored = toCell(cell);
			if (typeof stored === 'string' && Buffer.byteLength(stored) > MAX_CELL) return cellTooLong();
			if (typeof cell === 'string' && LONE_SURROGATE.test(cell)) {
				return invalid(
					'A cell holds a string escape that the gym cannot decode, for example one half of a surrogate pair.',
				);
			}
		}
	}
	return undefined;
}

export function writeMatrix(
	context: ServiceContext,
	docId: string,
	sid: number,
	startRow: number,
	startCol: number,
	values: unknown,
	skipNull: boolean,
): WriteCounts {
	const counts: WriteCounts = { rows: 0, writtenRows: 0, maxCols: 0, cells: 0 };
	if (!Array.isArray(values)) return counts;
	for (const [offset, row] of values.entries()) {
		const items = Array.isArray(row) ? row : [];
		const cells = readRow(context, docId, sid, startRow + offset);
		let written = false;
		for (const [col, value] of items.entries()) {
			if (skipNull && value === null) continue;
			cells[startCol - 1 + col] = toCell(value);
			written = true;
			counts.cells++;
		}
		if (written) {
			writeRow(context, docId, sid, startRow + offset, cells);
			counts.writtenRows++;
		}
		counts.maxCols = Math.max(counts.maxCols, items.length);
		counts.rows++;
	}
	return counts;
}

/** `null` and `""` empty the cell, as in the reference Gym. An object or array is kept as its JSON. */
function toCell(value: unknown): Cell | undefined {
	if (value === null || value === undefined || value === '') return undefined;
	if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		return value;
	}
	return JSON.stringify(value);
}

/** The values of a write body as rows. `majorDimension: COLUMNS` gives each column as an array. */
function bodyRows(fields: Record<string, unknown>): unknown {
	const { values, majorDimension } = fields;
	if (majorDimension !== 'COLUMNS' || !Array.isArray(values)) return values;
	const columns = values.map((column) => (Array.isArray(column) ? column : []));
	const height = Math.max(0, ...columns.map((column) => column.length));
	return Array.from({ length: height }, (_, row) =>
		columns.map((column) => (row < column.length ? column[row] : null)),
	);
}

function hasBody(request: ParsedRequest): request is ParsedRequest & {
	fields: Record<string, unknown>;
} {
	return request.rawBody !== '' && !request.invalidJson && request.fields !== undefined;
}

export function putValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
	raw: string,
): ServiceReply {
	const resolved = resolveRange(doc, raw);
	if ('response' in resolved) return resolved;
	if (!hasBody(request)) return invalid('Invalid JSON body');
	if (!('values' in request.fields)) return invalid('values must not be empty');
	const values = bodyRows(request.fields);
	const refused = checkMatrix(values);
	if (refused) return refused;
	const { sheet, range } = resolved;
	const counts = writeMatrix(
		context,
		doc.id,
		sheet.sid,
		Math.max(range.rowStart, 1),
		Math.max(range.colStart, 1),
		values,
		false,
	);
	if (counts.rows === 0) return invalid('values must not be empty');
	changed(context, doc);
	return reply(200, {
		spreadsheetId: doc.id,
		updatedRange: formatRange(sheet.title, range),
		updatedRows: counts.rows,
		updatedColumns: counts.maxCols,
		updatedCells: counts.cells,
	});
}

/** Writes after the last row of the sheet, which the bounds give without a walk over the rows. */
export function appendValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
	raw: string,
): ServiceReply {
	const resolved = resolveRange(doc, raw);
	if ('response' in resolved) return resolved;
	if (!hasBody(request)) return invalid('Invalid JSON body');
	const values = bodyRows(request.fields);
	const refused = checkMatrix(values);
	if (refused) return refused;
	const { sheet, range } = resolved;
	const bounds = sheetBounds(context, doc.id, sheet.sid);
	const startRow =
		request.query.get('insertDataOption') === 'OVERWRITE' && range.rowStart > 0
			? range.rowStart
			: bounds.maxRow + 1;
	const counts = writeMatrix(
		context,
		doc.id,
		sheet.sid,
		startRow,
		Math.max(range.colStart, 1),
		values,
		true,
	);
	changed(context, doc);
	return reply(200, {
		spreadsheetId: doc.id,
		tableRange: formatRange(sheet.title, range),
		updates: {
			spreadsheetId: doc.id,
			updatedRange: `${quoteSheet(sheet.title)}!A${startRow}`,
			updatedRows: counts.rows,
			updatedColumns: counts.maxCols,
			updatedCells: counts.cells,
			updatedRow: Math.max(0, startRow + counts.rows - 1),
		},
	});
}

export function clearValues(context: ServiceContext, doc: Doc, raw: string): ServiceReply {
	const resolved = resolveRange(doc, raw);
	if ('response' in resolved) return resolved;
	clearRange(context, doc, resolved);
	changed(context, doc);
	return reply(200, {
		spreadsheetId: doc.id,
		clearedRange: formatRange(resolved.sheet.title, resolved.range),
	});
}

function clearRange(context: ServiceContext, doc: Doc, { sheet, range }: Resolved) {
	const bounds = sheetBounds(context, doc.id, sheet.sid);
	const r2 = range.rowEnd > 0 ? range.rowEnd : bounds.maxRow;
	const c2 = range.colEnd > 0 ? range.colEnd : bounds.maxCol;
	clearCells(
		context,
		doc.id,
		sheet.sid,
		Math.max(range.rowStart, 1),
		r2,
		Math.max(range.colStart, 1),
		c2,
	);
}

export function batchGet(context: ServiceContext, request: ParsedRequest, doc: Doc): ServiceReply {
	const valueRanges: unknown[] = [];
	for (const param of request.query.getAll('ranges')) {
		for (const part of splitRanges(param)) {
			if (part.trim() === '') continue;
			const resolved = resolveRange(doc, part.trim());
			if ('response' in resolved) return resolved;
			valueRanges.push(valueRange(context, request, doc, resolved));
		}
	}
	return reply(200, { spreadsheetId: doc.id, valueRanges });
}

/** The ranges of one `ranges` value: split on each comma outside a quoted sheet name. */
function splitRanges(param: string): string[] {
	const parts: string[] = [];
	let quoted = false;
	let start = 0;
	for (let at = 0; at < param.length; at++) {
		if (param[at] === "'") quoted = !quoted;
		else if (param[at] === ',' && !quoted) {
			parts.push(param.slice(start, at));
			start = at + 1;
		}
	}
	parts.push(param.slice(start));
	return parts;
}

export function batchUpdateValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
): ServiceReply {
	if (!hasBody(request)) return invalid('Invalid JSON body');
	const data = Array.isArray(request.fields.data) ? request.fields.data : [];
	for (const item of data) {
		const refused = isRecord(item) ? checkMatrix(item.values) : undefined;
		if (refused) return refused;
	}
	let totalRows = 0;
	let totalCells = 0;
	for (const item of data) {
		if (!isRecord(item) || typeof item.range !== 'string') continue;
		const resolved = resolveRange(doc, item.range);
		if ('response' in resolved) return resolved;
		if (!('values' in item)) continue;
		const counts = writeMatrix(
			context,
			doc.id,
			resolved.sheet.sid,
			Math.max(resolved.range.rowStart, 1),
			Math.max(resolved.range.colStart, 1),
			item.values,
			true,
		);
		totalRows += counts.writtenRows;
		totalCells += counts.cells;
	}
	changed(context, doc);
	return reply(200, {
		spreadsheetId: doc.id,
		totalUpdatedRows: totalRows,
		totalUpdatedCells: totalCells,
	});
}

export function batchClear(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
): ServiceReply {
	if (!hasBody(request)) return invalid('Invalid JSON body');
	const clearedRanges: string[] = [];
	for (const raw of Array.isArray(request.fields.ranges) ? request.fields.ranges : []) {
		if (typeof raw !== 'string') continue;
		const resolved = resolveRange(doc, raw);
		if ('response' in resolved) return invalid('Sheet not found');
		clearRange(context, doc, resolved);
		clearedRanges.push(formatRange(resolved.sheet.title, resolved.range));
	}
	changed(context, doc);
	return reply(200, { spreadsheetId: doc.id, clearedRanges });
}
