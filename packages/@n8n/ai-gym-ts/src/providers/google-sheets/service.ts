import { createHash } from 'node:crypto';

import { isRecord, json, type ParsedRequest, type RequestTarget } from '../../core/http';
import type { ServiceContext, ServiceDefinition, ServiceReply } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import { CapacityExceededError } from '../../core/tenant';
import type { GymResponse } from '../../core/types';

/**
 * Google Sheets (`sheets.googleapis.com`) and the Drive file calls that the n8n Google Sheets
 * node makes (`www.googleapis.com/drive/v3/files`), as in the reference Gym
 * (`google_sheets` and `google_drive`).
 *
 * The reference Gym has two vendors here. `google-sheets` serves Sheets alone. `google` serves Gmail,
 * Sheets and Google sign-in, and n8n picks it for each Google host that several vendors share.
 * Both read and write the same spreadsheets of a tenant, and each takes the token of the other.
 * This Gym serves the Sheets and Drive part of both, and answers the rest of `google` with 501.
 */
const CONTENT_TYPE = 'application/json; charset=UTF-8';
const EMAIL = 'person@acme.test';
const SHEETS_SCOPE =
	'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets';
const GOOGLE_SCOPE =
	'https://mail.google.com/ https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/bigquery openid email profile';
const TOKEN_TTL = 3599;
const MIME_SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
const DEFAULT_ROWS = 1000;
const DEFAULT_COLUMNS = 26;
const MAX_SHEETS = 16;
/** UTF-8 bytes of one cell, a limit of the reference Gym. */
const MAX_CELL = 4080;
const MAX_TITLE = 96;
const DRIVE_PAGE = 100;
const SLUGS = ['google', 'google-sheets'];

const KIND = {
	doc: 'gsheets.doc',
	row: 'gsheets.row',
	access: 'gsheets.access',
	refresh: 'gsheets.refresh',
	file: 'gdrive.file',
} as const;

const MISSING_CREDENTIAL =
	'Request is missing required authentication credential. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.';
const INVALID_CREDENTIAL =
	'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.';

/** A cell: a string, a number or a boolean. An empty cell has no value. */
type Cell = string | number | boolean;

/** The cells of a row from column A. An empty cell is `undefined`. */
type Row = Array<Cell | undefined>;

interface SheetMeta {
	sid: number;
	idx: number;
	rows: number;
	cols: number;
	title: string;
}

interface Doc extends StoredRecord {
	id: string;
	title: string;
	locale: string;
	owner: string;
	nextSheetId: number;
	sheets: SheetMeta[];
}

function definition(slug: 'google' | 'google-sheets', hosts: string[]): ServiceDefinition {
	return {
		slug,
		hosts,
		tokenPrefix: slug === 'google' ? 'ya29.g_' : 'ya29.gs_',

		mintCredential(context, token) {
			const short = slug === 'google' ? 'g' : 'gs';
			const refresh = derive(`1//0${short}_`, [context.tenantId, EMAIL, 'refresh', slug], 48);
			put(context, KIND.refresh, refresh, { scope: scopeOf(slug) });
			const client = derive('', [context.tenantId, 'client', slug], 16);
			return {
				service: slug,
				token,
				email: EMAIL,
				client_id: `${clientNumber(client)}-${client.toLowerCase()}.apps.googleusercontent.com`,
				client_secret: `GOCSPX-${derive('', [context.tenantId, 'secret', slug], 24).toLowerCase()}`,
				access_token: token,
				refresh_token: refresh,
				token_type: 'Bearer',
				expires_in: TOKEN_TTL,
				scope: scopeOf(slug),
				...(slug === 'google'
					? {
							auth_uri: 'https://accounts.google.com/o/oauth2/v2/auth',
							token_uri: 'https://oauth2.googleapis.com/token',
						}
					: {}),
			};
		},

		handle(context, request) {
			return route(context, request, slug);
		},

		replyWithoutTenant(): GymResponse {
			return unauthorized(INVALID_CREDENTIAL).response;
		},

		stateView(context) {
			return {
				service: slug,
				spreadsheets: context.store.list(KIND.doc).map((doc) => ({
					spreadsheetId: doc.id,
					title: doc.title,
					owner: doc.owner,
					sheets: (doc.sheets as SheetMeta[]).map(({ sid, title }) => ({ sheetId: sid, title })),
				})),
			};
		},
	};
}

export const googleSheets = definition('google-sheets', [
	'sheets.googleapis.com',
	'docs.google.com',
	'www.googleapis.com',
	'oauth2.googleapis.com',
	'accounts.google.com',
]);

