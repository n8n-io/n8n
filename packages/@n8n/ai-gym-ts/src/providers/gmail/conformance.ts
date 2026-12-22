import type { ConformanceCase } from '../../conformance/conformance';

type Memo = Record<string, unknown>;

const API = 'https://www.googleapis.com/gmail/v1/users/me';
const JSON_HEADERS = { accept: 'application/json', 'content-type': 'application/json' };
/** The node asks for these headers when it simplifies a message. */
const NODE_HEADERS =
	'metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Bcc&metadataHeaders=Subject';
/** The receive time of a message comes from the clock of each Gym. */
const TIMES = [/internalDate$/];
const ORDER = [/^body\.messages\[\d+\]\.(id|threadId)$/];

const text = (memo: Memo, key: string) => (typeof memo[key] === 'string' ? memo[key] : 'none');
/** A MIME message from lines that each hold one or more `\n`-separated lines. */
const raw = (...lines: string[]) => ({
	raw: Buffer.from(lines.join('\n').replace(/\n/g, '\r\n')).toString('base64url'),
});

/** Messages as the node builds them with nodemailer: text, HTML (quoted-printable), multipart. */
const MAIL = {
	text: raw(
		'Content-Type: text/plain; charset=utf-8\nTo: <person@gmail.test>\nSubject: Report ready',
		'Message-ID: <0f0e0d0c-0000-4000-8000-000000000001@gmail.test>',
		'Content-Transfer-Encoding: 7bit\nDate: Tue, 15 Dec 2026 10:00:00 +0000\nMIME-Version: 1.0',
		'\nHi, the report is ready.\n\n---\nThis email was sent automatically with n8n',
	),
	html: raw(
		'Content-Type: text/html; charset=utf-8\nFrom: Ops Bot <person@gmail.test>',
		'To: <bob@example.test>, <carol@example.test>\nCc: <dan@example.test>',
		'Subject: Weekly <b>update</b> & more\nMessage-ID: <html@gmail.test>',
		'Content-Transfer-Encoding: quoted-printable\nDate: Tue, 15 Dec 2026 10:05:00 +0000',
		'\n<p>All <b>green</b> &amp; on time.</p><br><em>Sent with <a href=3D"https://n8n.io/?utm_s=',
		'ource=3Dn8n" target=3D"_blank">n8n</a></em>',
	),
	multipart: raw(
		'Content-Type: multipart/alternative;\n boundary="--_NmP-abc-Part_1"\nTo: <person@gmail.test>',
		'Subject: =?UTF-8?Q?Caf=C3=A9_menu?=\nMessage-ID: <alt@gmail.test>',
		'Date: Tue, 15 Dec 2026 10:10:00 +0000\n\n----_NmP-abc-Part_1',
		'Content-Type: text/plain; charset=utf-8\n\nPlain   body here\n----_NmP-abc-Part_1',
		'Content-Type: text/html; charset=utf-8\nContent-Transfer-Encoding: base64\n',
		`${Buffer.from('<p>Html body</p>').toString('base64')}\n----_NmP-abc-Part_1--`,
	),
	bare: raw('To: someone@example.test\nSubject: Bare\n\nNo headers at all'),
};

/** A call of the node. The reference Gym mints a refresh token only, so it uses the sign-in token. */
function call(name: string, method: string, path: string, extra: Partial<ConformanceCase> = {}) {
	const url = path.startsWith('https://') ? path : `${API}${path}`;
	return {
		name,
		service: 'gmail',
		method,
		url: ({ memo }: { memo: Memo }) =>
			url.replace(/\{(\w+)\}/g, (_, key: string) => text(memo, key)),
		noAuth: true,
		headersOf: (memo: Memo) => ({
			...JSON_HEADERS,
			authorization: `Bearer ${text(memo, 'access')}`,
		}),
		...extra,
	} satisfies ConformanceCase;
}

const get = (name: string, path: string, mask?: RegExp[]) => call(name, 'GET', path, { mask });
const post = (name: string, path: string, body: unknown, keep: Record<string, string> = {}) =>
	call(name, 'POST', path, {
		body,
		keep: (reply: unknown, memo: Memo) => {
			for (const [key, field] of Object.entries(keep)) memo[key] = (reply as Memo | null)?.[field];
		},
	});

/** The refresh request of the n8n OAuth2 credential, with the client of the credential. */
const signIn = (name: string, overrides: Record<string, string> = {}, keep = {}) => ({
	...post(name, 'https://oauth2.googleapis.com/token', undefined, keep),
	headersOf: undefined,
	headers: { 'content-type': 'application/x-www-form-urlencoded' },
	bodyOf: (memo: Memo) => {
		const { refresh_token, client_id, client_secret } = memo['credential.gmail'] as Memo;
		const fields = { grant_type: 'refresh_token', refresh_token, client_id, client_secret };
		return new URLSearchParams({ ...(fields as Record<string, string>), ...overrides }).toString();
	},
});

