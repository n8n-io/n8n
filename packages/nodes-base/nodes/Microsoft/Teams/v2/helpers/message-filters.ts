import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import type { FormatCallback } from 'html-to-text';
import type { IDataObject, IHookFunctions, IWebhookFunctions, RequestPath } from 'n8n-workflow';
import { NodeApiError, NodeOperationError, requestPath } from 'n8n-workflow';

import type { WebhookNotification } from './types';
import { logTrigger, parseResourceIds } from './utils-trigger';
import {
	AGENT_ID_AUTH,
	buildTeamsPath,
	getTeamsCredentialType,
	microsoftApiRequest,
	SERVICE_PRINCIPAL_AUTH,
} from '../transport';

export type MessageFilters = {
	mentionsMe: boolean;
	keyword: string;
	skipSystemMessages: boolean;
	skipBotMessages: boolean;
};

const isMessageEvent = (event: unknown) =>
	event === 'newChannelMessage' || event === 'newChatMessage';

const validId = (id: unknown): id is string => typeof id === 'string' && id.length > 0;

// Logged values come from the request, so they are capped.
const logId = (value: unknown) => (typeof value === 'string' ? value.slice(0, 64) : undefined);

const httpStatus = (error: unknown) =>
	error instanceof NodeApiError ? (error.httpCode ?? undefined) : undefined;

export const errorText = (error: unknown) => ensureError(error).message.slice(0, 200);

/**
 * Whether core marked the error as a revoked credential. It has no HTTP status. The mark is
 * read as plain data, also from the wrapped error, so it does not depend on `instanceof`.
 */
const isRevokedCredential = (error: NodeApiError) => {
	const inner: unknown = error.cause;
	const failure: unknown = error.failure ?? (isRecord(inner) ? inner.failure : undefined);
	return isRecord(failure) && failure.cause === 'credential-invalid';
};

/** The error that must fail the execution, or `undefined` when the read can be skipped. */
function deniedError(
	this: IWebhookFunctions,
	error: unknown,
	permission: string,
	what: string,
): NodeApiError | undefined {
	if (!(error instanceof NodeApiError)) return undefined;
	const status = httpStatus(error);
	// A 401 keeps its own text: under Service Principal it names the rejected client secret.
	if (isRevokedCredential(error) || status === '401') return error;
	if (status !== '403') return undefined;
	const message = `Microsoft Teams Trigger could not read ${what}`;
	const description = `Grant the ${permission} permission to the credential and try again.`;
	return new NodeApiError(
		this.getNode(),
		{ message, description },
		{ message, description, httpCode: '403' },
	);
}

// An expression counts as set: it is not evaluated before the event check.
const isSet = (value: unknown) =>
	value === true || (typeof value === 'string' && value.trim() !== '');

/**
 * Refuses an activation that asks for Mentions Me under Service Principal: there is no signed-in
 * user, so the filter could never pass. An unreadable option is left to the webhook.
 */
export function assertMentionsMeCredential(this: IHookFunctions): void {
	let wanted: boolean;
	try {
		wanted =
			isMessageEvent(this.getNodeParameter('event', '')) &&
			this.getNodeParameter('filters.mentionsMe', false) === true;
	} catch {
		return;
	}
	if (!wanted || getTeamsCredentialType.call(this) !== SERVICE_PRINCIPAL_AUTH) return;
	throw new NodeOperationError(this.getNode(), 'Mentions Me needs a delegated credential', {
		description:
			'A Service Principal credential has no signed-in user. Remove the Mentions Me filter or use an OAuth2 credential.',
		failure: { cause: 'configuration-invalid' },
	});
}