export const google = definition('google', [
	'accounts.google.com',
	'oauth2.googleapis.com',
	'www.googleapis.com',
	'gmail.googleapis.com',
	'sheets.googleapis.com',
	'docs.google.com',
]);

function route(context: ServiceContext, request: ParsedRequest, slug: string): ServiceReply {
	const { method, path } = request;
	if (method === 'POST' && (path === '/token' || path === '/o/oauth2/token')) {
		return token(context, request);
	}
	const sheetsPath = path === '/v4/spreadsheets' || path.startsWith('/v4/spreadsheets/');
	const drivePath = path === '/drive/v3/files' || path.startsWith('/drive/v3/files/');
	if (!sheetsPath && !drivePath)
		return notImplemented(path, slug === 'google' && !sheetsHost(request));
	const caller = authenticate(context, request);
	if ('response' in caller) return caller;
	if (drivePath) return drive(context, request, caller.email);
	if (path === '/v4/spreadsheets') {
		return method === 'POST'
			? createSpreadsheet(context, request, caller.email)
			: notImplemented(path);
	}
	return spreadsheet(context, request, caller.email);
}

function sheetsHost(request: RequestTarget): boolean {
	return request.host === 'sheets.googleapis.com' || request.host === 'docs.google.com';
}

// ---------------------------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------------------------

function scopeOf(slug: string): string {
	return slug === 'google' ? GOOGLE_SCOPE : SHEETS_SCOPE;
}

/** A token that a Google service of the tenant minted or refreshed. */
function authenticate(
	context: ServiceContext,
	request: ParsedRequest,
): { email: string } | ServiceReply {
	const header = request.headers.authorization ?? '';
	let token: string | undefined;
	if (header.startsWith('Bearer ')) token = header.slice(7).trim();
	else token = request.query.get('access_token') || undefined;
	if (token === undefined) return unauthorized(MISSING_CREDENTIAL);
	if (!token) return unauthorized(INVALID_CREDENTIAL);
	const owned = SLUGS.some((slug) => context.ownsToken(slug, token));
	if (!owned && !context.store.get(KIND.access, tokenKey(token))) {
		return unauthorized(INVALID_CREDENTIAL);
	}
	return { email: EMAIL };
}

/** `POST /token` with a refresh token that the tenant minted. */
function token(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const fields = request.fields ?? {};
	const field = (name: string) => (typeof fields[name] === 'string' ? fields[name] : '');
	if (field('grant_type') !== 'refresh_token') {
		return oauthError(400, 'unsupported_grant_type', 'Unsupported grant_type');
	}
	const refresh = field('refresh_token');
	if (!refresh) return oauthError(400, 'invalid_request', 'Missing refresh_token');
	const record = context.store.get(KIND.refresh, refresh);
	if (!record) return oauthError(400, 'invalid_grant', 'Token has been expired or revoked.');
	const access = derive('ya29.gs_', [context.tenantId, refresh, String(context.nextSeq())], 40);
	put(context, KIND.access, tokenKey(access), { scope: record.scope });
	return reply(200, {
		access_token: access,
		token_type: 'Bearer',
		expires_in: TOKEN_TTL,
		scope: record.scope,
	});
}

// ---------------------------------------------------------------------------------------------
// Spreadsheets
// ---------------------------------------------------------------------------------------------

function createSpreadsheet(
	context: ServiceContext,
	request: ParsedRequest,
	owner: string,
): ServiceReply {
	if (request.invalidJson) return invalid('Invalid JSON body');
	const body = request.fields ?? {};
	const properties = isRecord(body.properties) ? body.properties : {};
	const title = fitting(properties.title, MAX_TITLE) || 'Untitled spreadsheet';
	const locale = fitting(properties.locale, 24) || 'en_US';
	const sheets: SheetMeta[] = [];
	for (const item of Array.isArray(body.sheets) ? body.sheets : []) {
		if (sheets.length >= MAX_SHEETS) break;
		const sheetTitle = isRecord(item) && isRecord(item.properties) ? item.properties.title : '';
		const name = fitting(sheetTitle, MAX_TITLE);
		if (!name) continue;
		sheets.push(newSheet(sheets.length, sheets.length, name));
	}
	if (sheets.length === 0) sheets.push(newSheet(0, 0, 'Sheet1'));
	const id = newDocId(context);
	const doc: Doc = { id, title, locale, owner, nextSheetId: sheets.length, sheets };
	put(context, KIND.doc, id, doc);
	put(context, KIND.file, id, { id, name: title, mimeType: MIME_SPREADSHEET, owner });
	context.recordChange('spreadsheet.created', { type: 'spreadsheet', id });
	return reply(200, spreadsheetJson(context, doc));
}

