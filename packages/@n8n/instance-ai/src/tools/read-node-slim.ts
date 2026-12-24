/**
 * Experiment cleanup (P-GROX-1816 automation mining).
 *
 * A Slack read returns Slack's raw message: about 3,000 characters, most of it `blocks`
 * (the same text again as a rich-text tree), file URLs and thumbnails, and bot profiles.
 * At the 50,000-character limit of `read_node` that is about 17 messages, so a week of
 * one channel never fits. Mining needs who wrote what, when, in which thread, and
 * whether a bot or a person wrote it. `slimSlackMessage` keeps that and drops the rest
 * before the limit applies.
 */

type Json = Record<string, unknown>;

/** The longest text kept per message: longer than every message in a month of growth-team Slack (longest 2,513), short of the 40,000 Slack allows, so one huge paste cannot fill a read. */
export const SLIM_TEXT_MAX_CHARS = 4_000;
/** The longest text kept per attachment: a bot such as Linear can carry its whole post here. */
const SLIM_ATTACHMENT_TEXT_MAX_CHARS = 2_000;

/** Slack operations whose items are messages. */
const SLACK_MESSAGE_READS = new Set(['channel:history', 'channel:replies', 'message:search']);

/** The Slack reads that can count without text: a channel's threads, or the user's own messages. */
const LIST_ONLY_READS = new Set(['channel:history', 'message:search']);
/** Google Calendar operations whose items are events. */
const CALENDAR_EVENT_READS = new Set(['event:getAll', 'event:get']);
/**
 * The Gmail list that can count without text. Only threads: a message list fetches
 * every message one by one before anything is dropped, which is slow.
 */
const GMAIL_LIST_ONLY_READS = new Set(['thread:getAll']);

const GMAIL = 'n8n-nodes-base.gmail';
const GOOGLE_CALENDAR = 'n8n-nodes-base.googleCalendar';

const isObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
	typeof value === 'string' && value.length > 0 ? value : undefined;

function cut(text: string, max: number): string {
	return text.length > max
		? `${text.slice(0, max)} [shortened: ${text.length} characters in all]`
		: text;
}

/** The plain text of Slack blocks, for a message whose `text` is empty (often a bot's). */
function textOfBlocks(blocks: unknown): string {
	const parts: string[] = [];
	const walk = (node: unknown) => {
		if (Array.isArray(node)) return node.forEach(walk);
		if (!isObject(node)) return;
		if (typeof node.text === 'string') parts.push(node.text);
		else walk(node.text);
		walk(node.elements);
		walk(node.fields);
	};
	walk(blocks);
	return parts.join('').trim();
}

/** Drops absent and empty values, so a slim item carries only what it has. */
function compact(item: Json): Json {
	return Object.fromEntries(
		Object.entries(item).filter(
			([, value]) =>
				value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0),
		),
	);
}

/**
 * The channel of a search result. Slack node 2.7 and later search with
 * `assistant.search.context`, whose results carry flat `channel_id` and `channel_name`
 * instead of a `channel` object.
 */
function searchChannel(message: Json): Json | undefined {
	if (isObject(message.channel)) return message.channel;
	if (message.channel_id === undefined) return undefined;
	return { id: message.channel_id, name: message.channel_name };
}

export function slimSlackMessage(message: Json): Json {
	const text = str(message.text) ?? str(message.content) ?? textOfBlocks(message.blocks);
	const botProfile = isObject(message.bot_profile) ? message.bot_profile : undefined;
	const edited = isObject(message.edited) ? message.edited : undefined;
	const channel = searchChannel(message);

	return compact({
		ts: message.ts ?? message.message_ts,
		thread_ts: message.thread_ts,
		user: message.user ?? message.author_user_id,
		username: message.username,
		bot_id: message.bot_id,
		bot_name: str(botProfile?.name),
		app_id: message.app_id,
		bot: message.is_author_bot === true ? true : undefined,
		subtype: message.subtype,
		text: text ? cut(text, SLIM_TEXT_MAX_CHARS) : undefined,
		reply_count: message.reply_count,
		reply_users_count: message.reply_users_count,
		latest_reply: message.latest_reply,
		edited_ts: edited?.ts,
		// Search results name the channel and link the message.
		channel: channel ? compact({ id: channel.id, name: channel.name }) : undefined,
		permalink: message.permalink,
		files: Array.isArray(message.files)
			? message.files
					.filter(isObject)
					.map((file) => compact({ name: file.name, title: file.title, filetype: file.filetype }))
			: undefined,
		attachments: Array.isArray(message.attachments)
			? message.attachments.filter(isObject).map((attachment) => {
					const attachmentText = str(attachment.text) ?? str(attachment.fallback);
					return compact({
						title: attachment.title,
						text: attachmentText ? cut(attachmentText, SLIM_ATTACHMENT_TEXT_MAX_CHARS) : undefined,
					});
				})
			: undefined,
		reactions: Array.isArray(message.reactions)
			? message.reactions
					.filter(isObject)
					.map((reaction) => compact({ name: reaction.name, count: reaction.count }))
			: undefined,
	});
}

/**
 * A Slack message without its text, for counting a channel before handing it to
 * helpers: which thread, how many replies, a person or a bot. About 80 characters.
 */
