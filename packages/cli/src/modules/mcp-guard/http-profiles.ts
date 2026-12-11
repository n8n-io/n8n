import { GOOGLE_SHEETS_PROFILE } from './google-sheets-profile';
import { GOOGLE_CALENDAR_PROFILE } from './google-calendar-profile';
import { GOOGLE_DRIVE_PROFILE } from './google-drive-profile';
import { GOOGLE_DOCS_PROFILE } from './google-docs-profile';
import { YOUTUBE_PROFILE } from './youtube-profile';
import { FACEBOOKGRAPH_PROFILE } from './facebook-profile';
import { isRecord } from '@n8n/utils/is-record';
import { WHATSAPP_PROFILE } from './whatsapp-profile';
import { decodeSegment, looksLikeId, type HttpToolArgs } from './http-tool-caller';
import { REDACTED_SECRET, type PathSecretPattern } from './path-secret';

/** The gym makes its own ids. This turns the real ids of a call into those ids, and back in the answer. */
export interface HttpIdMap {
	// `refs` maps a ref of the seed to the native id of the gym.
	toGym: (args: HttpToolArgs, refs: Readonly<Record<string, string>>) => HttpToolArgs;
	fromGym: (json: unknown, refs: Readonly<Record<string, string>>) => unknown;
}

/** What the guard needs to run one HTTP vendor on a gym. The instructions are in `vendors/<name>.md`. */
export interface HttpVendorProfile {
	// Name of the vendor file.
	name: string;
	// The service name that the gym knows, when it differs from the vendor file name.
	gymService?: string;
	// True when the real ids are no UUIDs (Google ids). The hydration then keeps an id that the real
	// data shows word for word, so the agent can use the real id in the gym.
	opaqueIds?: boolean;
	// True when the gym makes up its data (Firecrawl pages). No call reaches the real service, also no read,
	// so a preview chat never uses the credits or the quota of the user.
	gymOnly?: boolean;
	// Facts about the tenant of the gym that a call needs (the ids that the gym made). `data` is the issued
	// credential. `ask` reads a path from the gym.
	gymFacts?: (
		data: Record<string, unknown>,
		ask: (path: string) => Promise<unknown>,
	) => Promise<Record<string, string>>;
	// Changes the args of a call for the gym, for example a real id of the path into the id of the gym.
	toGym?: (args: HttpToolArgs, facts: Readonly<Record<string, string>>) => HttpToolArgs;
	// False for a call that `toGym` leaves as it is. Then the guard does not ask the gym for facts.
	needsGymFacts?: (args: HttpToolArgs) => boolean;
	// Names of query parameters that hold a secret (`access_token`). The guard removes them at once.
	// A real read gets them back. The gym gets the token of the tenant in a header.
	querySecrets?: readonly string[];
	// How the gym issues a bearer, and where the bearer sits in its answer.
	credentialKind: string;
	credentialField: string;
	// The gym issues a credential only for a tenant with an account. Seed one placeholder.
	placeholderSeed: unknown;
	// Set when the API puts a secret in the URL path. The guard removes the secret from the path at once.
	// The real reads get it back, and the gym path gets the token of the tenant.
	pathSecret?: PathSecretPattern;
	// Adds fields to a real JSON answer that the model needs to copy it (decoded text, flat headers).
	enrich?: (json: unknown) => unknown;
	// Last change to an overlay, after the checks. Code adds data here that the real data does not hold.
	finalize?: (overlay: Record<string, unknown>) => Record<string, unknown>;
	// Set when the gym cannot keep the real ids of the objects that a call names (Telegram chats).
	idMap?: HttpIdMap;
	// Real reads for the objects that a call needs in the gym, before the first model turn.
	lookups?: (
		tool: string,
		args: Record<string, unknown>,
		result?: unknown,
	) => Array<{ tool: string; args: Record<string, unknown> }>;
	// False when a real read needs no copy in the gym.
	hydrateRead?: (args: HttpToolArgs, real: unknown) => boolean;
	// A read under an id that only the gym knows (a calendar, a folder) has no real twin by that id.
	// This names the real read that holds the same data, so the gym gets a copy of it first.
	// `ask` reads a path from the gym.
	mirrorRead?: (
		args: HttpToolArgs,
		ask: (path: string) => Promise<unknown>,
	) => Promise<HttpToolArgs | undefined>;
	// True when a read of one object shows only some of its fields. The gym then takes the object again
	// from a later read that shows more.
	partialRead?: (args: Record<string, unknown>) => boolean;
	// Changes the args of the real read only. The gym still gets the args of the call. The real read of
	// Outlook, for example, drops `$select`, so the gym gets the whole message.
	realRead?: (args: HttpToolArgs) => HttpToolArgs;
	// True when a write names an object that the gym must get first. `gymIds` are the ids the gym made.
	hydrateWrite?: (args: HttpToolArgs, gymIds: ReadonlySet<string>) => boolean;
	// What of the body of an upload the model may see. The body of an upload can hold bytes, so the model
	// sees none of it unless this gives a part (such as the parents of a new file).
	uploadBodyForModel?: (args: HttpToolArgs) => unknown;
}