function newSheet(sid: number, idx: number, title: string): SheetMeta {
	return { sid, idx, rows: DEFAULT_ROWS, cols: DEFAULT_COLUMNS, title };
}

/** `1` and 32 letters and digits, from the tenant and a sequence, as the reference Gym makes them. */
function newDocId(context: ServiceContext): string {
	for (;;) {
		const id = derive('1', [context.tenantId, String(context.nextSeq()), 'doc'], 32);
		if (!context.store.get(KIND.doc, id) && !context.store.get(KIND.file, id)) return id;
	}
}

function spreadsheet(
	context: ServiceContext,
	request: ParsedRequest,
	caller: string,
): ServiceReply {
	const { method } = request;
	if (!['GET', 'HEAD', 'POST', 'PUT'].includes(method)) {
		return {
			response: json(405, 'Method Not Allowed\n', 'text/plain; charset=utf-8'),
			eventType: '',
			ok: false,
		};
	}
	const tail = request.path.slice('/v4/spreadsheets/'.length);
	const cut = [tail.indexOf('/'), tail.indexOf(':')].filter((at) => at >= 0);
	const end = cut.length > 0 ? Math.min(...cut) : tail.length;
	const id = tail.slice(0, end);
	const rest = tail.slice(end);
	const stored = id ? (context.store.get(KIND.doc, id) ?? standIn(context, id, caller)) : undefined;
	if (!stored) return notFound();
	const doc = stored as Doc;
	if (doc.owner.toLowerCase() !== caller.toLowerCase()) {
		return errorStatus(
			403,
			'PERMISSION_DENIED',
			'FORBIDDEN',
			'The caller does not have permission',
		);
	}
	if (method === 'GET' || method === 'HEAD') {
		if (rest === '') return reply(200, spreadsheetJson(context, doc));
		if (rest === '/values:batchGet') return batchGet(context, request, doc);
		if (rest.startsWith('/values/')) return getValues(context, request, doc, rest.slice(8));
		return notFound();
	}
	if (method === 'POST') {
		if (rest === ':batchUpdate') return batchUpdate(context, request, doc);
		if (rest === '/values:batchUpdate') return batchUpdateValues(context, request, doc);
		if (rest === '/values:batchClear') return batchClear(context, request, doc);
		if (rest.startsWith('/values/')) {
			const range = rest.slice(8);
			if (range.endsWith(':append')) return appendValues(context, request, doc, range.slice(0, -7));
			if (range.endsWith(':clear')) return clearValues(context, doc, range.slice(0, -6));
			if (range.endsWith(':batchUpdate')) return batchUpdateValues(context, request, doc);
		}
		return notFound();
	}
	if (!rest.startsWith('/values/')) return notFound();
	const range = rest.slice(8);
	if (/:(append|clear|batchUpdate)$/.test(range)) return notFound();
	return putValues(context, request, doc, range);
}

/** The ID of a spreadsheet of Google: 44 letters, digits, `-` and `_`. This Gym makes 33. */
const GOOGLE_SPREADSHEET_ID = /^[A-Za-z0-9_-]{40,64}$/;

/**
 * A tool of a test chat names a real spreadsheet that the tenant does not have, for example the
 * one its node was set up with. The tenant then opens an empty spreadsheet with that ID and a
 * `Sheet1`, so the tool works on the test world: an append writes the header row from the keys
 * of its input, as the node does on an empty sheet, and a later read sees the rows. A made-up ID
 * still gets 404.
 */
function standIn(context: ServiceContext, id: string, owner: string): Doc | undefined {
	if (!GOOGLE_SPREADSHEET_ID.test(id)) return undefined;
	const doc: Doc = {
		id,
		title: 'Untitled spreadsheet',
		locale: 'en_US',
		owner,
		nextSheetId: 1,
		sheets: [newSheet(0, 0, 'Sheet1')],
	};
	put(context, KIND.doc, id, doc);
	put(context, KIND.file, id, { id, name: doc.title, mimeType: MIME_SPREADSHEET, owner });
	context.recordChange('spreadsheet.created', { type: 'spreadsheet', id });
	return doc;
}

