import type { ServiceContext } from '../../core/service';
import { type Cell, KIND, put, type Row } from './model';

// One record for each row that holds a cell, and an index of those rows for each sheet.

function rowKey(docId: string, sid: number, row: number): string {
	return `${docId}|${sid}|${row}`;
}

/**
 * The rows of a sheet that hold a cell, with the width of each, and the bounds of the sheet. A
 * write keeps them in step, so an append or a read does not walk the rows of the sheet.
 */
interface SheetIndex {
	/** Row number to the number of cells up to its last cell. */
	widths: Map<number, number>;
	/** Width to the number of rows of that width. */
	widthCounts: Map<number, number>;
	maxRow: number;
	maxCol: number;
}

function sheetIndex(context: ServiceContext, docId: string, sid: number): SheetIndex {
	const sheets = context.store.index('gsheets.sheets', () => new Map<string, SheetIndex>());
	const key = `${docId}|${sid}`;
	let index = sheets.get(key);
	if (!index) {
		index = { widths: new Map(), widthCounts: new Map(), maxRow: 0, maxCol: 0 };
		sheets.set(key, index);
	}
	return index;
}

/** Sets the width of a row, or removes the row for width 0, and moves the bounds. */
function setWidth(index: SheetIndex, row: number, width: number) {
	const before = index.widths.get(row);
	if (before === width) return;
	if (before !== undefined) {
		const left = (index.widthCounts.get(before) ?? 1) - 1;
		if (left > 0) index.widthCounts.set(before, left);
		else index.widthCounts.delete(before);
	}
	if (width > 0) {
		index.widths.set(row, width);
		index.widthCounts.set(width, (index.widthCounts.get(width) ?? 0) + 1);
		index.maxRow = Math.max(index.maxRow, row);
	} else {
		index.widths.delete(row);
		// Only the removal of the last row walks down, and only over the gap below it.
		if (row === index.maxRow) {
			while (index.maxRow > 0 && !index.widths.has(index.maxRow)) index.maxRow--;
		}
	}
	if (width > index.maxCol) index.maxCol = width;
	else if (before === index.maxCol && !index.widthCounts.has(before)) {
		index.maxCol = Math.max(0, ...index.widthCounts.keys());
	}
}

/** The cells of a row, as a sparse array. A copy: a change needs `writeRow`. */
export function readRow(context: ServiceContext, docId: string, sid: number, row: number): Row {
	const record = context.store.get(KIND.row, rowKey(docId, sid, row));
	const cells: Row = [];
	if (!Array.isArray(record?.cells)) return cells;
	for (const [col, cell] of (record.cells as Array<Cell | null>).entries()) {
		if (cell !== null) cells[col] = cell;
	}
	return cells;
}

export function writeRow(
	context: ServiceContext,
	docId: string,
	sid: number,
	row: number,
	cells: Row,
) {
	const key = rowKey(docId, sid, row);
	let last = cells.length;
	while (last > 0 && cells[last - 1] === undefined) last--;
	const index = sheetIndex(context, docId, sid);
	if (last === 0) {
		context.store.delete(KIND.row, key);
		setWidth(index, row, 0);
		return;
	}
	// A record holds a dense array: JSON has no holes, so an empty cell is `null`.
	const dense = Array.from(cells.slice(0, last), (cell) => (cell === undefined ? null : cell));
	put(context, KIND.row, key, { cells: dense });
	setWidth(index, row, last);
}

/** The last row and the last column that hold a cell, without a walk over the rows. */
export function sheetBounds(context: ServiceContext, docId: string, sid: number) {
	const { maxRow, maxCol } = sheetIndex(context, docId, sid);
	return { maxRow, maxCol };
}

/** The rows of a sheet that hold a cell, in no order. */
export function rowsOf(context: ServiceContext, docId: string, sid: number): number[] {
	return [...sheetIndex(context, docId, sid).widths.keys()];
}

/** Empties the cells of a rectangle. Visits only the rows that hold a cell. */
export function clearCells(
	context: ServiceContext,
	docId: string,
	sid: number,
	r1: number,
	r2: number,
	c1: number,
	c2: number,
) {
	if (r2 < r1 || c2 < c1) return;
	for (const row of rowsOf(context, docId, sid)) {
		if (row < r1 || row > r2) continue;
		const cells = readRow(context, docId, sid, row);
		for (let col = c1; col <= Math.min(c2, cells.length); col++) cells[col - 1] = undefined;
		writeRow(context, docId, sid, row, cells);
	}
}