/** The enabled filters, or `undefined` when no filter is on. */
export function getMessageFilters(this: IWebhookFunctions): MessageFilters | undefined {
	// The raw read evaluates nothing, so it cannot throw. With no filter set, the node reads no
	// other parameter, and a filter expression is only evaluated for a message event.
	const stored: unknown = this.getNodeParameter('filters', {}, { rawExpressions: true });
	if (!isRecord(stored) || !Object.values(stored).some(isSet)) return undefined;
	if (!isMessageEvent(this.getNodeParameter('event', ''))) return undefined;
	const raw: unknown = this.getNodeParameter('filters', {});
	const options = isRecord(raw) ? raw : {};
	const { keyword: rawKeyword } = options;
	const keyword =
		typeof rawKeyword === 'string' || typeof rawKeyword === 'number'
			? String(rawKeyword).trim()
			: '';
	// A Keyword expression that resolves to nothing must not let every message through.
	if (isSet(stored.keyword) && keyword === '') {
		throw new NodeOperationError(this.getNode(), 'The Keyword filter did not resolve to text', {
			description: 'Set the Keyword filter to text that is not empty, or remove it.',
		});
	}
	const filters: MessageFilters = {
		// Kept under Service Principal too: `/me` then fails and the batch is skipped with a warning.
		// Publishing refuses that case, see `assertMentionsMeCredential`.
		mentionsMe: options.mentionsMe === true,
		keyword,
		skipSystemMessages: options.skipSystemMessages === true,
		skipBotMessages: options.skipBotMessages === true,
	};
	return filters.mentionsMe ||
		filters.keyword !== '' ||
		filters.skipSystemMessages ||
		filters.skipBotMessages
		? filters
		: undefined;
}

// Teams limits are per second, so a retry waits one second when Graph sends no `Retry-After`.
const DEFAULT_RETRY_MS = 1_000;
// ponytail: one wait budget for each request. Graph already has its 202, so a wait only holds this
// request open. The budget counts the waits, not the time of the reads. Raise it, or retry in the
// background, if throttled reads still get skipped.
const RETRY_BUDGET_MS = 10_000;

/**
 * The wait before a retry, or `undefined` when the error is not worth one. The transport marks a
 * 429, a 408, a 5xx and a network error on `failure`, with the `Retry-After` wait. `declared` is
 * true when Graph sent that wait.
 */
function retryHint(error: unknown): { waitMs: number; declared: boolean } | undefined {
	const failure = error instanceof NodeApiError ? error.failure : undefined;
	if (failure?.cause !== 'rate-limited' && failure?.cause !== 'temporarily-unavailable') {
		return undefined;
	}
	return failure.retryAfterMs === undefined
		? { waitMs: DEFAULT_RETRY_MS, declared: false }
		: { waitMs: failure.retryAfterMs, declared: true };
}

type GraphReader = {
	read: (path: RequestPath, qs?: IDataObject) => Promise<unknown>;
	/** Whether Graph asked for a wait that did not fit the budget and is still running. */
	paused: () => boolean;
};

/**
 * Graph GETs that wait and retry once after a 429, a 408, a 5xx or a network error. The waits of
 * one request share {@link RETRY_BUDGET_MS}. A declared wait that does not fit pauses the reads
 * for the rest of the request: more reads would only extend the throttle for the credential.
 * Under Service Principal and Agent ID (not on-behalf-of) the reader waits but does not read
 * again, because core already sent the request a second time with a fresh token after the error.
 */
function createGraphReader(this: IWebhookFunctions, retry: boolean): GraphReader {
	let budgetMs = RETRY_BUDGET_MS;
	let pausedUntil = 0;
	const get = async (path: RequestPath, qs: IDataObject) =>
		await microsoftApiRequest.call(this, 'GET', path, {}, qs);
	/** Waits as Graph asked when the wait fits the budget, else pauses. Whether it waited. */
	const waitAfter = async (error: unknown): Promise<boolean> => {
		const hint = retryHint(error);
		if (hint === undefined) return false;
		if (hint.waitMs > budgetMs) {
			if (hint.declared) pausedUntil = Date.now() + hint.waitMs;
			return false;
		}
		budgetMs -= hint.waitMs;
		logTrigger.call(this, 'debug', 'Graph read failed, waiting', {
			status: httpStatus(error),
			waitMs: hint.waitMs,
		});
		await sleep(hint.waitMs);
		return true;
	};
	return {
		paused: () => Date.now() < pausedUntil,
		read: async (path, qs = {}) => {
			try {
				return await get(path, qs);
			} catch (error) {
				if (!(await waitAfter(error)) || !retry) throw error;
				try {
					return await get(path, qs);
				} catch (retryError) {
					// The wait the retry got applies to the next reads of the request too.
					await waitAfter(retryError);
					throw retryError;
				}
			}
		},
	};
}

