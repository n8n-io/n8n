import {
	type ParsedRequest,
	boolParam,
	bearerToken,
	intParam,
	json,
	stringParam,
} from '../../core/http';
import {
	notImplemented,
	type ServiceContext,
	type ServiceDefinition,
	type ServiceReply,
} from '../../core/service';
import { SortedKeys, type StoredRecord } from '../../core/store';
import { CapacityExceededError } from '../../core/tenant';
import {
	APP_ID,
	BOT_USER_ID,
	channel,
	DOMAIN,
	GENERAL_CHANNEL_ID,
	KIND,
	slackSeedRecords,
	TEAM_ID,
	TEAM_NAME,
} from './world';

/** The Slack Web API and incoming webhooks. The default world is in `world.ts`. */
const BOT_ID = 'B01GYMBOT01';

const CONTENT_TYPE = 'application/json; charset=utf-8';
const PLAIN_CONTENT_TYPE = 'text/plain; charset=utf-8';

const MAX_BLOCKS = 50;

/**
 * The method families of the Slack Web API. A method of a known family that this Gym does not
 * implement gets a 501. Any other method gets `unknown_method`, as on Slack.
 */
const KNOWN_FAMILIES = new Set([
	...'admin api apps assistant auth bookmarks bots calls canvases chat conversations'.split(' '),
	...'dialog dnd emoji files functions migration oauth openid pins reactions'.split(' '),
	...'reminders rtm search stars team tooling usergroups users views workflows'.split(' '),
]);

interface Actor {
	id: string;
	isBot: boolean;
}

type ApiMethod = (
	context: ServiceContext,
	request: ParsedRequest,
	actor: Actor,
) => Record<string, unknown>;

const METHODS: Record<string, { handler: ApiMethod; event: string }> = {
	'auth.test': { handler: authTest, event: 'person.read' },
	'chat.postMessage': { handler: chatPostMessage, event: 'chat_message.sent' },
	'chat.update': { handler: chatUpdate, event: 'chat_message.updated' },
	'chat.delete': { handler: chatDelete, event: 'chat_message.deleted' },
	'conversations.history': { handler: conversationsHistory, event: 'chat_message.listed' },
	'conversations.list': { handler: conversationsList, event: 'channel.listed' },
	'conversations.create': { handler: conversationsCreate, event: 'channel.created' },
	'users.info': { handler: usersInfo, event: 'person.read' },
};

const HOOK_ID = 'B01HOOK0001';
const MAX_CHANNEL_NAME = 80;
const MAX_LIST_LIMIT = 1000;

export const slack: ServiceDefinition = {
	slug: 'slack',
	hosts: ['slack.com', 'hooks.slack.com', 'files.slack.com'],
	tokenPrefix: 'xoxb-',

	seedRecords: slackSeedRecords,

	mintCredential(_context, token, secret) {
		return {
			service: 'slack',
			token,
			header: 'Authorization',
			prefix: 'Bearer ',
			signing_secret: secret,
		};
	},

	handle(context, request) {
		seededAt(context);
		if (request.host === 'hooks.slack.com') {
			const hook = /^\/services\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(request.path);
			if (!hook) return notImplemented('Slack', 'does not serve this path');
			return incomingWebhook(context, request, hook[1], hook[2], hook[3]);
		}
		const match = /^\/api\/([^/]+)$/.exec(request.path);
		if (!match) return notImplemented('Slack', 'does not serve this path');
		return handleApi(context, request, match[1]);
	},

	replyWithoutTenant(request) {
		const token = bearerToken(request) || request.query.get('token');
		return json(200, apiError(token ? 'invalid_auth' : 'not_authed'), CONTENT_TYPE);
	},

	stateView(context) {
		return {
			team: { id: TEAM_ID, name: TEAM_NAME, domain: DOMAIN },
			incoming_webhooks: [
				{
					url: `https://hooks.slack.com/services/${TEAM_ID}/${HOOK_ID}/${hookSecret(context)}`,
					channel: 'general',
				},
			],
			users: context.store.list(KIND.user),
			channels: context.store.list(KIND.channel),
			messages: context.store.list(KIND.message),
		};
	},
};

