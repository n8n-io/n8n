import { createHash } from 'node:crypto';

import type { ServiceContext } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import { CapacityExceededError } from '../../core/tenant';

/**
 * The default world of Gmail: one mailbox, `person@gmail.test`, with no messages, and the system
 * labels. The address, the first history ID and the ID rules are the ones of the reference Gym, so
 * the replies can be compared with its golden file.
 */
export const EMAIL = 'person@gmail.test';

/** The system labels, in the order of the reference Gym. They are not records. */
export const SYSTEM_LABELS = (
	'CHAT SENT INBOX IMPORTANT TRASH DRAFT SPAM STARRED UNREAD CATEGORY_PERSONAL CATEGORY_SOCIAL ' +
	'CATEGORY_PROMOTIONS CATEGORY_FORUMS CATEGORY_UPDATES'
).split(' ');

export const KIND = {
	mailbox: 'gmail.mailbox',
	message: 'gmail.message',
	thread: 'gmail.thread',
	label: 'gmail.label',
	access: 'gmail.access',
	refresh: 'gmail.refresh',
} as const;

export interface Mailbox extends StoredRecord {
	email: string;
	/** The last history ID. Each new message and each label change adds one. */
	history: number;
	/** The number of the next message, from which its ID is derived. */
	seq: number;
	messages: number;
	threads: number;
}

export interface Message extends StoredRecord {
	id: string;
	threadId: string;
	/** The receive time in milliseconds. */
	ms: number;
	labels: string[];
	snippet: string;
	/** The MIME message, base64url without padding. */
	raw: string;
}

export interface Thread extends StoredRecord {
	id: string;
	/** The history ID when the last message arrived. */
	history: number;
	/** The IDs of its messages, oldest first, so a read does not scan the mailbox. */
	messages: string[];
}

export interface Label extends StoredRecord {
	id: string;
	name: string;
	labelListVisibility: string;
	messageListVisibility: string;
}

export function gmailSeedRecords(): Array<[kind: string, key: string, record: StoredRecord]> {
	const mailbox: Mailbox = { email: EMAIL, history: 1000, seq: 1, messages: 0, threads: 0 };
	return [[KIND.mailbox, EMAIL, mailbox]];
}

export function mailboxOf(context: ServiceContext): Mailbox {
	return context.store.get(KIND.mailbox, EMAIL) as Mailbox;
}

/** Writes all records or none: when the tenant is full, it restores them and the call gets 507. */
export function putAll(context: ServiceContext, writes: Array<[string, string, StoredRecord]>) {
	const before = writes.map(([kind, key]) => context.store.get(kind, key));
	for (const [index, [kind, key, record]] of writes.entries()) {
		if (context.store.put(kind, key, record)) continue;
		for (const [undo, [undoKind, undoKey]] of writes.slice(0, index).entries()) {
			const previous = before[undo];
			if (previous) context.store.put(undoKind, undoKey, previous);
			else context.store.delete(undoKind, undoKey);
		}
		throw new CapacityExceededError();
	}
}

/** The ID of the message number `seq`: 32 hex digits, as the reference Gym derives it. */
export function messageId(email: string, seq: number): string {
	return createHash('sha256').update(`${email}/msg/${seq}/`).digest('hex').slice(0, 32);
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** `prefix` and `length` letters and digits from a hash of `parts`, as the reference Gym makes them. */
export function deriveToken(prefix: string, parts: string[], length: number): string {
	let out = prefix;
	for (let round = 0; out.length < prefix.length + length; round++) {
		const digest = createHash('sha256')
			.update(parts.join(''))
			.update(Buffer.from([round, 0]))
			.digest();
		for (const byte of digest.subarray(0, prefix.length + length - out.length)) {
			out += BASE62[byte % 62];
		}
	}
	return out;
}

/** The ID of a user label: from its name, as the reference Gym derives it. */
export const labelId = (name: string) => deriveToken('Label_', [name, 'label'], 8);