const MAX_BODY = 20_000;
const MAX_LOOKUPS = 8;

const decode = (data: unknown): string =>
	typeof data === 'string' ? Buffer.from(data, 'base64url').toString('utf8') : '';

// The text of the first part of a type, looking through nested parts.
function findBody(part: unknown, mime: string): string | undefined {
	if (!isRecord(part)) return undefined;
	const data = isRecord(part.body) ? part.body.data : undefined;
	if (part.mimeType === mime && typeof data === 'string') return decode(data);
	for (const child of Array.isArray(part.parts) ? part.parts : []) {
		const found = findBody(child, mime);
		if (found !== undefined) return found;
	}
	return undefined;
}

const HEADER_FIELDS: Record<string, string> = {
	from: 'from',
	to: 'to',
	cc: 'cc',
	subject: 'subject',
	'message-id': 'messageId',
	'in-reply-to': 'inReplyTo',
	references: 'references',
};

function enrichMessage(message: Record<string, unknown>): Record<string, unknown> {
	const payload = message.payload;
	if (!isRecord(payload)) return message;
	const hdr: Record<string, string> = {};
	for (const header of Array.isArray(payload.headers) ? payload.headers : []) {
		if (!isRecord(header) || typeof header.name !== 'string' || typeof header.value !== 'string') {
			continue;
		}
		const field = HEADER_FIELDS[header.name.toLowerCase()];
		if (field) hdr[field] = header.value;
	}
	const body = findBody(payload, 'text/plain') ?? findBody(payload, 'text/html') ?? '';
	const out: Record<string, unknown> = {
		...message,
		hdr,
		decodedBody: body.slice(0, MAX_BODY),
		isRead: !(Array.isArray(message.labelIds) ? message.labelIds : []).includes('UNREAD'),
	};
	const millis = Number(message.internalDate);
	if (Number.isFinite(millis)) out.isoDate = new Date(millis).toISOString();
	return out;
}

/** Adds `hdr`, `decodedBody`, `isoDate` and `isRead` to every message, also those in a thread. */
export function enrichGmail(json: unknown): unknown {
	if (Array.isArray(json)) return json.map(enrichGmail);
	if (!isRecord(json)) return json;
	const withMessages = Array.isArray(json.messages)
		? { ...json, messages: json.messages.map(enrichGmail) }
		: json;
	return isRecord(withMessages) && isRecord(withMessages.payload)
		? enrichMessage(withMessages)
		: withMessages;
}

const GMAIL_BASE = '/gmail/v1/users/me';
const OBJECT_IN_PATH = /\/(messages|threads)\/([^/?]+)/;

const fullRead = (kind: 'messages' | 'threads', id: string) => ({
	tool: `read_get_${kind}`,
	args: { method: 'GET', path: `${GMAIL_BASE}/${kind}/${id}`, query: { format: 'full' } },
});