function handleApi(context: ServiceContext, request: ParsedRequest, method: string): ServiceReply {
	const event = METHODS[method]?.event ?? '';
	const reply = (body: Record<string, unknown>, status = 200): ServiceReply => ({
		response: json(status, body, CONTENT_TYPE),
		eventType: event,
		ok: body.ok === true,
	});

	const token = bearerToken(request) || stringParam(request, 'token') || '';
	if (!token) return reply(apiError('not_authed'));
	if (!context.ownsToken('slack', token)) return reply(apiError('invalid_auth'));
	if (request.invalidJson) return reply(apiError('invalid_json'));
	const actor: Actor = { id: BOT_USER_ID, isBot: true };

	const known = METHODS[method];
	if (known) return reply(known.handler(context, request, actor));
	const family = method.includes('.') ? method.slice(0, method.indexOf('.')) : '';
	if (KNOWN_FAMILIES.has(family)) {
		return notImplemented(
			'Slack',
			`does not support ${method} yet. It supports ${Object.keys(METHODS).join(', ')} and incoming webhooks`,
		);
	}
	return reply(apiError('unknown_method'), 404);
}

function authTest(context: ServiceContext, _request: ParsedRequest, actor: Actor) {
	const record = context.store.get(KIND.user, actor.id);
	return {
		ok: true,
		url: `https://${DOMAIN}.slack.com/`,
		team: TEAM_NAME,
		user: typeof record?.name === 'string' ? record.name : 'gymbot',
		team_id: TEAM_ID,
		user_id: actor.id,
		...(actor.isBot ? { bot_id: BOT_ID } : {}),
		is_enterprise_install: false,
	};
}

function chatPostMessage(context: ServiceContext, request: ParsedRequest, actor: Actor) {
	const channelRecord = resolveChannel(context, stringParam(request, 'channel'));
	if (!channelRecord) return apiError('channel_not_found');
	if (channelRecord.is_archived === true) return apiError('is_archived');
	const text = stringParam(request, 'text') ?? '';
	if (isTooLong(context, text)) return apiError('msg_too_long');
	const blocks = jsonArrayParam(request, 'blocks');
	const attachments = jsonArrayParam(request, 'attachments');
	if (blocks === 'invalid') return apiError('invalid_blocks_format');
	if (attachments === 'invalid') return apiError('invalid_attachments');
	if (blocks && blocks.length > MAX_BLOCKS) return apiError('msg_blocks_too_long');
	if (!text && !blocks && !attachments) return apiError('no_text');
	const threadTs = stringParam(request, 'thread_ts') ?? '';
	const channelId = String(channelRecord.id);
	const ts = nextTs(context);
	const record: StoredRecord = {
		ts,
		channel: channelId,
		user: actor.id,
		text,
		...(actor.isBot ? { bot_id: BOT_ID } : {}),
		...(threadTs ? { thread_ts: threadTs } : {}),
		...(blocks ? { blocks } : {}),
		...(attachments ? { attachments } : {}),
	};
	const key = messageKey(channelId, ts);
	put(context, KIND.message, key, record);
	// Replies in a thread show only in `conversations.replies`, so the timeline skips them.
	if (!threadTs) timeline(context, channelId).add(key, tsMicros(ts) ?? 0);
	context.recordChange('chat_message.sent', { type: 'chat_message', id: `${channelId}/${ts}` });
	return { ok: true, channel: channelId, ts, message: renderMessage(record, false) };
}