const label = (name: string, labelListVisibility = 'labelShow') => ({
	name,
	labelListVisibility,
	messageListVisibility: 'show',
});

/**
 * Gmail as the n8n Gmail node (v2) calls it: the OAuth2 refresh, then send an email and read it
 * back, labels, label changes and a thread. Part 1 of the port (TRUST-1612).
 */
export const GMAIL_CASES: ConformanceCase[] = [
	signIn('sign in (refresh token)', {}, { access: 'access_token' }),
	signIn('sign in with another client', { client_id: 'x', client_secret: 'y' }),
	signIn('sign in with an unknown refresh token', { refresh_token: '1//0nope' }),
	signIn('sign in without a refresh token', { refresh_token: '' }),
	get('labels (system)', 'https://gmail.googleapis.com/gmail/v1/users/me/labels'),
	get('profile', '/profile'),
	get('messages (none yet)', '/messages'),
	post('send a text email to me', '/messages/send', MAIL.text, { m1: 'id', t1: 'threadId' }),
	post('send an HTML email', '/messages/send', MAIL.html, { m2: 'id' }),
	post('send a multipart email', '/messages/send', MAIL.multipart, { m3: 'id' }),
	post('send an email without From and Date', '/messages/send', MAIL.bare, { m4: 'id' }),
	post('send without raw', '/messages/send', {}),
	post('send invalid JSON', '/messages/send', '{"raw":'),
	// Newest first: the order of the IDs depends on the clock of each Gym. The unit tests check it.
	get('messages (page size 1)', '/messages?maxResults=1', ORDER),
	get('messages (second page)', '/messages?maxResults=1&pageToken=p1', ORDER),
	get('messages in INBOX', '/messages?labelIds=INBOX&maxResults=10', ORDER),
	get('messages (bad maxResults)', '/messages?maxResults=abc'),
	get('get (metadata, node headers)', `/messages/{m1}?format=metadata&${NODE_HEADERS}`, TIMES),
	get('get (raw)', '/messages/{m1}?format=raw', TIMES),
	get('get (full, HTML)', '/messages/{m2}', TIMES),
	get('get (full, multipart)', '/messages/{m3}?format=full', TIMES),
	get('get (metadata, all headers)', '/messages/{m3}?format=metadata', TIMES),
	get('get (minimal)', '/messages/{m2}?format=minimal'),
	// The Gym adds the Message-ID and Date of the send time.
	get('get (headers added on send)', '/messages/{m4}', [...TIMES, /headers\[[34]\]\.value$/]),
	post('create a label', '/labels', label('Reports'), { l1: 'id' }),
	post('create a label (same name, other case)', '/labels', label('reports')),
	post('create a label without name', '/labels', {}),
	post('create a hidden label', '/labels', label('Hidden', 'labelHide')),
	get('labels (with user labels)', '/labels'),
	{
		...post('add a label and mark as read', '/messages/{m1}/modify', undefined),
		bodyOf: (memo: Memo) => ({ addLabelIds: [text(memo, 'l1')], removeLabelIds: ['UNREAD'] }),
	},
	post('modify (invalid JSON)', '/messages/{m1}/modify', '{"addLabelIds":'),
	post('modify an unknown message', '/messages/ffffffffffffffff/modify', { addLabelIds: [] }),
	get('get (minimal, after modify)', '/messages/{m1}?format=minimal'),
	get('thread (metadata, node headers)', `/threads/{t1}?format=metadata&${NODE_HEADERS}`, TIMES),
	get('thread (full)', '/threads/{t1}?format=full', TIMES),
	get('thread (unknown)', '/threads/ffffffffffffffff'),
	get('get (unknown)', '/messages/ffffffffffffffff'),
	get('get (invalid id)', '/messages/NOPE'),
	get('profile (after)', '/profile'),
	get('another user', 'https://www.googleapis.com/gmail/v1/users/other@x.test/messages'),
	get('the user by address', 'https://www.googleapis.com/gmail/v1/users/PERSON@gmail.test/profile'),
	{ ...get('no token', '/messages'), headersOf: undefined },
	{ ...get('bad token', '/messages'), headersOf: () => ({ authorization: 'Bearer x' }) },
	// Last: the reference Gym accepts the label and counts history for it, so later replies would differ.
	post('add an unknown label', '/messages/{m1}/modify', { addLabelIds: ['Label_unknown'] }),
];