const idsOf = (result: unknown, key: string): string[] => {
	const items = isRecord(result) && Array.isArray(result[key]) ? result[key] : [];
	return items.flatMap((item) => (isRecord(item) && typeof item.id === 'string' ? [item.id] : []));
};

const PLACEHOLDER_ACCOUNT = 'guard@unknown.invalid';

// The gym placeholder account is the only mailbox that the credential of the tenant reads. The checks
// of the plan remove text that the real data lacks, so code sets the account, not the model.
export function withMailbox(overlay: Record<string, unknown>): Record<string, unknown> {
	const native = isRecord(overlay.native) ? overlay.native : undefined;
	const gmail = native && isRecord(native.gmail) ? native.gmail : undefined;
	if (!native || !gmail) return overlay;
	const place = (items: unknown) =>
		Array.isArray(items)
			? items.map((item) => (isRecord(item) ? { ...item, account: PLACEHOLDER_ACCOUNT } : item))
			: items;
	return {
		...overlay,
		native: {
			...native,
			gmail: {
				...gmail,
				...(gmail.messages !== undefined && { messages: place(gmail.messages) }),
				...(gmail.labels !== undefined && { labels: place(gmail.labels) }),
			},
		},
	};
}

export const GMAIL_PROFILE: HttpVendorProfile = {
	name: 'gmail',
	credentialKind: 'google_oauth',
	credentialField: 'oauthTokenData.access_token',
	placeholderSeed: {
		world_version: 1,
		persona: { ref: 'person:me', name: 'Guard', email: PLACEHOLDER_ACCOUNT },
	},
	enrich: enrichGmail,
	finalize: withMailbox,
	lookups: (tool, args, result) => {
		// A list shows only ids. The messages themselves come from reads, and the model copies them.
		if (tool === 'read_list_messages') {
			return idsOf(result, 'messages')
				.slice(0, MAX_LOOKUPS)
				.map((id) => fullRead('messages', id));
		}
		if (tool === 'read_list_threads') {
			return idsOf(result, 'threads')
				.slice(0, MAX_LOOKUPS)
				.map((id) => fullRead('threads', id));
		}
		// A write on an object needs that object in the gym.
		if (tool.startsWith('write_')) {
			const named = OBJECT_IN_PATH.exec(String(args.path));
			if (named && looksLikeId(named[2]))
				return [fullRead(named[1] as 'messages' | 'threads', named[2])];
		}
		return [];
	},
	hydrateRead: (args, real) => {
		// The gym has the system labels. Only a label that the user made needs a copy.
		if (args.path.endsWith('/labels')) {
			const labels = isRecord(real) && Array.isArray(real.labels) ? real.labels : [];
			return labels.some((label) => isRecord(label) && label.type === 'user');
		}
		return true;
	},
	hydrateWrite: (args, gymIds) => {
		const named = OBJECT_IN_PATH.exec(args.path);
		return named !== null && looksLikeId(named[2]) && !gymIds.has(named[2]);
	},
};

// ---- Microsoft Outlook (Graph) ----

const NAMED_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
};

// Plain text of an HTML body. The model reads it and copies it. It is not a security filter.
export function htmlToText(html: string): string {
	return html
		.replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, '')
		.replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])\s*>/gi, '\n')
		.replace(/<[^>]*>/g, '')
		.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec, hex, name) => {
			const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : undefined;
			if (code === undefined) {
				const key = String(name).toLowerCase();
				return Object.hasOwn(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : whole;
			}
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		})
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

const addressOf = (recipient: unknown): string | undefined => {
	const email = isRecord(recipient) ? recipient.emailAddress : undefined;
	return isRecord(email) && typeof email.address === 'string' ? email.address : undefined;
};

const addressesOf = (list: unknown): string[] =>
	(Array.isArray(list) ? list : []).flatMap((item) => addressOf(item) ?? []);

