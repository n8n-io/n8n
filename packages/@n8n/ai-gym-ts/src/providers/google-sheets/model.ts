import type { ServiceContext } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import { CapacityExceededError } from '../../core/tenant';

export const EMAIL = 'person@acme.test';
export const MIME_SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
export const DEFAULT_ROWS = 1000;
export const DEFAULT_COLUMNS = 26;
export const MAX_SHEETS = 16;
/** UTF-8 bytes of one cell, a limit of the reference Gym. */
export const MAX_CELL = 4080;
export const MAX_TITLE = 96;

export const KIND = {
	doc: 'gsheets.doc',
	row: 'gsheets.row',
	access: 'gsheets.access',
	refresh: 'gsheets.refresh',
	file: 'gdrive.file',
} as const;

/** A cell: a string, a number or a boolean. An empty cell has no value. */
export type Cell = string | number | boolean;

/** The cells of a row from column A. An empty cell is `undefined`. */
export type Row = Array<Cell | undefined>;

export interface SheetMeta {
	sid: number;
	idx: number;
	rows: number;
	cols: number;
	title: string;
}

export interface Doc extends StoredRecord {
	id: string;
	title: string;
	locale: string;
	owner: string;
	nextSheetId: number;
	sheets: SheetMeta[];
}

export function newSheet(sid: number, idx: number, title: string): SheetMeta {
	return { sid, idx, rows: DEFAULT_ROWS, cols: DEFAULT_COLUMNS, title };
}

export function sortedSheets(doc: Doc): SheetMeta[] {
	return [...doc.sheets].sort((a, b) => a.idx - b.idx || a.sid - b.sid);
}

export function put(context: ServiceContext, kind: string, key: string, record: StoredRecord) {
	if (!context.store.put(kind, key, record)) throw new CapacityExceededError();
}

export function changed(context: ServiceContext, doc: Doc) {
	context.recordChange('spreadsheet.updated', { type: 'spreadsheet', id: doc.id });
}

/** A string that fits `max` UTF-8 bytes, as the reference Gym reads it into a buffer, or `''`. */
export function fitting(value: unknown, max: number): string {
	if (typeof value !== 'string') return '';
	return Buffer.byteLength(value) > max ? '' : value;
}
