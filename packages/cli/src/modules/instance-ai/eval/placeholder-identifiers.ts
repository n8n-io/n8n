import { isRecord } from '@n8n/utils/is-record';

import { lastWordOf } from './test-chat-memory';

const ID_WORDS = new Set(['id', 'ids', 'uuid', 'channel', 'chat']);
/** The caller chooses these IDs, so any text is right: `external_id`, `client_msg_id`. */
const CALLER_OWN_ID = /^(external|client|correlation|request)(_|-|[A-Z])/;
/** Each service needs these. Another ID can be optional, and then an empty text can be right. */
const NEVER_EMPTY = new Set(['chat_id', 'channel']);
const HIDDEN = /redacted/i;

/**
 * Clear forms of a placeholder. A false match would show the user an error that the real service does
 * not give, so a word that can be a real name, such as the channel `#todo`, is not in the list.
 */
const PLACEHOLDER_FORMS = [
	// An expression that n8n did not fill in.
	/\{\{.*\}\}|\$fromAI\(|^(undefined|\[object Object\])$/,
	// `<id>`, `{page_id}`, `[YOUR_ID]`. A Slack mention, such as `<@U123>`, starts with a sign.
	/^(<[a-z][\w -]*>|\{[a-z][\w -]*\}|\[[a-z][\w -]*\])$/i,
	// `SUPPORT_CHAT_ID_TODO`, `YOUR_PAGE_ID`, `REPLACE_ME`.
	/^(?=[A-Z0-9_]*$)(.+_(TODO|TBD|FIXME|PLACEHOLDER|HERE)|(YOUR|INSERT|REPLACE)_.+)$/,
	// `your-channel`, `#your-channel-name`, `page-id-here`. Not `#your-voice` or `#start-here`.
	/^[#@]?your[-_ ](\w+[-_ ])*(id|channel|chat|page|database|board)([-_ ](id|name))?$/i,
	/(^|[-_ ])id[-_ ]here$/i,
	// `xxx`, `C0XXXXXXXXX`, `xxxx-xxxx`.
	/^(-?\d{0,4}|[A-Z]{1,3}\d?)[xX]{3,}(-[xX]{2,})*$/,
];
/** Wrong as an ID only. A path can hold such a word: `/project/TODO` is a project key. */
const PLACEHOLDER_WORDS = /^(TODO|TBD|FIXME|placeholder)$/;

/** The ID fields of a value that hold a placeholder, at each depth, as `field = "value"`. */
export function findPlaceholderIdsIn(value: unknown, field = ''): string[] {
	if (Array.isArray(value)) return value.flatMap((item) => findPlaceholderIdsIn(item, field));
	if (isRecord(value)) {
		return Object.entries(value).flatMap(([key, entry]) => findPlaceholderIdsIn(entry, key));
	}
	if (typeof value !== 'string' || HIDDEN.test(value)) return [];
	if (!ID_WORDS.has(lastWordOf(field)) || CALLER_OWN_ID.test(field)) return [];
	const text = value.trim();
	const isPlaceholder = text
		? [...PLACEHOLDER_FORMS, PLACEHOLDER_WORDS].some((form) => form.test(text))
		: NEVER_EMPTY.has(field);
	return isPlaceholder ? [`${field} = ${JSON.stringify(value.slice(0, 100))}`] : [];
}

/** The placeholders in the path, the query and the body of a request. */
export function findPlaceholderIds(request: {
	url: string;
	qs?: unknown;
	body?: unknown;
}): string[] {
	const found = [
		...findPlaceholderIdsIn(readBody(request.body)),
		...findPlaceholderIdsIn(request.qs),
	];
	if (!URL.canParse(request.url)) return found;
	const { pathname, searchParams } = new URL(request.url);
	const segments = pathname
		.split('/')
		.map((segment) => new URLSearchParams(`v=${segment}`).get('v') ?? '')
		.filter((segment) => !HIDDEN.test(segment))
		.filter((segment) => PLACEHOLDER_FORMS.some((form) => form.test(segment)));
	return [
		...found,
		...findPlaceholderIdsIn(Object.fromEntries(searchParams)),
		...segments.map((segment) => `path = ${JSON.stringify(segment)}`),
	];
}

function readBody(body: unknown): unknown {
	if (typeof body !== 'string') return body;
	try {
		return JSON.parse(body);
	} catch {
		return Object.fromEntries(new URLSearchParams(body));
	}
}

/** The rules of a test chat for the IDs of a request. The mock cannot know which objects exist. */
export function identifierRules(placeholders: string[]): string {
	if (placeholders.length > 0) {
		return `This request sends a placeholder where the API needs an identifier: ${placeholders.slice(0, 5).join(', ')}. The setup of the caller is not complete, and no such object exists, whatever the other sections say. Return the error that the real API gives for an unknown or malformed value there, with its real status, code and message. A success is wrong.`;
	}
	return [
		'Compare each identifier in this request with the form that this API uses:',
		'1. Words where this API takes only a number or a UUID, or an empty value that this API requires: return the error of the real API, with its real status, code and message. A success is wrong.',
		'2. Any other identifier is VALID, also when you do not know it and when no context names it. The object exists: answer with a success for that same identifier, and never put another object in its place. Fail only when the scenario or an earlier write says that this object fails or is gone. Many APIs take more than one form, such as an ID or a name, so when you are not sure, it is valid. A value such as [REDACTED] or <redacted> hides a valid value.',
	].join('\n');
}