function spreadsheetJson(context: ServiceContext, doc: Doc) {
	return {
		spreadsheetId: doc.id,
		spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${doc.id}/edit`,
		properties: { title: doc.title, locale: doc.locale, timeZone: 'Etc/UTC' },
		sheets: sortedSheets(doc).map((sheet) => {
			const bounds = sheetBounds(context, doc.id, sheet.sid);
			return {
				properties: {
					sheetId: sheet.sid,
					title: sheet.title,
					index: sheet.idx,
					sheetType: 'GRID',
					gridProperties: {
						rowCount: Math.max(sheet.rows, bounds.maxRow),
						columnCount: Math.max(sheet.cols, bounds.maxCol),
					},
				},
			};
		}),
	};
}

function sortedSheets(doc: Doc): SheetMeta[] {
	return [...doc.sheets].sort((a, b) => a.idx - b.idx || a.sid - b.sid);
}

function saveDoc(context: ServiceContext, doc: Doc) {
	put(context, KIND.doc, doc.id, doc);
}

/** `spreadsheets.batchUpdate`. A failed request stops the batch, and the requests before stay. */
function batchUpdate(context: ServiceContext, request: ParsedRequest, stored: Doc): ServiceReply {
	if (request.invalidJson) return invalid('Invalid JSON body');
	const doc: Doc = { ...stored, sheets: stored.sheets.map((sheet) => ({ ...sheet })) };
	const requests = Array.isArray(request.fields?.requests) ? request.fields.requests : [];
	const replies: unknown[] = [];
	for (const item of requests) {
		const outcome = applyBatchRequest(context, doc, isRecord(item) ? item : {});
		if (typeof outcome === 'string') {
			saveDoc(context, doc);
			return apiError(400, 'invalid', outcome);
		}
		replies.push(outcome);
	}
	saveDoc(context, doc);
	return reply(200, { spreadsheetId: doc.id, replies });
}

function applyBatchRequest(
	context: ServiceContext,
	doc: Doc,
	item: Record<string, unknown>,
): Record<string, unknown> | string {
	const body = (name: string) => (isRecord(item[name]) ? item[name] : undefined);
	const add = body('addSheet');
	if (add) {
		const sheet = newSheet(doc.nextSheetId, doc.sheets.length, '');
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

// ---------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------

interface Range {
	sheet: string;
	hasSheet: boolean;
	rowStart: number;
	rowEnd: number;
	colStart: number;
	colEnd: number;
}

interface Resolved {
	sheet: SheetMeta;
	range: Range;
}

function resolveRange(doc: Doc, raw: string): Resolved | ServiceReply {
	const range = parseA1(decodePath(raw));
	const sheets = sortedSheets(doc);
	if (sheets.length === 0) return invalid('spreadsheet has no sheets');
	if (!range.hasSheet || range.sheet === '') return { sheet: sheets[0], range };
	const sheet = sheets.find((candidate) => candidate.title === range.sheet);
	if (!sheet) return invalid(`Sheet with name ${range.sheet} not found`);
	return { sheet, range };
}

function getValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
	raw: string,
): ServiceReply {
	const resolved = resolveRange(doc, raw);
	if ('response' in resolved) return resolved;
	return reply(200, valueRange(context, request, doc, resolved));
}

function batchGet(context: ServiceContext, request: ParsedRequest, doc: Doc): ServiceReply {
	const valueRanges: unknown[] = [];
	for (const param of request.query.getAll('ranges')) {
		for (const part of param.split(',')) {
			if (part.trim() === '') continue;
			const resolved = resolveRange(doc, part.trim());
			if ('response' in resolved) return resolved;
			valueRanges.push(valueRange(context, request, doc, resolved));
		}
	}
	return reply(200, { spreadsheetId: doc.id, valueRanges });
}

function valueRange(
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
		const cells = (row: number) => readRow(context, doc.id, sheet.sid, row);
		for (let col = c1; col <= c2; col++) {
			const column: unknown[] = [];
			for (let row = r1; row <= r2; row++) column.push(show(cells(row)[col - 1]));
			rows.push(column);
		}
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
function checkMatrix(values: unknown): ServiceReply | undefined {
	if (!Array.isArray(values)) return undefined;
	for (const row of values) {
		if (!Array.isArray(row)) continue;
		for (const cell of row) {
			if (typeof cell === 'string' && Buffer.byteLength(cell) > MAX_CELL) return cellTooLong();
			if (typeof cell === 'string' && LONE_SURROGATE.test(cell)) {
				return invalid(
					'A cell holds a string escape that the gym cannot decode, for example one half of a surrogate pair.',
				);
			}
		}
	}
	return undefined;
}

function writeMatrix(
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
		let changed = false;
		for (const [col, value] of items.entries()) {
			if (skipNull && value === null) continue;
			cells[startCol - 1 + col] = toCell(value);
			changed = true;
			counts.cells++;
		}
		if (changed) writeRow(context, docId, sid, startRow + offset, cells);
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

function putValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
	raw: string,
): ServiceReply {
	const resolved = resolveRange(doc, raw);
	if ('response' in resolved) return resolved;
	if (request.rawBody === '' || request.invalidJson || !request.fields) {
		return invalid('Invalid JSON body');
	}
	if (!('values' in request.fields)) return invalid('values must not be empty');
	const refused = checkMatrix(request.fields.values);
	if (refused) return refused;
	const { sheet, range } = resolved;
	const counts = writeMatrix(
		context,
		doc.id,
		sheet.sid,
		Math.max(range.rowStart, 1),
		Math.max(range.colStart, 1),
		request.fields.values,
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

function appendValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
	raw: string,
): ServiceReply {
	const resolved = resolveRange(doc, raw);
	if ('response' in resolved) return resolved;
	if (request.rawBody === '' || request.invalidJson || !request.fields) {
		return invalid('Invalid JSON body');
	}
	const refused = checkMatrix(request.fields.values);
	if (refused) return refused;
	const { sheet, range } = resolved;
	const bounds = sheetBounds(context, doc.id, sheet.sid);
	const writeRow =
		request.query.get('insertDataOption') === 'OVERWRITE' && range.rowStart > 0
			? range.rowStart
			: bounds.maxRow + 1;
	const counts = writeMatrix(
		context,
		doc.id,
		sheet.sid,
		writeRow,
		Math.max(range.colStart, 1),
		request.fields.values,
		true,
	);
	changed(context, doc);
	return reply(200, {
		spreadsheetId: doc.id,
		tableRange: formatRange(sheet.title, range),
		updates: {
			spreadsheetId: doc.id,
			updatedRange: `${quoteSheet(sheet.title)}!A${writeRow}`,
			updatedRows: counts.rows,
			updatedColumns: counts.maxCols,
			updatedCells: counts.cells,
			updatedRow: Math.max(0, writeRow + counts.rows - 1),
		},
	});
}

function clearValues(context: ServiceContext, doc: Doc, raw: string): ServiceReply {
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

function batchUpdateValues(
	context: ServiceContext,
	request: ParsedRequest,
	doc: Doc,
): ServiceReply {
	if (request.rawBody === '' || request.invalidJson || !request.fields) {
		return invalid('Invalid JSON body');
	}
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
		totalRows += counts.rows;
		totalCells += counts.cells;
	}
	changed(context, doc);
	return reply(200, {
		spreadsheetId: doc.id,
		totalUpdatedRows: totalRows,
		totalUpdatedCells: totalCells,
	});
}

function batchClear(context: ServiceContext, request: ParsedRequest, doc: Doc): ServiceReply {
	if (request.rawBody === '' || request.invalidJson || !request.fields) {
		return invalid('Invalid JSON body');
	}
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

function changed(context: ServiceContext, doc: Doc) {
	context.recordChange('spreadsheet.updated', { type: 'spreadsheet', id: doc.id });
}

// ---------------------------------------------------------------------------------------------
// Cells: one record for each row that holds a cell, and an index of those rows for each sheet
// ---------------------------------------------------------------------------------------------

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
		index.maxCol = Math.max(index.maxCol, width);
		return;
	}
	index.widths.delete(row);
	// Only the removal of the last row walks down, and only over the gap below it.
	if (row === index.maxRow) {
		while (index.maxRow > 0 && !index.widths.has(index.maxRow)) index.maxRow--;
	}
	if (before === index.maxCol && !index.widthCounts.has(before)) {
		index.maxCol = Math.max(0, ...index.widthCounts.keys());
	}
}

/** The cells of a row, as a sparse array. A copy: a change needs `writeRow`. */
function readRow(context: ServiceContext, docId: string, sid: number, row: number): Row {
	const record = context.store.get(KIND.row, rowKey(docId, sid, row));
	const cells: Row = [];
	if (!Array.isArray(record?.cells)) return cells;
	for (const [col, cell] of (record.cells as Array<Cell | null>).entries()) {
		if (cell !== null) cells[col] = cell;
	}
	return cells;
}

function writeRow(context: ServiceContext, docId: string, sid: number, row: number, cells: Row) {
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
function sheetBounds(context: ServiceContext, docId: string, sid: number) {
	const { maxRow, maxCol } = sheetIndex(context, docId, sid);
	return { maxRow, maxCol };
}

/** The rows of a sheet that hold a cell, in no order. */
function rowsOf(context: ServiceContext, docId: string, sid: number): number[] {
	return [...sheetIndex(context, docId, sid).widths.keys()];
}

function clearCells(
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

// ---------------------------------------------------------------------------------------------
// A1 notation
// ---------------------------------------------------------------------------------------------

function parseA1(raw: string): Range {
	const range: Range = {
		sheet: '',
		hasSheet: false,
		rowStart: 0,
		rowEnd: 0,
		colStart: 0,
		colEnd: 0,
	};
	const trimmed = raw.trim();
	if (trimmed === '') return range;
	let sheetPart = trimmed;
	let cellPart = '';
	const bang = trimmed.indexOf('!');
	if (bang >= 0) {
		sheetPart = trimmed.slice(0, bang);
		cellPart = trimmed.slice(bang + 1).trim();
		range.hasSheet = true;
	}
	if (cellPart === '') {
		if (range.hasSheet) {
			range.sheet = unquote(sheetPart.trim());
			return range;
		}
		if (!looksLikeCell(sheetPart)) {
			range.sheet = unquote(sheetPart);
			range.hasSheet = true;
			return range;
		}
		cellPart = sheetPart;
	} else {
		range.sheet = unquote(sheetPart.trim());
	}
	const colon = cellPart.indexOf(':');
	const start = parseCell(colon >= 0 ? cellPart.slice(0, colon) : cellPart);
	const end = parseCell(colon >= 0 ? cellPart.slice(colon + 1) : cellPart);
	range.rowStart = start.row;
	range.colStart = start.col;
	range.rowEnd = end.row;
	range.colEnd = end.col;
	return range;
}

function parseCell(raw: string): { row: number; col: number } {
	const match = /^\$*([A-Za-z]*)\$*(\d*)$/.exec(raw.trim());
	if (!match) return { row: 0, col: 0 };
	let col = 0;
	for (const letter of match[1].toUpperCase()) col = col * 26 + letter.charCodeAt(0) - 64;
	return { row: match[2] ? Number(match[2]) : 0, col };
}

function looksLikeCell(text: string): boolean {
	const parts = text.split(':');
	if (parts.length > 4) return false;
	return parts.every((part) => {
		const match = /^\$*([A-Za-z]*)\$*(\d*)$/.exec(part.trim());
		return match !== null && (match[1] !== '' || match[2] !== '') && match[1].length <= 3;
	});
}

function unquote(raw: string): string {
	if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
		return raw.slice(1, -1).replaceAll("''", "'").slice(0, 64);
	}
	return raw.slice(0, 64);
}

function columnLetters(col: number): string {
	let out = '';
	for (let rest = col; rest > 0; rest = Math.floor((rest - 1) / 26)) {
		out = String.fromCharCode(65 + ((rest - 1) % 26)) + out;
	}
	return out;
}

function quoteSheet(title: string): string {
	if (!/[ !'\-#@$%^&*()[\]{}+=;:,"]/.test(title)) return title;
	return `'${title.replaceAll("'", "''")}'`;
}

function formatRange(title: string, range: Range): string {
	const sheet = quoteSheet(title);
	if (range.rowStart === 0 && range.colStart === 0) return sheet;
	const start = `${columnLetters(range.colStart)}${range.rowStart > 0 ? range.rowStart : ''}`;
	const end = `${columnLetters(range.colEnd)}${range.rowEnd > 0 ? range.rowEnd : ''}`;
	return `${sheet}!${start}${end !== '' && end !== start ? `:${end}` : ''}`;
}

/** Percent-decoding of a path, as the reference Gym reads it: `+` stays, a bad escape stays. */
function decodePath(raw: string): string {
	return raw.replace(/(%[0-9a-fA-F]{2})+/g, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run;
		}
	});
}