function chatUpdate(context: ServiceContext, request: ParsedRequest, actor: Actor) {
	const found = findMessage(context, request, 'ts');
	if ('error' in found) return found;
	const text = stringParam(request, 'text') ?? '';
	if (isTooLong(context, text)) return apiError('msg_too_long');
	if (!text) return apiError('no_text');
	if (!canEdit(found.record, actor)) return apiError('cant_update_message');
	const record: StoredRecord = { ...found.record, text, edited_ts: nextTs(context) };
	delete record.blocks;
	put(context, KIND.message, found.key, record);
	context.recordChange('chat_message.updated', { type: 'chat_message', id: found.key });
	return {
		ok: true,
		channel: found.channelId,
		ts: record.ts,
		text,
		message: renderMessage(record, true),
	};
}

function chatDelete(context: ServiceContext, request: ParsedRequest, actor: Actor) {
	const found = findMessage(context, request, 'ts');
	if ('error' in found) return found;
	if (!canEdit(found.record, actor)) return apiError('cant_delete_message');
	context.store.delete(KIND.message, found.key);
	timeline(context, found.channelId).remove(found.key, tsMicros(String(found.record.ts)) ?? 0);
	context.recordChange('chat_message.deleted', { type: 'chat_message', id: found.key });
	return { ok: true, channel: found.channelId, ts: found.record.ts };
}

function conversationsHistory(context: ServiceContext, request: ParsedRequest) {
	const channelRecord = resolveChannel(context, stringParam(request, 'channel'));
	if (!channelRecord) return apiError('channel_not_found');
	const channelId = String(channelRecord.id);
	const oldest = tsMicros(stringParam(request, 'oldest'));
	const latest = tsMicros(stringParam(request, 'latest'));
	if (oldest === undefined) return apiError('invalid_ts_oldest');
	if (latest === undefined) return apiError('invalid_ts_latest');
	const skip = decodeCursor(stringParam(request, 'cursor'));
	if (skip === undefined) return apiError('invalid_cursor');
	const rawLimit = intParam(request, 'limit', 100);
	const limit = rawLimit <= 0 ? 100 : Math.min(rawLimit, 999);
	const inclusive = boolParam(request, 'inclusive');

	// The window is [first, end) in the timeline, which is in ascending time order.
	const keys = timeline(context, channelId);
	let first = 0;
	let end = keys.length;
	if (oldest > 0) first = inclusive ? keys.lowerBound(oldest) : keys.upperBound(oldest);
	if (latest > 0) end = inclusive ? keys.upperBound(latest) : keys.lowerBound(latest);
	const total = Math.max(0, end - first);
	// Newest first, as on Slack.
	const page: StoredRecord[] = [];
	for (let at = end - 1 - skip; at >= first && page.length < limit; at--) {
		const message = context.store.get(KIND.message, keys.keyAt(at));
		if (message) page.push(message);
	}
	const hasMore = skip + page.length < total;
	return {
		ok: true,
		messages: page.map((message) => renderMessage(message, true)),
		has_more: hasMore,
		pin_count: 0,
		channel_actions_ts: null,
		channel_actions_count: 0,
		response_metadata: { next_cursor: hasMore ? encodeCursor(skip + page.length) : '' },
	};
}

function conversationsList(context: ServiceContext, request: ParsedRequest, actor: Actor) {
	const skip = decodeListCursor(stringParam(request, 'cursor'));
	if (skip === undefined) return apiError('invalid_cursor');
	const types = (stringParam(request, 'types') || 'public_channel').split(',');
	const excludeArchived = boolParam(request, 'exclude_archived');
	const rawLimit = intParam(request, 'limit', 100);
	const limit = rawLimit <= 0 ? 100 : Math.min(rawLimit, MAX_LIST_LIMIT);
	const channels: Array<Record<string, unknown>> = [];
	let seen = 0;
	let hasMore = false;
	// Newest channel first, as the reference Gym lists the records of a kind.
	const records = context.store.list(KIND.channel);
	for (let at = records.length - 1; at >= 0; at--) {
		const record = records[at];
		if (excludeArchived && record.is_archived === true) continue;
		if (!types.includes(record.is_private === true ? 'private_channel' : 'public_channel')) {
			continue;
		}
		if (!canSee(record, actor)) continue;
		if (seen < skip) {
			seen++;
			continue;
		}
		if (channels.length >= limit) {
			hasMore = true;
			break;
		}
		channels.push(renderChannel(context, record, actor, true));
		seen++;
	}
	return {
		ok: true,
		channels,
		response_metadata: {
			next_cursor: hasMore
				? Buffer.from(`channel:${skip + channels.length}`).toString('base64')
				: '',
		},
	};
}