export function listSlackMessage(message: Json): Json {
	const channel = searchChannel(message);
	return compact({
		ts: message.ts ?? message.message_ts,
		thread_ts: message.thread_ts,
		reply_count: message.reply_count,
		user: message.user ?? message.author_user_id,
		bot_id: message.bot_id,
		bot: message.is_author_bot === true ? true : undefined,
		subtype: message.subtype,
		// Search results name the channel, so a search counts the user's messages per channel.
		channel: channel ? compact({ id: channel.id, name: channel.name }) : undefined,
		// Direct messages are never mined: mark them so the count can drop them.
		dm: channel && isDirectMessage(channel) ? true : undefined,
	});
}

/** A one-to-one or group direct message, from a search result's channel. */
function isDirectMessage(channel: Json): boolean {
	if (channel.is_im === true || channel.is_mpim === true) return true;
	const id = typeof channel.id === 'string' ? channel.id : '';
	const name = typeof channel.name === 'string' ? channel.name : '';
	return id.startsWith('D') || name.startsWith('mpdm-');
}

/** The longest description kept per calendar event: agendas and notes links, not whole docs. */
const SLIM_EVENT_DESCRIPTION_MAX_CHARS = 1_000;

const timeOf = (value: unknown) =>
	isObject(value) ? (str(value.dateTime) ?? str(value.date)) : undefined;

/**
 * A Google Calendar event, slim: what, when, part of which series, who organises it
 * (as "you" or a display name, never an email), how many attend, and the titles of
 * attached files such as meeting notes. Attendee lists, conference data and links go.
 */
export function slimCalendarEvent(event: Json): Json {
	const organizer = isObject(event.organizer) ? event.organizer : undefined;
	const attendees = Array.isArray(event.attendees) ? event.attendees.filter(isObject) : [];
	const self = attendees.find((attendee) => attendee.self === true);
	const description = str(event.description);

	return compact({
		id: event.id,
		summary: event.summary,
		start: timeOf(event.start),
		end: timeOf(event.end),
		recurringEventId: event.recurringEventId,
		recurrence: event.recurrence,
		eventType: event.eventType,
		status: event.status,
		organizer: organizer?.self === true ? 'you' : str(organizer?.displayName),
		attendees_count: attendees.length || undefined,
		your_response: self?.responseStatus,
		description: description ? cut(description, SLIM_EVENT_DESCRIPTION_MAX_CHARS) : undefined,
		attachments: Array.isArray(event.attachments)
			? event.attachments
					.filter(isObject)
					.map((file) => compact({ title: file.title, mimeType: file.mimeType }))
			: undefined,
	});
}

/**
 * A Google Calendar event without its text, for counting meetings before the read
 * screen: title, time and series. The description and attachments go.
 */
export function listCalendarEvent(event: Json): Json {
	return compact({
		id: event.id,
		summary: event.summary,
		start: timeOf(event.start),
		recurringEventId: event.recurringEventId,
		status: event.status,
	});
}

/**
 * A Gmail thread without its text, for counting the threads the user replied to before
 * the read screen. A thread list carries only an ID, a preview and a history ID; the
 * ID stays. The search query sets the window, so the count needs no time.
 */
export function listGmailItem(item: Json): Json {
	return compact({ id: item.id });
}

const isSlack = (nodeType: string) => nodeType === 'n8n-nodes-base.slack';
const readKey = (parameters: Record<string, unknown>) =>
	`${String(parameters.resource)}:${String(parameters.operation)}`;

/** Why `listOnly` cannot apply to this read, or `undefined` when it can. */
export function checkListOnly(
	nodeType: string,
	parameters: Record<string, unknown>,
): string | undefined {
	const key = readKey(parameters);
	if (isSlack(nodeType) && LIST_ONLY_READS.has(key)) return undefined;
	if (nodeType === GMAIL && GMAIL_LIST_ONLY_READS.has(key)) return undefined;
	if (nodeType === GOOGLE_CALENDAR && key === 'event:getAll') return undefined;
	return '`listOnly` works only for Slack channel history and message search, Gmail thread lists, and Google Calendar event lists. Leave it out for other reads.';
}

/**
 * The function that slims each item of this read, or `undefined` when the read keeps
 * its items whole. Slack message and Google Calendar event reads are slimmed; Gmail and
 * Notion have their own simplified output. `listOnly` drops the text of Slack messages,
 * Gmail threads and Calendar events, for counting.
 */
export function slimItemFor(
	nodeType: string,
	parameters: Record<string, unknown>,
	listOnly = false,
): ((json: Json) => Json) | undefined {
	if (nodeType === GOOGLE_CALENDAR) {
		if (!CALENDAR_EVENT_READS.has(readKey(parameters))) return undefined;
		return listOnly ? listCalendarEvent : slimCalendarEvent;
	}
	if (nodeType === GMAIL) {
		return listOnly && GMAIL_LIST_ONLY_READS.has(readKey(parameters)) ? listGmailItem : undefined;
	}
	if (!isSlack(nodeType) || !SLACK_MESSAGE_READS.has(readKey(parameters))) return undefined;
	return listOnly ? listSlackMessage : slimSlackMessage;
}