// ---------------------------------------------------------------------------------------------
// Drive files (`google_drive`): list, get and delete, for the files that Sheets made
// ---------------------------------------------------------------------------------------------

function drive(context: ServiceContext, request: ParsedRequest, owner: string): ServiceReply {
	const { method, path } = request;
	if (path === '/drive/v3/files' && (method === 'GET' || method === 'HEAD')) {
		return listFiles(context, request, owner);
	}
	const id = path.slice('/drive/v3/files/'.length);
	if (!id || id.includes('/')) return notImplemented(path);
	const file = context.store.get(KIND.file, id);
	if (method === 'GET' || method === 'HEAD') {
		if (!file) return fileNotFound(id);
		return reply(200, projectFile(file, request.query.get('fields'), true));
	}
	if (method === 'DELETE') {
		if (!file) return fileNotFound(id);
		// The reference Gym removes the Drive file and keeps the spreadsheet, which stays readable.
		context.store.delete(KIND.file, id);
		context.recordChange('file.deleted', { type: 'file', id });
		return {
			response: { statusCode: 204, headers: { 'content-type': 'application/json' }, body: '' },
			eventType: '',
			ok: true,
		};
	}
	return notImplemented(path);
}

function listFiles(context: ServiceContext, request: ParsedRequest, owner: string): ServiceReply {
	const filter = driveQuery(request.query.get('q') ?? '');
	const pageSize = Math.max(1, Math.min(1000, Number(request.query.get('pageSize')) || DRIVE_PAGE));
	const token = /^page:(\d+)$/.exec(request.query.get('pageToken') ?? '');
	const skip = token ? Number(token[1]) : 0;
	const files = context.store
		.list(KIND.file)
		.reverse()
		.filter((file) => file.owner === owner && filter(file));
	const page = files.slice(skip, skip + pageSize);
	const fields = request.query.get('fields');
	const body: Record<string, unknown> = {};
	const wanted = fields ? topFields(fields) : undefined;
	if (!wanted || wanted.has('kind')) body.kind = 'drive#fileList';
	const fileFields = wanted ? (wanted.get('files') ?? (wanted.has('files') ? '' : undefined)) : '';
	if (fileFields !== undefined) {
		body.files = page.map((file) => projectFile(file, fileFields || null, false));
	}
	if (skip + page.length < files.length && (!wanted || wanted.has('nextPageToken'))) {
		body.nextPageToken = `page:${skip + page.length}`;
	}
	return reply(200, body);
}

