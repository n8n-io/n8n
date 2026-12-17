import type { ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceReply } from '../../core/service';
import * as mime from './mime';
import { apiError, invalidArgument, notFound, notServed, reply } from './replies';
import * as world from './world';
import { KIND, type Label, type Message, SYSTEM_LABELS, type Thread } from './world';

/** Limits of this Gym. The real API takes messages up to 25 MB, and 10,000 labels. */
const MAX_RAW_BYTES = 256 * 1024;
const MAX_LABELS = 500;
const VALID_ID = /^[0-9a-f]{1,32}$/;
const RAW_REQUIRED =
	"'raw' RFC822 payload message string or uploading message via /upload/* URL required";

const messageOf = (context: ServiceContext, id: string) =>
	context.store.get(KIND.message, id) as Message | undefined;
const threadOf = (context: ServiceContext, id: string) =>
	context.store.get(KIND.thread, id) as Thread | undefined;

/** Newest first, then by ID, as the reference Gym ranks a mailbox. */
const ranked = (context: ServiceContext) =>
	(context.store.list(KIND.message) as Message[]).sort(
		(a, b) => b.ms - a.ms || b.id.localeCompare(a.id),
	);

export function profile(context: ServiceContext): ServiceReply {
	const { email, messages, threads, history } = world.mailboxOf(context);
	const body = { emailAddress: email, messagesTotal: messages, threadsTotal: threads };
	return reply(200, { ...body, historyId: String(history) }, 'person.read');
}

/**
 * `POST messages/send`. A message to the mailbox itself arrives in its inbox too. A `threadId` of
 * a thread of the mailbox (a reply of the node) adds the message to that thread.
 */
