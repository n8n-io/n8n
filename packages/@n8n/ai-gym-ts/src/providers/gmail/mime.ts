/**
 * The part of MIME that the n8n Gmail node sends: headers (folded, RFC 2047 words), a text or
 * HTML body in 7bit, quoted-printable or base64, and one level of multipart parts. A message is a
 * `latin1` string, one character for each byte, so its bytes stay as they were sent.
 */
export interface Header {
	name: string;
	value: string;
}

export interface Part {
	headers: Header[];
	mimeType: string;
	contentType: string;
	body: string;
}

export const fromRaw = (raw: string) => Buffer.from(raw, 'base64url').toString('latin1');
export const toRaw = (message: string) => Buffer.from(message, 'latin1').toString('base64url');
const utf8 = (latin1: string) => Buffer.from(latin1, 'latin1').toString('utf8');
const hexDecode = (text: string) =>
	text.replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** The head and the body, at the first empty line. */
function split(message: string): { head: string; body: string } {
	const match = /(^|\r?\n)\r?\n/.exec(message);
	if (!match) return { head: message, body: '' };
	return {
		head: message.slice(0, match.index),
		body: message.slice(match.index + match[0].length),
	};
}

/** `=?charset?B|Q?text?=` words. The space between two words goes, as RFC 2047 says. */
function decodeWords(value: string): string {
	return value
		.replace(/(\?=)\s+(?==\?)/g, '$1')
		.replace(/=\?[^?]+\?([BbQq])\?([^?]*)\?=/g, (_, encoding: string, text: string) =>
			encoding.toUpperCase() === 'B'
				? Buffer.from(text, 'base64').toString('latin1')
				: hexDecode(text.replace(/_/g, ' ')),
		);
}

export function parseHeaders(head: string): Header[] {
	const headers: Header[] = [];
	for (const line of head.split(/\r?\n/)) {
		const last = headers.at(-1);
		if (/^[ \t]/.test(line) && last) {
			if (line.trim()) last.value = `${last.value} ${line.trim()}`;
		} else if (line.indexOf(':') > 0) {
			const colon = line.indexOf(':');
			headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
		}
	}
	return headers.map(({ name, value }) => ({ name, value: utf8(decodeWords(value)) }));
}

export const headerValue = (headers: Header[], name: string) =>
	headers.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? '';

/** A parameter of a header value, for example `boundary` of `Content-Type`. */
function headerParam(value: string, key: string): string {
	const match = new RegExp(`;\\s*${key}\\s*=\\s*("([^"]*)"|[^;\\s]*)`, 'i').exec(value);
	return match ? (match[2] ?? match[1]) : '';
}

export function readPart(message: string): Part {
	const { head, body } = split(message);
	const headers = parseHeaders(head);
	const contentType = headerValue(headers, 'Content-Type');
	const mimeType = contentType ? contentType.split(';')[0].trim().toLowerCase() : 'text/plain';
	return { headers, mimeType, contentType, body };
}

/** The bytes of a body after its `Content-Transfer-Encoding`. */
export function decodeBody(part: Part): Buffer {
	const encoding = headerValue(part.headers, 'Content-Transfer-Encoding').trim().toLowerCase();
	if (encoding === 'base64') return Buffer.from(part.body.replace(/\s/g, ''), 'base64');
	const text =
		encoding === 'quoted-printable' ? hexDecode(part.body.replace(/=\r?\n/g, '')) : part.body;
	return Buffer.from(text, 'latin1');
}

/** The parts of a multipart body, one level deep. */
export function childParts(part: Part): Part[] {
	const boundary = headerParam(part.contentType, 'boundary');
	if (!part.mimeType.startsWith('multipart/') || !boundary) return [];
	const children: Part[] = [];
	let current: string[] | undefined;
	for (const line of part.body.split(/\r?\n/)) {
		if (line !== `--${boundary}` && line !== `--${boundary}--`) {
			current?.push(line);
			continue;
		}
		if (current) children.push(readPart(current.join('\r\n')));
		if (line.endsWith(`${boundary}--`)) break;
		current = [];
	}
	return children;
}

export const filenameOf = (part: Part) =>
	headerParam(headerValue(part.headers, 'Content-Disposition'), 'filename') ||
	headerParam(part.contentType, 'name');

const ESCAPES: Record<string, string> = {
	'&': 'amp',
	'<': 'lt',
	'>': 'gt',
	'"': 'quot',
	"'": '#39',
};
const ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	nbsp: ' ',
	'#39': "'",
};

function stripHtml(html: string): string {
	return html
		.replace(/<(style|script|head)\b[\s\S]*?(<\/\1>|$)/gi, ' ')
		.replace(/<\/?(p|div|br|li|ul|ol|tr|td|th|table|h[1-6]|blockquote|hr|pre)\b[^>]*>/gi, ' ')
		.replace(/<[^>]*>/g, '')
		.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_, name: string) => ENTITIES[name]);
}

/**
 * The first 200 characters of the text, or of the HTML without tags, HTML-escaped as Gmail does.
 * It reads one level of parts. Part 2 of the port reads nested parts.
 */
export function snippetOf(message: string): string {
	const top = readPart(message);
	const children = childParts(top);
	const parts = (children.length > 0 ? children : [top]).filter((part) => !filenameOf(part));
	const text = parts.find((part) => part.mimeType === 'text/plain');
	const html = parts.find((part) => part.mimeType === 'text/html');
	const plain = text ? decodeBody(text).toString('utf8').trim() : '';
	const source = plain || (html ? stripHtml(decodeBody(html).toString('utf8')) : '');
	const short = [...source.replace(/\s+/g, ' ').trim()].slice(0, 200).join('').trim();
	return short.replace(/[&<>"']/g, (char) => `&${ESCAPES[char]};`);
}

/** The addresses of `To`, `Cc` and `Bcc`, in lower case. */
export function recipients(message: string): string[] {
	const { headers } = readPart(message);
	return ['To', 'Cc', 'Bcc']
		.flatMap((name) => headerValue(headers, name).split(','))
		.map((item) => (/<([^>]*)>/.exec(item)?.[1] ?? item).trim().toLowerCase())
		.filter((address) => address.includes('@'));
}

/**
 * Adds the `From`, `Message-ID` and `Date` headers that a sent message lacks, at the end of the
 * head, as Gmail and the reference Gym do. An empty `From` header counts as missing.
 */
export function completeHeaders(message: string, email: string, nowMs: number): string {
	const { head, body } = split(message);
	const headers = parseHeaders(head);
	const added: string[] = [];
	if (!headerValue(headers, 'From')) added.push(`From: <${email}>`);
	if (!headerValue(headers, 'Message-ID')) added.push(`Message-ID: <${nowMs}.sim@${email}>`);
	if (!headerValue(headers, 'Date')) {
		added.push(`Date: ${new Date(nowMs).toUTCString().replace('GMT', '+0000')}`);
	}
	if (added.length === 0) return message;
	const kept = head
		.split(/(?<=\n)/)
		.filter((line) => !/^from:\s*$/i.test(line.trim()))
		.join('')
		.replace(/[\r\n]+$/, '');
	return `${kept ? `${kept}\r\n` : ''}${added.join('\r\n')}\r\n\r\n${body}`;
}