/** The clauses of a Drive query that Sheets needs: on the name and on the MIME type. */
function driveQuery(q: string): (file: StoredRecord) => boolean {
	const tests: Array<(file: StoredRecord) => boolean> = [];
	for (const clause of q.split(/\s+and\s+/i)) {
		const match = /^\s*(name|mimeType)\s*(contains|=|!=)\s*'((?:[^'\\]|\\.)*)'\s*$/.exec(clause);
		if (!match) continue;
		const [, field, op, quoted] = match;
		const value = quoted.replace(/\\(.)/g, '$1');
		tests.push((file) => {
			const actual = typeof file[field] === 'string' ? file[field] : '';
			if (op === 'contains') return actual.toLowerCase().includes(value.toLowerCase());
			return op === '=' ? actual === value : actual !== value;
		});
	}
	return (file) => tests.every((test) => test(file));
}

/** `nextPageToken, files(id, name)` as a map from each top field to its inner fields. */
function topFields(fields: string): Map<string, string> {
	const out = new Map<string, string>();
	let depth = 0;
	let start = 0;
	const add = (part: string) => {
		const trimmed = part.trim();
		if (!trimmed) return;
		const open = trimmed.indexOf('(');
		if (open < 0) out.set(trimmed, '');
		else out.set(trimmed.slice(0, open).trim(), trimmed.slice(open + 1, trimmed.lastIndexOf(')')));
	};
	for (let at = 0; at < fields.length; at++) {
		if (fields[at] === '(') depth++;
		else if (fields[at] === ')') depth--;
		else if (fields[at] === ',' && depth === 0) {
			add(fields.slice(start, at));
			start = at + 1;
		}
	}
	add(fields.slice(start));
	return out;
}