/** The signed-in user id, or `undefined` when the answer has none. */
async function readUserId(reader: GraphReader): Promise<string | undefined> {
	const answer = await reader.read(requestPath`/v1.0/me`, { $select: 'id' });
	return isRecord(answer) && validId(answer.id) ? answer.id : undefined;
}

/** The Graph path of the notified message, or `undefined` when the resource names no message. */
export function getMessagePath(
	this: IWebhookFunctions,
	resource: unknown,
): { path: RequestPath; permission: string } | undefined {
	const { teamId, channelId, parentMessageId, messageId, chatId } = parseResourceIds(resource);
	if (!validId(messageId)) return undefined;
	try {
		if (validId(teamId) && validId(channelId)) {
			const channelMessages = ['/v1.0/teams/', { id: teamId }, '/channels/', { id: channelId }];
			return {
				path: buildTeamsPath.call(
					this,
					validId(parentMessageId)
						? [
								...channelMessages,
								'/messages/',
								{ id: parentMessageId },
								'/replies/',
								{ id: messageId },
							]
						: [...channelMessages, '/messages/', { id: messageId }],
				),
				permission: 'ChannelMessage.Read.All',
			};
		}
		if (validId(chatId)) {
			return {
				path: buildTeamsPath.call(this, [
					'/v1.0/chats/',
					{ id: chatId },
					'/messages/',
					{ id: messageId },
				]),
				permission: 'Chat.Read',
			};
		}
	} catch {
		// `buildTeamsPath` rejects an unsafe id. The caller warns and drops the item.
	}
	return undefined;
}

// Teams sends an emoji as `<emoji alt="😀">` with no text inside, so the keyword matches the alt
// text. The parser puts the text after a self-closed `<emoji />` inside it, so walk the children too.
const emojiAlt: FormatCallback = (elem, walk, builder) => {
	const alt: unknown = elem.attribs?.alt;
	if (typeof alt === 'string') builder.addInline(alt);
	walk(elem.children, builder);
};

async function plainBody(body: unknown): Promise<string> {
	if (!isRecord(body) || typeof body.content !== 'string') return '';
	if (body.contentType !== 'html') return body.content;
	// Lazy: only the keyword filter on an HTML body needs it.
	const { convert } = await import('html-to-text');
	return convert(body.content, {
		wordwrap: false,
		formatters: { emojiAlt },
		selectors: [
			{ selector: 'a', options: { ignoreHref: true } },
			{ selector: 'img', format: 'skip' },
			// A reply with quote embeds the quoted message and its author: match only the new text.
			{ selector: 'blockquote[itemtype*="schema.skype.com/Reply"]', format: 'skip' },
			{ selector: 'emoji', format: 'emojiAlt' },
			{ selector: 'customemoji', format: 'emojiAlt' },
		],
	});
}

// Teams puts `&nbsp;` after a mention, so every run of whitespace counts as one space.
const normalize = (text: string) => text.replace(/\s+/g, ' ').toLowerCase();

/** Whether a Graph chatMessage passes every enabled filter. */
export async function messagePassesFilters(
	message: unknown,
	filters: MessageFilters,
	userId: string | undefined,
): Promise<boolean> {
	if (!isRecord(message)) return false;
	if (filters.skipSystemMessages && message.messageType !== 'message') return false;
	if (
		filters.skipBotMessages &&
		isRecord(message.from) &&
		message.from.application !== null &&
		message.from.application !== undefined
	) {
		return false;
	}
	if (filters.mentionsMe) {
		if (!validId(userId)) return false;
		const mentions = Array.isArray(message.mentions) ? message.mentions : [];
		const mentioned = mentions.some(
			(mention) =>
				isRecord(mention) &&
				isRecord(mention.mentioned) &&
				isRecord(mention.mentioned.user) &&
				mention.mentioned.user.id === userId,
		);
		if (!mentioned) return false;
	}
	if (filters.keyword !== '') {
		const keyword = normalize(filters.keyword);
		// Each text is checked alone, so a keyword never matches across subject and body.
		const texts = [
			await plainBody(message.body),
			typeof message.subject === 'string' ? message.subject : '',
		];
		if (!texts.some((text) => normalize(text).includes(keyword))) return false;
	}
	return true;
}