function conversationsCreate(context: ServiceContext, request: ParsedRequest, actor: Actor) {
	const name = (stringParam(request, 'name') ?? '').replace(/^[ \t]+|[ \t]+$/g, '');
	if (!name) return apiError('invalid_name_required');
	if (name.length > MAX_CHANNEL_NAME || !/^[a-z0-9_-]+$/.test(name)) {
		return apiError('invalid_name_specials');
	}
	if (resolveChannel(context, name)) return apiError('name_taken');
	const isPrivate = boolParam(request, 'is_private');
	const id = uniqueId(context, isPrivate ? 'G0' : 'C0');
	const record = {
		...channel(id, name, false, ''),
		created: Math.floor(context.now() / 1000),
		is_private: isPrivate,
		creator: actor.id,
		members: [actor.id],
	};
	put(context, KIND.channel, id, record);
	context.recordChange('channel.created', { type: 'channel', id });
	return { ok: true, channel: renderChannel(context, record, actor, false) };
}

function usersInfo(context: ServiceContext, request: ParsedRequest) {
	const id = stringParam(request, 'user') ?? '';
	const record = id ? context.store.get(KIND.user, id) : undefined;
	if (!record) return apiError('user_not_found');
	return { ok: true, user: renderUser(context, record) };
}

/** The time of the first Slack call of the tenant, in seconds: the time of its seed records. */
function seededAt(context: ServiceContext): number {
	return context.store.index('slack.seeded', () => ({ at: Math.floor(context.now() / 1000) })).at;
}

/**
 * An incoming webhook posts as the app to `#general`. Its reply is plain text, and a URL that is
 * not the webhook of this tenant gets 404 `no_service`, as from the reference Gym.
 */
function incomingWebhook(
	context: ServiceContext,
	request: ParsedRequest,
	team: string,
	hook: string,
	secret: string,
): ServiceReply {
	const plain = (status: number, body: string): ServiceReply => ({
		response: json(status, body, PLAIN_CONTENT_TYPE),
		eventType: 'chat_message.sent',
		ok: status === 200,
	});
	if (team !== TEAM_ID || hook !== HOOK_ID || secret !== hookSecret(context)) {
		return plain(404, 'no_service');
	}
	const payload = hookPayload(request);
	if (!payload) return plain(400, 'invalid_payload');
	const text = typeof payload.text === 'string' ? payload.text : '';
	const blocks = payload.blocks ?? undefined;
	if (!text && blocks === undefined) return plain(400, 'no_text');
	if (isTooLong(context, text)) return plain(400, 'msg_too_long');
	if (blocks !== undefined && (!Array.isArray(blocks) || blocks.length > MAX_BLOCKS)) {
		return plain(400, 'invalid_blocks');
	}
	const channelRecord = context.store.get(KIND.channel, GENERAL_CHANNEL_ID);
	if (!channelRecord) return plain(404, 'channel_not_found');
	if (channelRecord.is_archived === true) return plain(410, 'channel_is_archived');
	const ts = nextTs(context);
	const record: StoredRecord = {
		ts,
		channel: GENERAL_CHANNEL_ID,
		user: BOT_USER_ID,
		text,
		bot_id: BOT_ID,
		subtype: 'bot_message',
		...(blocks !== undefined ? { blocks } : {}),
	};
	const key = messageKey(GENERAL_CHANNEL_ID, ts);
	put(context, KIND.message, key, record);
	timeline(context, GENERAL_CHANNEL_ID).add(key, tsMicros(ts) ?? 0);
	context.recordChange('chat_message.sent', { type: 'chat_message', id: key });
	return plain(200, 'ok');
}