function projectFile(file: StoredRecord, fields: string | null, single: boolean) {
	const all: Record<string, unknown> = {
		kind: 'drive#file',
		id: file.id,
		name: file.name,
		mimeType: file.mimeType,
	};
	if (!fields) return all;
	const known: Record<string, unknown> = {
		...all,
		webViewLink: `https://docs.google.com/spreadsheets/d/${String(file.id)}/edit`,
	};
	const out: Record<string, unknown> = {};
	const names = single ? [...topFields(fields).keys()] : fields.split(',').map((f) => f.trim());
	for (const name of names) if (name in known) out[name] = known[name];
	return out;
}

function fileNotFound(id: string): ServiceReply {
	const message = `File not found: ${id}`;
	return reply(404, {
		error: { code: 404, message, errors: [{ domain: 'global', reason: 'notFound', message }] },
	});
}

// ---------------------------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------------------------

const STATUS_NAMES: Record<number, string> = {
	400: 'INVALID_ARGUMENT',
	401: 'UNAUTHENTICATED',
	403: 'PERMISSION_DENIED',
	404: 'NOT_FOUND',
	409: 'ALREADY_EXISTS',
	429: 'RESOURCE_EXHAUSTED',
	501: 'UNIMPLEMENTED',
	503: 'UNAVAILABLE',
};

