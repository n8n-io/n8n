import type { ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceReply } from '../../core/service';
import { decodePath, formatRange, parseA1, quoteSheet, type Range } from './a1';
import { readRow, sheetBounds, writeRow } from './cells';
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
	const counts: WriteCounts = { rows: 0, maxCols: 0, cells: 0 };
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
		if (written) writeRow(context, docId, sid, startRow + offset, cells);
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