/**
 * Reads each notified message and keeps the notifications that pass the filters. A denied read
 * (401, 403 or a revoked credential) is returned as `denied` (the first one), so the caller
 * decides whether to throw.
 */
export async function filterChangeNotifications(
	this: IWebhookFunctions,
	notifications: WebhookNotification[],
	filters: MessageFilters,
): Promise<{ passed: WebhookNotification[]; denied?: NodeApiError; deniedCount: number }> {
	const type = getTeamsCredentialType.call(this);
	// Core does not send a failed request again for the on-behalf-of flow: it has no token to renew.
	const coreResends =
		type === SERVICE_PRINCIPAL_AUTH ||
		(type === AGENT_ID_AUTH && (await this.getCredentials(type)).flow !== 'onBehalfOf');
	const reader = createGraphReader.call(this, !coreResends);
	let userId: string | undefined;
	if (filters.mentionsMe) {
		// Read for each batch, not stored: a reconnected credential can belong to another user.
		let failure: Record<string, unknown> = {};
		try {
			userId = await readUserId(reader);
		} catch (error) {
			const denied = deniedError.call(this, error, 'User.Read', 'the signed-in user');
			if (denied) return { passed: [], denied, deniedCount: 1 };
			failure = { status: httpStatus(error), error: errorText(error) };
		}
		if (userId === undefined) {
			logTrigger.call(
				this,
				'warn',
				'could not read the signed-in user, Mentions Me notifications skipped',
				failure,
			);
			return { passed: [], deniedCount: 0 };
		}
	}

	const passed: WebhookNotification[] = [];
	let denied: NodeApiError | undefined;
	let deniedCount = 0;
	let pausedSkips = 0;
	// Graph already has its 202, so a skipped notification is final. A throttled read gets one retry.
	// ponytail: no batch cap. The reads run one at a time, so a large batch under throttling holds
	// this request open for its whole length. Add a cap or a queue for each channel if long webhook
	// requests show up.
	for (const [index, notification] of notifications.entries()) {
		const fields = {
			subscriptionId: logId(notification.subscriptionId),
			messageId: logId(notification.resourceData?.id),
		};
		const target = getMessagePath.call(this, notification.resource);
		if (!target) {
			const { resource } = notification;
			logTrigger.call(this, 'warn', 'notification without a message path skipped', {
				...fields,
				resource:
					typeof resource === 'string' ? JSON.stringify(resource.slice(0, 120)) : typeof resource,
			});
			continue;
		}
		if (reader.paused()) {
			pausedSkips++;
			continue;
		}
		try {
			const message = await reader.read(target.path);
			// Not a message, for example an HTML page from a proxy: not the same as filtered out.
			if (!isRecord(message)) {
				logTrigger.call(this, 'warn', 'unreadable message, notification skipped', fields);
				continue;
			}
			if (await messagePassesFilters(message, filters, userId)) passed.push(notification);
		} catch (error) {
			const status = httpStatus(error);
			const deniedRead = deniedError.call(this, error, target.permission, 'the message');
			if (deniedRead) {
				deniedCount++;
				// Every later read fails the same way and starts its own token refresh. The revoked
				// credential is the error to show, even after an earlier 403.
				if (isRevokedCredential(deniedRead)) {
					denied = deniedRead;
					const unread = notifications.length - index - 1;
					if (unread > 0) {
						logTrigger.call(
							this,
							'warn',
							'credential needs to be reconnected, notifications skipped',
							{
								count: unread,
							},
						);
					}
					break;
				}
				denied ??= deniedRead;
			} else if (status === '404') {
				logTrigger.call(this, 'debug', 'message gone, notification skipped', fields);
			} else {
				logTrigger.call(this, 'warn', 'failed to read message, notification skipped', {
					...fields,
					status,
					error: errorText(error),
				});
			}
		}
	}
	if (pausedSkips > 0) {
		logTrigger.call(this, 'warn', 'Graph asked to wait, notifications skipped without a read', {
			count: pausedSkips,
		});
	}
	return { passed, denied, deniedCount };
}