/** A JSON body, or a form with the JSON in `payload`. */
function hookPayload(request: ParsedRequest): Record<string, unknown> | undefined {
	const raw = request.rawBody.trim();
	if (!raw) return undefined;
	if (raw.startsWith('{')) return request.invalidJson ? undefined : (request.fields ?? {});
	const payload = request.fields?.payload;
	if (typeof payload !== 'string') return undefined;
	try {
		const parsed: unknown = JSON.parse(payload);
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return undefined;
	}
}

/** The secret of the incoming webhook of the tenant. A reset of the tenant gives a new one. */
function hookSecret(context: ServiceContext): string {
	return context.store.index('slack.hook', () => ({ secret: context.mintUrlToken('hook_') }))
		.secret;
}

function canSee(record: StoredRecord, actor: Actor): boolean {
	return record.is_private !== true || memberIds(record).includes(actor.id);
}

function memberIds(record: StoredRecord): string[] {
	return Array.isArray(record.members) ? record.members.map(String) : [];
}

function renderChannel(
	context: ServiceContext,
	record: StoredRecord,
	actor: Actor,
	withCount: boolean,
) {
	const isPrivate = record.is_private === true;
	const created = typeof record.created === 'number' ? record.created : seededAt(context);
	const creator =
		typeof record.creator === 'string' && record.creator ? record.creator : BOT_USER_ID;
	const topic = typeof record.topic === 'string' ? record.topic : '';
	const purpose = typeof record.purpose === 'string' ? record.purpose : '';
	const members = memberIds(record);
	return {
		id: record.id,
		name: record.name,
		is_channel: !isPrivate,
		is_group: isPrivate,
		is_im: false,
		is_mpim: false,
		is_private: isPrivate,
		created,
		is_archived: record.is_archived === true,
		is_general: record.is_general === true,
		name_normalized: record.name,
		is_shared: false,
		is_org_shared: false,
		is_ext_shared: false,
		is_pending_ext_shared: false,
		context_team_id: TEAM_ID,
		updated: created * 1000,
		unlinked: 0,
		parent_conversation: null,
		shared_team_ids: [TEAM_ID],
		pending_shared: [],
		pending_connected_team_ids: [],
		creator,
		is_member: members.includes(actor.id),
		...(withCount ? { num_members: members.length } : {}),
		topic: { value: topic, creator, last_set: topic ? created : 0 },
		purpose: { value: purpose, creator, last_set: purpose ? created : 0 },
		previous_names: [],
	};
}

const AVATAR = 'https://secure.gravatar.com/avatar/00000000000000000000000000000000.jpg?s=';

function renderUser(context: ServiceContext, record: StoredRecord) {
	const name = String(record.name);
	const realName = String(record.real_name);
	return {
		id: record.id,
		team_id: TEAM_ID,
		name,
		deleted: record.deleted === true,
		color: '9f69e7',
		real_name: realName,
		tz: 'America/Los_Angeles',
		tz_label: 'Pacific Standard Time',
		tz_offset: 0,
		is_admin: record.is_admin === true,
		is_owner: record.is_owner === true,
		is_primary_owner: false,
		is_restricted: false,
		is_ultra_restricted: false,
		is_bot: record.is_bot === true,
		is_app_user: false,
		updated: typeof record.updated === 'number' ? record.updated : seededAt(context),
		is_email_confirmed: false,
		who_can_share_contact_card: 'EVERYONE',
		profile: {
			title: '',
			phone: '',
			skype: '',
			real_name: realName,
			real_name_normalized: realName,
			display_name: name,
			display_name_normalized: name,
			first_name: '',
			last_name: '',
			status_text: '',
			status_emoji: '',
			status_emoji_display_info: [],
			status_expiration: 0,
			avatar_hash: 'g00000000000',
			...Object.fromEntries(
				[24, 32, 48, 72, 192, 512].map((size) => [`image_${size}`, `${AVATAR}${size}`]),
			),
			fields: {},
			team: TEAM_ID,
		},
	};
}

