import { isRecord } from '@n8n/utils/is-record';
import type { Message } from 'chat';

/** Longest a message is held while its sender keeps editing it. */
export const BOT_MESSAGE_MAX_HOLD_MS = 60_000;

/** Most messages held at once. Past it, new messages are answered at once. */
export const BOT_MESSAGE_MAX_HELD = 500;

interface HeldMessage {
	latest: Message;
	settled: Promise<Message | undefined>;
	resolve: (message: Message | undefined) => void;
	timer: NodeJS.Timeout;
	deadline: number;
}

/**
 * Holds a message from another bot until the bot stops editing it.
 *
 * Bots that stream by post-and-edit (n8n agents on Slack among them) post
 * their first chunk as a new message and send the rest as edits. Answering the
 * new message at once would answer only that first chunk, so the message is
 * held until no edit has arrived for `quietMs`, and the last version is used.
 *
 * State lives in this process only. The main that received the first post is
 * the only one holding it, so only that main answers it. An edit delivered to
 * another main is ignored there and does not reach the held message, which then
 * settles on the newest version seen here.
 */
export class BotMessageSettler {
	private readonly held = new Map<string, HeldMessage>();

	private disposed = false;

	constructor(
		private readonly quietMs: number,
		private readonly maxHoldMs = BOT_MESSAGE_MAX_HOLD_MS,
		private readonly maxHeld = BOT_MESSAGE_MAX_HELD,
	) {}

	/**
	 * Resolves with the newest version of the message once its edits stop, or
	 * with `undefined` when the settler is disposed before or while holding it.
	 */
	async settle(message: Message): Promise<Message | undefined> {
		if (this.disposed) return undefined;
		const key = heldKey(message);
		const existing = this.held.get(key);
		if (existing) return await existing.settled;
		if (this.held.size >= this.maxHeld) return message;

		let resolve!: (message: Message | undefined) => void;
		const settled = new Promise<Message | undefined>((r) => (resolve = r));
		this.held.set(key, {
			latest: message,
			settled,
			resolve,
			timer: this.startTimer(key, this.quietMs),
			deadline: Date.now() + this.maxHoldMs,
		});
		return await settled;
	}

	/** Records an edit. Edits to messages that are not held are ignored. */
	update(message: Message): void {
		const key = heldKey(message);
		const entry = this.held.get(key);
		if (!entry) return;
		entry.latest = message;
		clearTimeout(entry.timer);
		entry.timer = this.startTimer(key, Math.min(this.quietMs, entry.deadline - Date.now()));
	}

	/** Stops every timer and drops held and later messages unanswered. */
	dispose(): void {
		this.disposed = true;
		for (const entry of this.held.values()) {
			clearTimeout(entry.timer);
			entry.resolve(undefined);
		}
		this.held.clear();
	}

	private startTimer(key: string, delayMs: number): NodeJS.Timeout {
		const timer = setTimeout(() => this.release(key), Math.max(0, delayMs));
		timer.unref();
		return timer;
	}

	private release(key: string): void {
		const entry = this.held.get(key);
		if (!entry) return;
		this.held.delete(key);
		entry.resolve(entry.latest);
	}
}

/**
 * The first post with the content of its newest edit.
 *
 * An edit event carries less than the post it edits (on Slack it lacks the
 * workspace id the source adapter adds to the event, among others), so
 * everything but the content stays as the first post had it: author, ids,
 * origin fields, mention, attachments.
 */
export function withEditedContent(first: Message, edited: Message): Message {
	if (edited === first) return first;
	first.text = edited.text;
	first.formatted = edited.formatted;
	first.links = edited.links;
	if (isRecord(first.raw) && isRecord(edited.raw)) {
		const raw: Record<string, unknown> = { ...first.raw };
		for (const key of EDITED_RAW_CONTENT_KEYS) {
			if (key in edited.raw) raw[key] = edited.raw[key];
		}
		first.raw = raw;
	}
	return first;
}

/** Raw fields that hold a message's content, as opposed to where it came from. */
const EDITED_RAW_CONTENT_KEYS = ['text', 'blocks', 'edited'] as const;

function heldKey(message: Message): string {
	return `${message.threadId}\u0000${message.id}`;
}