function enrichGraphObject(item: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = { ...item };
	const body = item.body;
	if (isRecord(body) && typeof body.content === 'string') {
		const text =
			String(body.contentType).toLowerCase() === 'html' ? htmlToText(body.content) : body.content;
		out.decodedBody = text.slice(0, MAX_BODY);
	}
	const from = addressOf(item.from);
	if (from !== undefined) out.fromAddress = from;
	if (Array.isArray(item.toRecipients)) out.toAddresses = addressesOf(item.toRecipients);
	if (Array.isArray(item.ccRecipients)) out.ccAddresses = addressesOf(item.ccRecipients);
	// A message has a received time. An event has a start time with a zone, so it is not a plain ISO text.
	if (typeof item.receivedDateTime === 'string') out.isoDate = item.receivedDateTime;
	else if (isRecord(item.start) && typeof item.start.dateTime === 'string') {
		const zone = item.start.timeZone === 'UTC' || item.start.timeZone === undefined ? 'Z' : '';
		out.isoDate = `${item.start.dateTime}${zone}`;
		const end = isRecord(item.end) ? item.end.dateTime : undefined;
		const minutes =
			typeof end === 'string'
				? (Date.parse(`${end}${zone}`) - Date.parse(`${item.start.dateTime}${zone}`)) / 60_000
				: Number.NaN;
		if (Number.isFinite(minutes) && minutes > 0) out.duration = `${Math.round(minutes)}m`;
	}
	return out;
}

/** Adds `decodedBody`, `fromAddress`, `toAddresses`, `ccAddresses` and `isoDate` to messages and events. */
export function enrichOutlook(json: unknown): unknown {
	if (Array.isArray(json)) return json.map(enrichOutlook);
	if (!isRecord(json)) return json;
	if (Array.isArray(json.value)) return { ...json, value: json.value.map(enrichOutlook) };
	return enrichGraphObject(json);
}

const OUTLOOK_PERSONA = 'person:me';

// The gym placeholder account is the only mailbox that the credential of the tenant reads. Code sets
// it, so that a message of a real address with no account in the gym has a mailbox.
export function withOutlookMailbox(overlay: Record<string, unknown>): Record<string, unknown> {
	const native = isRecord(overlay.native) ? overlay.native : undefined;
	const outlook = native && isRecord(native.outlook) ? native.outlook : undefined;
	if (!native || !outlook) return overlay;
	const place = (items: unknown) =>
		Array.isArray(items)
			? items.map((item) => (isRecord(item) ? { ...item, account: OUTLOOK_PERSONA } : item))
			: items;
	return {
		...overlay,
		native: {
			...native,
			outlook: {
				...outlook,
				...(outlook.messages !== undefined && { messages: place(outlook.messages) }),
				...(outlook.folders !== undefined && { folders: place(outlook.folders) }),
				...(outlook.contacts !== undefined && { contacts: place(outlook.contacts) }),
				...(outlook.calendars !== undefined && { calendars: place(outlook.calendars) }),
			},
		},
	};
}

// The last collection of the path that has an id after it, such as `/v1.0/me/messages/<id>/move`.
const GRAPH_OBJECT = /^(.*\/(?:messages|mailFolders|events|contacts|calendars))\/([^/?]+)/;

// `/v1.0/me` or `/v1.0/users/<address>`.
const MAILBOX_PREFIX = /^(\/v1\.0\/(?:me|users\/[^/]+))\//;

const graphObject = (path: string): { base: string; id: string } | undefined => {
	const named = GRAPH_OBJECT.exec(path);
	if (!named) return undefined;
	const id = decodeSegment(named[2]);
	return looksLikeId(id) ? { base: named[1], id } : undefined;
};

const WELL_KNOWN_FOLDERS: ReadonlySet<string> = new Set([
	'inbox',
	'drafts',
	'sent items',
	'deleted items',
	'junk email',
	'archive',
]);

// The lists that hold the system folders: the folders of the mailbox, or the children of its root.
const SYSTEM_FOLDER_LIST =
	/^\/v1\.0\/(?:me|users\/[^/]+)\/mailFolders(?:\/msgfolderroot\/childFolders)?$/i;