/** `0` without a cursor, `undefined` for a cursor that this Gym did not give. */
function decodeListCursor(cursor: string | undefined): number | undefined {
	if (!cursor) return 0;
	const match = /^channel:(\d+)$/.exec(Buffer.from(cursor, 'base64').toString('utf8'));
	return match ? Number(match[1]) : undefined;
}

const ID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** A new channel ID in the form of the reference Gym: the prefix and 9 characters from the sequence. */
function uniqueId(context: ServiceContext, prefix: string): string {
	const seq = BigInt(context.nextSeq());
	for (let salt = 0n; salt < 128n; salt++) {
		let value = ((seq + salt) * 2654435761n + 1013904223n) & 0xffffffffffffffffn;
		let suffix = '';
		for (let at = 0; at < 9; at++) {
			suffix = ID_ALPHABET[Number(value % 36n)] + suffix;
			value /= 36n;
		}
		const id = `${prefix}${suffix}`;
		if (!context.store.get(KIND.channel, id) && !context.store.get(KIND.user, id)) return id;
	}
	throw new CapacityExceededError();
}

function renderMessage(record: StoredRecord, stored: boolean): Record<string, unknown> {
	const text = typeof record.text === 'string' ? record.text : '';
	const botId = typeof record.bot_id === 'string' ? record.bot_id : '';
	const out: Record<string, unknown> = { type: 'message', ts: record.ts, text };
	if (record.user) out.user = record.user;
	if (stored && record.subtype) out.subtype = record.subtype;
	if (botId) {
		out.bot_id = botId;
		out.app_id = APP_ID;
		out.bot_profile = botProfile(botId);
	}
	out.team = TEAM_ID;
	if (record.thread_ts) out.thread_ts = record.thread_ts;
	if (Array.isArray(record.blocks)) out.blocks = record.blocks;
	else if (text) out.blocks = defaultBlocks(text);
	if (Array.isArray(record.attachments)) out.attachments = record.attachments;
	if (stored && record.edited_ts) out.edited = { user: record.user, ts: record.edited_ts };
	return out;
}

function botProfile(botId: string) {
	return {
		id: botId,
		deleted: false,
		name: 'Gym Bot',
		updated: 0,
		app_id: APP_ID,
		icons: {
			image_36: 'https://a.slack-edge.com/80588/img/plugins/app/bot_36.png',
			image_48: 'https://a.slack-edge.com/80588/img/plugins/app/bot_48.png',
			image_72: 'https://a.slack-edge.com/80588/img/plugins/app/service_72.png',
		},
		team_id: TEAM_ID,
	};
}

function defaultBlocks(text: string) {
	return [
		{
			type: 'rich_text',
			block_id: 'b0001',
			elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text }] }],
		},
	];
}

function findMessage(
	context: ServiceContext,
	request: ParsedRequest,
	tsParam: string,
): { record: StoredRecord; key: string; channelId: string } | { ok: false; error: string } {
	const channelRecord = resolveChannel(context, stringParam(request, 'channel'));
	if (!channelRecord) return apiError('channel_not_found');
	const ts = stringParam(request, tsParam);
	if (!ts) return apiError('message_not_found');
	const channelId = String(channelRecord.id);
	const key = messageKey(channelId, ts);
	const record = context.store.get(KIND.message, key);
	if (!record) return apiError('message_not_found');
	return { record, key, channelId };
}

