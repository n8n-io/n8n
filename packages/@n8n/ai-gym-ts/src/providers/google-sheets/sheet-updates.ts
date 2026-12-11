import { isRecord, type ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceReply } from '../../core/service';
import { clearCells, readRow, rowsOf, sheetBounds, writeRow } from './cells';
import {
	changed,
	type Doc,
	fitting,
	KIND,
	MAX_TITLE,
	newSheet,
	put,
	type SheetMeta,
} from './model';
import { apiError, invalid, reply } from './replies';

/** `spreadsheets.batchUpdate`. A failed request stops the batch, and the requests before stay. */
export function batchUpdate(
	context: ServiceContext,
	request: ParsedRequest,
	stored: Doc,
): ServiceReply {
	if (request.invalidJson) return invalid('Invalid JSON body');
	const doc: Doc = { ...stored, sheets: stored.sheets.map((sheet) => ({ ...sheet })) };
	const requests = Array.isArray(request.fields?.requests) ? request.fields.requests : [];
	const replies: unknown[] = [];
	for (const item of requests) {
		const outcome = applyBatchRequest(context, doc, isRecord(item) ? item : {});
		if (typeof outcome === 'string') {
			save(context, doc, replies.length);
			return apiError(400, 'invalid', outcome);
		}
		replies.push(outcome);
	}
	save(context, doc, replies.length);
	return reply(200, { spreadsheetId: doc.id, replies });
}

/** Saves the spreadsheet, and records a change when a request of the batch was applied. */
function save(context: ServiceContext, doc: Doc, applied: number) {
	put(context, KIND.doc, doc.id, doc);
	if (applied > 0) changed(context, doc);
}

function applyBatchRequest(
	context: ServiceContext,
	doc: Doc,
	item: Record<string, unknown>,
): Record<string, unknown> | string {
	const body = (name: string) => (isRecord(item[name]) ? item[name] : undefined);
	const add = body('addSheet');
	if (add) {
		// A delete keeps the indexes of the other sheets, as the reference Gym does, so a new
		// sheet goes after the highest index, not at the count of sheets.
		const idx = Math.max(-1, ...doc.sheets.map((other) => other.idx)) + 1;
		const sheet = newSheet(doc.nextSheetId, idx, '');
		doc.nextSheetId++;
		const title = isRecord(add.properties) ? fitting(add.properties.title, MAX_TITLE) : '';
		sheet.title = title || `Sheet${sheet.sid + 1}`;
		doc.sheets.push(sheet);
		return {
			addSheet: { properties: { sheetId: sheet.sid, title: sheet.title, index: sheet.idx } },
		};
	}
	const remove = body('deleteSheet');
	if (remove) {
		const sheet = sheetById(doc, remove.sheetId);
		if (!sheet) return 'no such sheet';
		clearCells(context, doc.id, sheet.sid, 1, Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
		doc.sheets = doc.sheets.filter((candidate) => candidate !== sheet);
		return {};
	}
	const sheetProps = body('updateSheetProperties');
	if (sheetProps) {
		const properties = isRecord(sheetProps.properties) ? sheetProps.properties : undefined;
		const sheet = properties && sheetById(doc, properties.sheetId);
		if (!properties || !sheet) return 'no such sheet';
		const title = fitting(properties.title, MAX_TITLE);
		if (title) sheet.title = title;
		return {};
	}
	const docProps = body('updateSpreadsheetProperties');
	if (docProps) {
		const properties = isRecord(docProps.properties) ? docProps.properties : {};
		doc.title = fitting(properties.title, MAX_TITLE) || doc.title;
		doc.locale = fitting(properties.locale, 24) || doc.locale;
		return {};
	}
	const append = body('appendDimension');
	if (append) {
		const sheet = sheetById(doc, append.sheetId);
		if (!sheet) return 'no such sheet';
		const length = Math.max(0, flexInt(append.length) ?? 0);
		if (upper(append.dimension) === 'COLUMNS') sheet.cols += length;
		else sheet.rows += length;
		return {};
	}
	const dimension = body('deleteDimension');
	if (dimension) return deleteDimension(context, doc, dimension);
	// Named ranges and every other request: an empty reply, as the reference Gym gives for a request
	// that it does not know.
	return {};
}

function deleteDimension(
	context: ServiceContext,
	doc: Doc,
	body: Record<string, unknown>,
): Record<string, unknown> | string {
	if (!isRecord(body.range)) return 'Invalid dimension range.';
	const range = body.range;
	const sheet = sheetById(doc, 'sheetId' in range ? range.sheetId : 0);
	if (!sheet) return 'No grid with id';
	const byRows = upper(range.dimension) !== 'COLUMNS';
	const start = flexInt(range.startIndex) ?? -1;
	const end = flexInt(range.endIndex) ?? -1;
	const size = byRows ? sheet.rows : sheet.cols;
	if (start < 0 || end <= start || end > size) return 'Invalid dimension range.';
	if (start === 0 && end === size) return "You can't delete all the rows/columns on the sheet.";
	const delta = end - start;
	const bounds = sheetBounds(context, doc.id, sheet.sid);
	if (byRows) {
		for (let row = start + 1; row <= end; row++) writeRow(context, doc.id, sheet.sid, row, []);
		for (let row = end + 1; row <= bounds.maxRow; row++) {
			writeRow(context, doc.id, sheet.sid, row - delta, readRow(context, doc.id, sheet.sid, row));
			writeRow(context, doc.id, sheet.sid, row, []);
		}
		sheet.rows = Math.max(0, sheet.rows - delta);
	} else {
		for (const row of rowsOf(context, doc.id, sheet.sid)) {
			const cells = readRow(context, doc.id, sheet.sid, row);
			cells.splice(start, delta);
			writeRow(context, doc.id, sheet.sid, row, cells);
		}
		sheet.cols = Math.max(0, sheet.cols - delta);
	}
	return {};
}

function sheetById(doc: Doc, raw: unknown): SheetMeta | undefined {
	const sid = flexInt(raw);
	if (sid === undefined || sid < 0) return undefined;
	return doc.sheets.find((sheet) => sheet.sid === sid);
}

/** An integer, or a string of one, as the reference Gym reads a sheet ID. `null` and `""` are `0`. */
function flexInt(raw: unknown): number | undefined {
	if (raw === null || raw === undefined || raw === '') return raw === undefined ? undefined : 0;
	const value = typeof raw === 'string' ? Number(raw) : raw;
	return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function upper(value: unknown): string {
	return typeof value === 'string' ? value.toUpperCase() : '';
}