const readOf = (base: string, id: string) => ({
	tool: `read_get_${base.split('/').pop()}`,
	args: { method: 'GET', path: `${base}/${encodeURIComponent(id)}` },
});

const GRAPH_CALENDAR_READ =
	/^(\/v1\.0\/(?:me|users\/[^/]+))\/calendars\/[^/]+\/(events|calendarView)$/;
const GRAPH_FOLDER_READ =
	/^(\/v1\.0\/(?:me|users\/[^/]+))\/mailFolders\/([^/]+)\/(messages|childFolders)$/;

// The names that Graph accepts in place of the id of a system folder. These are the system folders
// that the gym has.
const WELL_KNOWN_FOLDER_NAMES: Readonly<Record<string, string>> = {
	inbox: 'inbox',
	drafts: 'drafts',
	'sent items': 'sentitems',
	'deleted items': 'deleteditems',
	'junk email': 'junkemail',
	archive: 'archive',
};

// The gym has one default calendar and the system folders. The agent sees their ids, which the real
// service does not know. The real twin is the default calendar and the system folder of the same name.
async function mirrorOutlookRead(
	args: HttpToolArgs,
	ask: (path: string) => Promise<unknown>,
): Promise<HttpToolArgs | undefined> {
	const calendar = GRAPH_CALENDAR_READ.exec(args.path);
	if (calendar) {
		// A calendar that the user made has no real twin by that id. Only the default calendar has one.
		const named = await ask(args.path.replace(/\/(?:events|calendarView)$/, '')).catch(
			() => undefined,
		);
		return isRecord(named) && named.isDefaultCalendar === true
			? { ...args, path: `${calendar[1]}/${calendar[2]}` }
			: undefined;
	}
	const folder = GRAPH_FOLDER_READ.exec(args.path);
	if (!folder) return undefined;
	const named = await ask(`${folder[1]}/mailFolders/${folder[2]}`).catch(() => undefined);
	const name = isRecord(named) && typeof named.displayName === 'string' ? named.displayName : '';
	const key = name.toLowerCase();
	if (!Object.hasOwn(WELL_KNOWN_FOLDER_NAMES, key) || !isRecord(named)) return undefined;
	const wellKnown = WELL_KNOWN_FOLDER_NAMES[key];
	// A system folder sits at the root. A folder of the user below another folder can have its name.
	const root = await ask(`${folder[1]}/mailFolders/msgfolderroot`).catch(() => undefined);
	const rootId = isRecord(root) && typeof root.id === 'string' ? root.id : undefined;
	return rootId !== undefined && named.parentFolderId === rootId
		? { ...args, path: `${folder[1]}/mailFolders/${wellKnown}/${folder[3]}` }
		: undefined;
}

const MESSAGE_PATH = /\/messages(?:\/[^/]+)?$/;
const MAX_REAL_TOP = 25;

// The node sends `$select` without `body` by default. The gym needs the whole message, so the real read
// asks for it. A page of full bodies is large, so the real read also asks for fewer messages.
function dropMessageSelect(args: HttpToolArgs): HttpToolArgs {
	if (!args.query || !MESSAGE_PATH.test(args.path)) return args;
	const { $select: _select, ...query } = args.query;
	const top = Number(query.$top);
	if (Number.isFinite(top) && top > MAX_REAL_TOP) query.$top = String(MAX_REAL_TOP);
	return { ...args, query };
}

