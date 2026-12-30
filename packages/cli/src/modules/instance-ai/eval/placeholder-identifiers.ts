import { isRecord } from '@n8n/utils/is-record';

import { lastWordOf } from './test-chat-memory';

const ID_WORDS = new Set(['id', 'ids', 'uuid', 'channel', 'chat']);
/** The caller chooses these IDs, so any text is right: `external_id`, `client_msg_id`. */
const CALLER_OWN_ID = /^(external|client|correlation|request)(_|-|[A-Z])/;
/** Each service needs these. Another ID can be optional, and then an empty text can be right. */
const NEVER_EMPTY = new Set(['chat_id', 'channel']);
const HIDDEN = /redacted/i;

const MAX_ID_CHARS = 300;
const MAX_BODY_CHARS = 100_000;
const MAX_FIELDS = 2_000;
const MAX_DEPTH = 20;

/**
 * Clear forms of a placeholder. A false match would show the user an error that the real service does
 * not give, so a word that can be a real name, such as the channel `#todo`, is not in the list.
 * The text comes from a user: a repeated group must not match the sign that ends it.
 */
const PLACEHOLDER_FORMS = [
	// An expression that n8n did not fill in.
	/\{\{|\$fromAI\(|^(undefined|\[object Object\])$/,
	// `<id>`, `{page_id}`, `[YOUR_ID]`. A Slack mention, such as `<@U123>`, starts with a sign.
	/^(<[a-z][\w -]*>|\{[a-z][\w -]*\}|\[[a-z][\w -]*\])$/i,
	// `SUPPORT_CHAT_ID_TODO`, `YOUR_PAGE_ID`, `REPLACE_ME`.
	/^(?=[A-Z0-9_]*$)(.+_(TODO|TBD|FIXME|PLACEHOLDER|HERE)|(YOUR|INSERT|REPLACE)_.+)$/,
	// `your-channel`, `#your-channel-name`, `page-id-here`. Not `#your-voice` or `#start-here`.
	/^[#@]?your[-_ ]([a-z0-9]+[-_ ])*(id|channel|chat|page|database|board)([-_ ](id|name))?$/i,
	/(^|[-_ ])id[-_ ]here$/i,
	// `xxx`, `C0XXXXXXXXX`, `xxxx-xxxx`.
	/^(-?\d{0,4}|[A-Z]{1,3}\d?)[xX]{3,}(-[xX]{2,})*$/,
];
/** Wrong as an ID only. A path can hold such a word: `/project/TODO` is a project key. */
const PLACEHOLDER_WORDS = /^(TODO|TBD|FIXME|placeholder)$/;

/**
 * The names of the ID fields that hold a placeholder. Never the value: such a field can also hold a
 * secret, for example a session ID with an expression in it. It reads a limited part.
 */
export function findPlaceholderIdsIn(value: unknown): string[] {
	const found: string[] = [];
	let fieldsLeft = MAX_FIELDS;
	const visit = (field: string, entry: unknown, depth: number) => {
		if (fieldsLeft-- <= 0) return;
		if (typeof entry === 'string') {
			if (isPlaceholderId(field, entry)) found.push(field);
			return;
		}
		// Only plain data: a file, a buffer or a stream holds no IDs, and can have an entry for each byte.
		const isList = Array.isArray(entry);
		if (depth >= MAX_DEPTH || (!isList && !isPlainObject(entry))) return;
		for (const [key, child] of Object.entries(entry)) {
			if (fieldsLeft <= 0) return;
			visit(isList ? field : key, child, depth + 1);
		}
	};
	visit('', value, 0);
	return found;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function isPlaceholderId(field: string, value: string): boolean {
	if (field.length > MAX_ID_CHARS || value.length > MAX_ID_CHARS || HIDDEN.test(value))
		return false;
	if (!ID_WORDS.has(lastWordOf(field)) || CALLER_OWN_ID.test(field)) return false;
	const text = value.trim();
	if (text === '') return NEVER_EMPTY.has(field);
	return [...PLACEHOLDER_FORMS, PLACEHOLDER_WORDS].some((form) => form.test(text));
}

/** The places in the path, the query and the body of a request that hold a placeholder. */
export function findPlaceholderIds(request: {
	url: string;
	qs?: unknown;
	body?: unknown;
}): string[] {
	const found = [
		...findPlaceholderIdsIn(readBody(request.body)),
		...findPlaceholderIdsIn(request.qs),
	];
	if (request.url.length > MAX_BODY_CHARS || !URL.canParse(request.url)) return found;
	const { pathname, searchParams } = new URL(request.url);
	const segments = pathname
		.split('/', MAX_FIELDS)
		.filter((segment) => segment.length <= MAX_ID_CHARS)
		.map((segment) => new URLSearchParams(`v=${segment}`).get('v') ?? '')
		.filter((segment) => !HIDDEN.test(segment))
		.filter((segment) => PLACEHOLDER_FORMS.some((form) => form.test(segment)));
	return [
		...found,
		...findPlaceholderIdsIn(Object.fromEntries(searchParams)),
		...(segments.length > 0 ? ['the URL path'] : []),
	];
}

function readBody(body: unknown): unknown {
	if (typeof body !== 'string') return body;
	if (body.length > MAX_BODY_CHARS) return undefined;
	try {
		return JSON.parse(body);
	} catch {
		return Object.fromEntries(new URLSearchParams(body));
	}
}

/** The rules of a test chat for the IDs of a request. The mock cannot know which objects exist. */
export function identifierRules(placeholders: string[]): string {
	if (placeholders.length > 0) {
		const places = [...new Set(placeholders)].slice(0, 5).join(', ');
		return `This request sends a placeholder, such as TODO or an expression that was not filled in, where the API needs an identifier, in: ${places}. The setup of the caller is not complete, and no such object exists, whatever the other sections say. Return the error that the real API gives for an unknown or malformed value there, with its real status, code and message. A success is wrong.`;
	}
	return [
		'Compare each identifier in this request with the form that this API uses:',
		'1. Words where this API takes only a number or a UUID, or an empty value that this API requires: return the error of the real API, with its real status, code and message. A success is wrong.',
		'2. Any other identifier is VALID, also when you do not know it and when no context names it. The object exists: answer with a success for that same identifier, and never put another object in its place. Fail only when the scenario or an earlier write says that this object fails or is gone. Many APIs take more than one form, such as an ID or a name, so when you are not sure, it is valid. A value such as [REDACTED] or <redacted> hides a valid value.',
	].join('\n');
}