export function send(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const field = request.fields?.raw;
	const message = typeof field === 'string' && !request.invalidJson ? mime.fromRaw(field) : '';
	if (!message) return invalidArgument(RAW_REQUIRED);
	if (message.length > MAX_RAW_BYTES) {
		return invalidArgument(`The message has more than ${MAX_RAW_BYTES} bytes, a limit of the gym.`);
	}
	const mailbox = world.mailboxOf(context);
	const complete = mime.completeHeaders(message, mailbox.email, context.now());
	const labels = mime.recipients(complete).includes(mailbox.email)
		? ['SENT', 'INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
		: ['SENT'];
	const id = world.messageId(mailbox.email, mailbox.seq);
	const history = mailbox.history + 1;
	const [snippet, raw, ms] = [mime.snippetOf(complete), mime.toRaw(complete), context.now()];
	const asked = request.fields?.threadId;
	const known = typeof asked === 'string' ? threadOf(context, asked) : undefined;
	const threadId = known?.id ?? id;
	const thread: Thread = { id: threadId, history, messages: [...(known?.messages ?? []), id] };
	const record: Message = { id, threadId, ms, labels, snippet, raw };
	const { seq, messages, threads } = mailbox;
	const next = {
		...mailbox,
		history,
		seq: seq + 1,
		messages: messages + 1,
		threads: threads + (known ? 0 : 1),
	};
	world.putAll(context, [
		[KIND.message, id, record],
		[KIND.thread, threadId, thread],
		[KIND.mailbox, mailbox.email, next],
	]);
	context.recordChange('email.sent', { type: 'email', id });
	return reply(200, { id, threadId, labelIds: labels }, 'email.sent');
}

/** `GET messages`: pages of `p<offset>` tokens, and the `labelIds` filter. */
export function listMessages(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const { query } = request;
	if (query.get('q')?.trim()) return notServed('search (q) on', 'messages');
	const max = query.get('maxResults') ?? '100';
	if (!/^\s*\d+\s*$/.test(max)) return invalidArgument("Invalid value at 'max_results'");
	const token = query.get('pageToken') ?? 'p0';
	if (!/^p\d{1,9}$/.test(token)) return invalidArgument('Invalid pageToken');
	const [offset, limit] = [Number(token.slice(1)), Math.min(500, Number(max))];
	const wanted = query.getAll('labelIds').filter(Boolean);
	const hidden = query.get('includeSpamTrash') === 'true' ? [] : ['SPAM', 'TRASH'];
	const found = ranked(context).filter(
		({ labels }) =>
			!labels.some((label) => hidden.includes(label)) &&
			wanted.every((label) => labels.includes(label)),
	);
	const shown = found.slice(offset, offset + limit);
	const body: Record<string, unknown> = { resultSizeEstimate: found.length };
	if (shown.length > 0) body.messages = shown.map(({ id, threadId }) => ({ id, threadId }));
	if (shown.length > 0 && offset + shown.length < found.length) {
		body.nextPageToken = `p${offset + shown.length}`;
	}
	return reply(200, body, 'email.listed');
}

function partBody(part: mime.Part) {
	const data = mime.decodeBody(part);
	return { size: data.length, data: data.toString('base64url') };
}

/** The payload of a message. `metadataHeaders` is set for `format=metadata`: headers, no body. */
function payloadOf(message: Message, metadataHeaders?: string[]) {
	const top = mime.readPart(mime.fromRaw(message.raw));
	const wanted = metadataHeaders?.map((name) => name.toLowerCase());
	const headers = wanted?.length
		? top.headers.filter((header) => wanted.includes(header.name.toLowerCase()))
		: top.headers;
	const payload = { partId: '', mimeType: top.mimeType, filename: mime.filenameOf(top), headers };
	if (metadataHeaders) return { ...payload, body: { size: 0 } };
	const children = mime.childParts(top);
	if (children.length === 0) return { ...payload, body: partBody(top) };
	// As in the reference Gym, the parts have no headers. Part 2 of the port reads nested parts.
	const parts = children.map((child, index) => ({
		partId: String(index + 1),
		mimeType: child.mimeType,
		filename: mime.filenameOf(child),
		body: child.mimeType.startsWith('multipart/') ? { size: 0 } : partBody(child),
	}));
	return { ...payload, body: { size: 0 }, parts };
}

function messageJson(message: Message, history: number, request: ParsedRequest) {
	const format = request.query.get('format') ?? 'full';
	const { id, threadId, labels, snippet, ms, raw } = message;
	const base = { id, threadId, labelIds: [...labels], historyId: String(history) };
	if (format === 'minimal') return base;
	const sizeEstimate = Buffer.from(raw, 'base64url').length;
	const full = { ...base, snippet, internalDate: String(ms), sizeEstimate };
	if (format === 'raw') return { ...full, raw };
	const metadata = format === 'full' ? undefined : request.query.getAll('metadataHeaders');
	return { ...full, payload: payloadOf(message, metadata) };
}

export function getMessage(context: ServiceContext, request: ParsedRequest, id: string) {
	if (!VALID_ID.test(id)) return invalidArgument('Invalid id value');
	const message = messageOf(context, id);
	if (!message) return notFound();
	return reply(200, messageJson(message, world.mailboxOf(context).history, request), 'email.read');
}

const stringList = (value: unknown) =>
	Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** `POST messages/{id}/modify`: adds, then removes labels. Each label listed adds a history ID. */
export function modifyMessage(context: ServiceContext, request: ParsedRequest, id: string) {
	if (!VALID_ID.test(id)) return invalidArgument('Invalid id value');
	const message = messageOf(context, id);
	if (!message) return notFound();
	if (request.invalidJson) return invalidArgument('Invalid JSON payload');
	const add = stringList(request.fields?.addLabelIds);
	const remove = stringList(request.fields?.removeLabelIds);
	const unknown = [...add, ...remove].find(
		(label) => !SYSTEM_LABELS.includes(label) && !context.store.get(KIND.label, label),
	);
	if (unknown !== undefined) return invalidArgument(`Invalid label: ${unknown}`);
	const labels = [...new Set([...message.labels, ...add])].filter(
		(label) => !remove.includes(label),
	);
	const mailbox = world.mailboxOf(context);
	const history = mailbox.history + add.length + remove.length;
	world.putAll(context, [
		[KIND.message, id, { ...message, labels }],
		[KIND.mailbox, mailbox.email, { ...mailbox, history }],
	]);
	context.recordChange('email.updated', { type: 'email', id });
	return reply(200, { id, threadId: message.threadId, labelIds: labels }, 'email.updated');
}

const VISIBLE = { labelListVisibility: 'labelShow', messageListVisibility: 'show' };

const labelJson = (label: Label) => ({ ...label, type: 'user' });

const userLabels = (context: ServiceContext) =>
	(context.store.list(KIND.label) as Label[]).sort((a, b) => (a.id < b.id ? -1 : 1));

export function listLabels(context: ServiceContext): ServiceReply {
	const system = SYSTEM_LABELS.map((id) => ({ id, name: id, type: 'system', ...VISIBLE }));
	return reply(
		200,
		{ labels: [...system, ...userLabels(context).map(labelJson)] },
		'object.listed',
	);
}

/** `POST labels`. A name is unique in the mailbox, whatever its case. */
export function createLabel(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const fields = request.fields ?? {};
	const name = typeof fields.name === 'string' ? fields.name.trim() : '';
	if (request.invalidJson) return invalidArgument('Invalid JSON payload');
	if (!name || name.length > 225) return invalidArgument('Missing label name');
	const id = world.labelId(name);
	const existing = userLabels(context);
	if (
		existing.some((label) => label.id === id || label.name.toLowerCase() === name.toLowerCase())
	) {
		return apiError(409, 'duplicate', 'Label name exists or conflicts with another label name.');
	}
	if (existing.length >= MAX_LABELS) return invalidArgument('Too many labels for the gym.');
	const text = (key: keyof typeof VISIBLE, value = fields[key]) =>
		typeof value === 'string' && value ? value : VISIBLE[key];
	const label: Label = {
		id,
		name,
		labelListVisibility: text('labelListVisibility'),
		messageListVisibility: text('messageListVisibility'),
	};
	world.putAll(context, [[KIND.label, id, label]]);
	context.recordChange('label.created', { type: 'label', id });
	return reply(200, labelJson(label), 'object.created');
}

/** A thread with its messages, oldest first. Each message has the history ID of the thread. */
export function getThread(context: ServiceContext, request: ParsedRequest, id: string) {
	if (!VALID_ID.test(id)) return invalidArgument('Invalid id value');
	const thread = threadOf(context, id);
	if (!thread) return notFound();
	const messages = thread.messages
		.map((messageId) => messageOf(context, messageId))
		.filter((message): message is Message => message !== undefined)
		.map((message) => messageJson(message, thread.history, request));
	return reply(200, { id, historyId: String(thread.history), messages }, 'email_thread.read');
}

export const messagesView = (context: ServiceContext) =>
	ranked(context).map(({ id, threadId, labels, snippet }) => ({ id, threadId, labels, snippet }));
