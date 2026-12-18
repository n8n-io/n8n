import type { ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceReply } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import { KIND } from './model';
import { notImplemented, reply } from './replies';

const DRIVE_PAGE = 100;

/** Drive files (`google_drive`): list, get and delete, for the files that Sheets made. */
export function drive(
	context: ServiceContext,
	request: ParsedRequest,
	owner: string,
): ServiceReply {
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
			eventType: 'google.request',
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
	// A quoted value, with its escapes, or text outside quotes: `and` splits only the latter.
	const pieces = q.match(/'(?:[^'\\]|\\.)*'|[^']+/g) ?? [];
	const clauses = [''];
	for (const piece of pieces) {
		const parts = piece.startsWith("'") ? [piece] : piece.split(/\s+and\s+/i);
		clauses[clauses.length - 1] += parts[0];
		clauses.push(...parts.slice(1));
	}
	for (const clause of clauses) {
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