export const OUTLOOK_PROFILE: HttpVendorProfile = {
	name: 'outlook',
	credentialKind: 'ms_oauth',
	credentialField: 'oauthTokenData.access_token',
	placeholderSeed: {
		world_version: 1,
		persona: { ref: OUTLOOK_PERSONA, name: 'Guard', email: PLACEHOLDER_ACCOUNT },
	},
	enrich: enrichOutlook,
	finalize: withOutlookMailbox,
	mirrorRead: mirrorOutlookRead,
	realRead: dropMessageSelect,
	lookups: (tool, args) => {
		// A list holds full messages, so a list needs no extra read. A write on an object needs that
		// object in the gym.
		if (!tool.startsWith('write_')) return [];
		const reads: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const named = graphObject(String(args.path));
		if (named) reads.push(readOf(named.base, named.id));
		// A move names its destination folder in the body.
		const body = isRecord(args.body) ? args.body : undefined;
		const destination = body && typeof body.destinationId === 'string' ? body.destinationId : '';
		const mailbox = MAILBOX_PREFIX.exec(String(args.path))?.[1];
		if (mailbox && looksLikeId(destination))
			reads.push(readOf(`${mailbox}/mailFolders`, destination));
		return reads.slice(0, MAX_LOOKUPS);
	},
	hydrateRead: (args, real) => {
		// The gym has a default calendar. Only a calendar that the user made needs a copy.
		if (/\/calendars$/.test(args.path)) {
			const calendars = isRecord(real) && Array.isArray(real.value) ? real.value : [];
			return calendars.some((c) => isRecord(c) && c.isDefaultCalendar !== true);
		}
		// The gym has the system folders. Only a folder that the user made needs a copy.
		if (/\/(?:mailFolders|childFolders)$/.test(args.path)) {
			const folders = isRecord(real) && Array.isArray(real.value) ? real.value : [];
			// The system folders sit at the root only. A folder of the user below another folder can
			// have the name of a system folder (`Inbox/Archive`), so it needs a copy.
			const atRoot = SYSTEM_FOLDER_LIST.test(args.path);
			return folders.some(
				(folder) =>
					isRecord(folder) &&
					typeof folder.displayName === 'string' &&
					!(atRoot && WELL_KNOWN_FOLDERS.has(folder.displayName.toLowerCase())),
			);
		}
		return true;
	},
	hydrateWrite: (args, gymIds) => {
		const named = graphObject(args.path);
		return named !== undefined && !gymIds.has(named.id);
	},
};

// `/bot<token>/<method>` and `/file/bot<token>/<path>`. Group 1 is `/bot`, group 2 is the token.
const TELEGRAM_PATH_SECRET: PathSecretPattern = /^(\/(?:file\/)?bot)([^/]+)/;
const TELEGRAM_BASE = `/bot${REDACTED_SECRET}`;
const MAX_CHAT_ID = 128;

// A chat id is a number or text such as `@name`. It sits in the body, or in the query of a GET.
// It can be short, so `looksLikeId` is no help: look at the field itself.
function chatIdOf(args: Record<string, unknown>): string | undefined {
	const raw = isRecord(args.body) ? args.body.chat_id : undefined;
	const fromQuery = isRecord(args.query) ? args.query.chat_id : undefined;
	return idText(raw ?? fromQuery);
}

function idText(raw: unknown): string | undefined {
	const id = typeof raw === 'number' ? String(raw) : raw;
	return typeof id === 'string' && id !== '' && id.length <= MAX_CHAT_ID ? id : undefined;
}

const methodOf = (path: string): string => path.split('/').pop() ?? '';

const TELEGRAM_ID_FIELDS = ['chat_id', 'from_chat_id', 'user_id'];
const TELEGRAM_ANSWER_KEYS: ReadonlySet<string> = new Set(['id', ...TELEGRAM_ID_FIELDS]);

// The seed names a person or a chat by its real id (`person:42`). The gym id is the number at the end.
// A private chat has the id of its person.
function telegramIds(refs: Readonly<Record<string, string>>): Map<string, number> {
	const ids = new Map<string, number>();
	for (const [ref, native] of Object.entries(refs)) {
		const real = /^(?:person|chat):(-?\d+)$/.exec(ref)?.[1];
		const gym = /(-?\d+)$/.exec(native)?.[1];
		if (real !== undefined && gym !== undefined) ids.set(real, Number(gym));
	}
	return ids;
}