function reply(status: number, body: unknown, ok = status < 400): ServiceReply {
	return { response: json(status, body, CONTENT_TYPE), eventType: 'google.request', ok };
}

function apiError(status: number, reason: string, message: string): ServiceReply {
	return reply(status, {
		error: {
			code: status,
			message,
			status: STATUS_NAMES[status] ?? 'INTERNAL',
			errors: [{ message, domain: 'global', reason }],
		},
	});
}

function invalid(message: string): ServiceReply {
	return apiError(400, 'invalid', message);
}

function notFound(): ServiceReply {
	return apiError(404, 'notFound', 'Requested entity was not found.');
}

function cellTooLong(): ServiceReply {
	return invalid(
		`Your input contains more than the maximum of ${MAX_CELL} bytes in a single cell. This is a limit of the gym. The real API accepts 50000 characters.`,
	);
}

/**
 * A path that this Gym does not serve: a 501, so n8n reports a gap of the simulator. The
 * `google` vendor of the reference Gym answers a path of another Google API without a `status` field.
 */
function notImplemented(path: string, plain = false): ServiceReply {
	if (plain) {
		return reply(501, {
			error: {
				code: 501,
				message: 'Method not implemented.',
				errors: [
					{ domain: 'global', reason: 'notImplemented', message: 'Method not implemented.' },
				],
			},
		});
	}
	return apiError(
		501,
		'notImplemented',
		`Google Sheets in the test world does not support ${path} yet. It supports spreadsheets, their sheets and values, and the Drive file list.`,
	);
}

function errorStatus(status: number, name: string, reason: string, message: string): ServiceReply {
	return reply(status, {
		error: {
			code: status,
			message,
			status: name,
			details: [
				{
					'@type': 'type.googleapis.com/google.rpc.ErrorInfo',
					reason,
					domain: 'googleapis.com',
					metadata: {
						service: 'sheets.googleapis.com',
						method: 'google.apps.sheets.v4.SpreadsheetsService',
					},
				},
			],
		},
	});
}

function unauthorized(message: string): ServiceReply {
	const failure = errorStatus(401, 'UNAUTHENTICATED', 'ACCESS_TOKEN_TYPE_UNSUPPORTED', message);
	failure.response.headers['www-authenticate'] =
		'Bearer realm="https://accounts.google.com/", error="invalid_token"';
	return failure;
}

function oauthError(status: number, code: string, description: string): ServiceReply {
	const failure = reply(status, { error: code, error_description: description });
	Object.assign(failure.response.headers, {
		'cache-control': 'no-cache, no-store, max-age=0, must-revalidate',
		pragma: 'no-cache',
	});
	return failure;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function upper(value: unknown): string {
	return typeof value === 'string' ? value.toUpperCase() : '';
}

/** A string that fits `max` UTF-8 bytes, as the reference Gym reads it into a buffer, or `''`. */
function fitting(value: unknown, max: number): string {
	if (typeof value !== 'string') return '';
	return Buffer.byteLength(value) > max ? '' : value;
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A token from a hash of its parts, as `model.deriveToken` of the reference Gym builds one. */
function derive(prefix: string, parts: string[], length: number): string {
	let digest = createHash('sha256')
		.update(parts.map((part) => `${part}\u0000`).join(''))
		.digest();
	let out = prefix;
	for (let at = 0; at < length; at++) {
		if (at > 0 && at % 32 === 0) digest = createHash('sha256').update(digest).digest();
		out += BASE62[digest[at % 32] % BASE62.length];
	}
	return out;
}

function clientNumber(seed: string): string {
	return String(100_000_000_000 + (parseInt(seed.slice(0, 8), 36) % 900_000_000_000));
}

function tokenKey(token: string): string {
	return createHash('sha256').update(token).digest('hex').slice(0, 32);
}

function put(context: ServiceContext, kind: string, key: string, record: StoredRecord) {
	if (!context.store.put(kind, key, record)) throw new CapacityExceededError();
}
