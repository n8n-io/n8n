import { createHash } from 'node:crypto';

import { isRecord, json, type ParsedRequest, type RequestTarget } from '../../core/http';
import type { ServiceContext, ServiceDefinition, ServiceReply } from '../../core/service';
import { CapacityExceededError } from '../../core/tenant';
import type { GymResponse } from '../../core/types';
import { sheetBounds } from './cells';
import {
	type Doc,
	EMAIL,
	fitting,
	KIND,
	MAX_SHEETS,
	MAX_TITLE,
	MIME_SPREADSHEET,
	newSheet,
	put,
	type SheetMeta,
	sortedSheets,
} from './model';
import { errorStatus, invalid, notFound, notImplemented, reply, unauthorized } from './replies';
import { appendValues, getValues, putValues } from './values';

/**
 * Google Sheets (`sheets.googleapis.com`), as in the reference Gym (`google_sheets`).
 *
 * The reference Gym has two vendors here. `google-sheets` serves Sheets alone. `google` serves Gmail,
 * Sheets and Google sign-in, and n8n picks it for each Google host that several vendors share.
 * Both read and write the same spreadsheets of a tenant, and each takes the token of the other.
 * This Gym serves the Sheets part of both, and answers the rest of `google` with 501.
 */
const SHEETS_SCOPE =
	'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets';
const GOOGLE_SCOPE =
	'https://mail.google.com/ https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/bigquery openid email profile';
const TOKEN_TTL = 3599;
const SLUGS = ['google', 'google-sheets'];

const MISSING_CREDENTIAL =
	'Request is missing required authentication credential. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.';
const INVALID_CREDENTIAL =
	'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.';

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
	const sheetsPath = path === '/v4/spreadsheets' || path.startsWith('/v4/spreadsheets/');
	if (!sheetsPath) return notImplemented(path, slug === 'google' && !sheetsHost(request));
	const caller = authenticate(context, request);
	if ('response' in caller) return caller;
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
		if (sheets.some((sheet) => sheet.title === name)) {
			return invalid(`A sheet with the name "${name}" already exists. Please enter another name.`);
		}
		sheets.push(newSheet(sheets.length, sheets.length, name));
	}
	if (sheets.length === 0) sheets.push(newSheet(0, 0, 'Sheet1'));
	const doc: Doc = {
		id: newDocId(context),
		title,
		locale,
		owner,
		nextSheetId: sheets.length,
		sheets,
	};
	saveNewDoc(context, doc);
	return reply(200, spreadsheetJson(context, doc));
}

/** Saves a new spreadsheet with its Drive file, as the reference Gym does. */
function saveNewDoc(context: ServiceContext, doc: Doc) {
	put(context, KIND.doc, doc.id, doc);
	const file = { id: doc.id, name: doc.title, mimeType: MIME_SPREADSHEET, owner: doc.owner };
	if (!context.store.put(KIND.file, doc.id, file)) {
		context.store.delete(KIND.doc, doc.id);
		throw new CapacityExceededError();
	}
	context.recordChange('spreadsheet.created', { type: 'spreadsheet', id: doc.id });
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
	const known = id ? context.store.get(KIND.doc, id) : undefined;
	// A stand-in opens only for a route that this Gym serves, so a refused call leaves nothing behind.
	const stored = known ?? (id && served(method, rest) ? standIn(context, id, caller) : undefined);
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
	if (rest === ':batchUpdate' || /^\/values:(batchGet|batchUpdate|batchClear)$/.test(rest)) {
		return notImplemented(request.path);
	}
	if (method === 'GET' || method === 'HEAD') {
		if (rest === '') return reply(200, spreadsheetJson(context, doc));
		if (rest.startsWith('/values/')) return getValues(context, request, doc, rest.slice(8));
		return notFound();
	}
	if (!rest.startsWith('/values/')) return notFound();
	const range = rest.slice(8);
	if (method === 'POST') {
		if (range.endsWith(':append')) return appendValues(context, request, doc, range.slice(0, -7));
		if (/:(clear|batchUpdate)$/.test(range)) return notImplemented(request.path);
		return notFound();
	}
	if (/:(append|clear|batchUpdate)$/.test(range)) return notFound();
	return putValues(context, request, doc, range);
}

/** `true` for a route of one spreadsheet that `spreadsheet()` answers with a handler. */
function served(method: string, rest: string): boolean {
	if (method === 'GET' || method === 'HEAD') return rest === '' || rest.startsWith('/values/');
	if (!rest.startsWith('/values/')) return false;
	if (method === 'POST') return rest.endsWith(':append');
	return !/:(append|clear|batchUpdate)$/.test(rest);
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
	saveNewDoc(context, doc);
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