function swapIdsInAnswer(json: unknown, gymToReal: ReadonlyMap<number, number>): unknown {
	if (Array.isArray(json)) return json.map((item) => swapIdsInAnswer(item, gymToReal));
	if (!isRecord(json)) return json;
	return Object.fromEntries(
		Object.entries(json).map(([key, value]) => {
			const real = typeof value === 'number' ? gymToReal.get(value) : undefined;
			return [
				key,
				real !== undefined && TELEGRAM_ANSWER_KEYS.has(key)
					? real
					: swapIdsInAnswer(value, gymToReal),
			];
		}),
	);
}

const TELEGRAM_ID_MAP: HttpIdMap = {
	toGym: (args, refs) => {
		const ids = telegramIds(refs);
		const gymId = (value: unknown): number | undefined => {
			const id = idText(value);
			return id === undefined ? undefined : ids.get(id);
		};
		const body = isRecord(args.body) ? { ...args.body } : args.body;
		const query = args.query ? { ...args.query } : args.query;
		for (const field of TELEGRAM_ID_FIELDS) {
			if (isRecord(body)) {
				const gym = gymId(body[field]);
				if (gym !== undefined) body[field] = gym;
			}
			const fromQuery = query?.[field];
			const gym = typeof fromQuery === 'string' ? gymId(fromQuery) : undefined;
			if (query && gym !== undefined) query[field] = String(gym);
		}
		return { ...args, ...(body !== undefined && { body }), ...(query !== undefined && { query }) };
	},
	fromGym: (json, refs) =>
		swapIdsInAnswer(
			json,
			new Map([...telegramIds(refs)].map(([real, gym]) => [gym, Number(real)] as const)),
		),
};

export const TELEGRAM_PROFILE: HttpVendorProfile = {
	name: 'telegram',
	credentialKind: 'bot_token',
	credentialField: 'accessToken',
	placeholderSeed: {
		world_version: 1,
		persona: {
			ref: 'person:me',
			name: 'Guard',
			email: 'guard@unknown.invalid',
			telegram: { username: 'guard_user', first_name: 'Guard', started: true },
		},
	},
	pathSecret: TELEGRAM_PATH_SECRET,
	idMap: TELEGRAM_ID_MAP,
	lookups: (tool, args) => {
		// A write on a chat needs that chat in the gym. The real chat gives its type, title and name.
		const chat = tool.startsWith('write_') ? chatIdOf(args) : undefined;
		return chat === undefined
			? []
			: [
					{
						tool: 'read_getChat',
						args: { method: 'POST', path: `${TELEGRAM_BASE}/getChat`, body: { chat_id: chat } },
					},
				];
	},
	hydrateRead: (args) => {
		// The gym has its own bot. A file has no content in a copy.
		if (args.path.startsWith('/file/')) return false;
		return !['getMe', 'getFile'].includes(methodOf(args.path));
	},
	// The gym makes its own chat ids, so an id of the gym never equals a real chat id. Check the field.
	hydrateWrite: (args) => chatIdOf(args) !== undefined,
};

// The AI Gym has no Firecrawl fake yet. The credential and the seed below follow the generic API key
// pattern of the other vendors. See "AI Gym gaps" in the pull request.
export const FIRECRAWL_PROFILE: HttpVendorProfile = {
	name: 'firecrawl',
	gymOnly: true,
	credentialKind: 'api_key',
	credentialField: 'apiKey',
	placeholderSeed: {
		world_version: 1,
		persona: { ref: 'person:me', name: 'Guard', email: 'guard@unknown.invalid' },
	},
};

export const HTTP_PROFILES: readonly HttpVendorProfile[] = [
	GMAIL_PROFILE,
	GOOGLE_SHEETS_PROFILE,
	GOOGLE_CALENDAR_PROFILE,
	GOOGLE_DRIVE_PROFILE,
	GOOGLE_DOCS_PROFILE,
	YOUTUBE_PROFILE,
	WHATSAPP_PROFILE,
	FACEBOOKGRAPH_PROFILE,
	OUTLOOK_PROFILE,
	TELEGRAM_PROFILE,
	FIRECRAWL_PROFILE,
];