/**
 * The limit counts UTF-8 bytes, as the reference Gym does. Slack itself counts 40,000 characters.
 * Each UTF-16 unit takes 1 to 3 UTF-8 bytes, so most texts need no byte count.
 */
function isTooLong(context: ServiceContext, text: string): boolean {
	const max = context.limits.maxSlackMessageBytes;
	if (text.length * 3 <= max) return false;
	return text.length > max || Buffer.byteLength(text, 'utf8') > max;
}

function canEdit(record: StoredRecord, actor: Actor): boolean {
	if (actor.isBot) return record.bot_id === BOT_ID;
	return !record.bot_id && record.user === actor.id;
}

/** A channel by ID, or by name with or without `#`. */
function resolveChannel(
	context: ServiceContext,
	ref: string | undefined,
): StoredRecord | undefined {
	if (!ref) return undefined;
	const byId = context.store.get(KIND.channel, ref);
	if (byId) return byId;
	const name = ref.replace(/^#/, '');
	return context.store.list(KIND.channel).find((record) => record.name === name);
}

function jsonArrayParam(request: ParsedRequest, name: string): unknown[] | 'invalid' | undefined {
	const value = request.query.get(name) ?? request.fields?.[name];
	if (value === undefined || value === null || value === '') return undefined;
	if (Array.isArray(value)) return value;
	if (typeof value !== 'string') return 'invalid';
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? parsed : 'invalid';
	} catch {
		return 'invalid';
	}
}

/**
 * The wall clock second and a fraction from the call sequence, as in the reference Gym. The fraction
 * wraps after 10,000 calls, so a timestamp that is not higher than the last one moves to just
 * after it. A timestamp is then unique in the tenant and the order of the timestamps is the
 * order of the writes.
 */
function nextTs(context: ServiceContext): string {
	const clock = context.store.index('slack.clock', () => ({ last: 0 }));
	let micros =
		Math.floor(context.now() / 1000) * 1_000_000 + ((context.nextSeq() * 100) % 1_000_000);
	if (micros <= clock.last) micros = clock.last + 100;
	clock.last = micros;
	const fraction = micros % 1_000_000;
	return `${(micros - fraction) / 1_000_000}.${String(fraction).padStart(6, '0')}`;
}

/** The top-level messages of one channel, oldest first. */
function timeline(context: ServiceContext, channelId: string): SortedKeys {
	const timelines = context.store.index('slack.timelines', () => new Map<string, SortedKeys>());
	let keys = timelines.get(channelId);
	if (!keys) {
		keys = new SortedKeys();
		timelines.set(channelId, keys);
	}
	return keys;
}

/** `0` when the value is missing, `undefined` when it is not a Slack timestamp. */
function tsMicros(value: string | undefined): number | undefined {
	if (value === undefined || value === '') return 0;
	if (!/^\d+(\.\d{1,6})?$/.test(value)) return undefined;
	const [seconds, fraction = ''] = value.split('.');
	return Number(seconds) * 1_000_000 + Number(fraction.padEnd(6, '0'));
}

function encodeCursor(offset: number): string {
	return Buffer.from(`next_ts:${offset}`).toString('base64');
}

/** `0` without a cursor, `undefined` for a cursor that this Gym did not give. */
function decodeCursor(cursor: string | undefined): number | undefined {
	if (!cursor) return 0;
	const decoded = Buffer.from(cursor, 'base64').toString('utf8');
	const match = /^next_ts:(\d+)$/.exec(decoded);
	return match ? Number(match[1]) : undefined;
}

function messageKey(channelId: string, ts: string): string {
	return `${channelId}/${ts}`;
}

function put(context: ServiceContext, kind: string, key: string, record: StoredRecord) {
	if (!context.store.put(kind, key, record)) throw new CapacityExceededError();
}

function apiError(error: string): { ok: false; error: string } {
	return { ok: false, error };
}
