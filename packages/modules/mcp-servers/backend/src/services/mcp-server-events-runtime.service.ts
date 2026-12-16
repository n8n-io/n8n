import { MCP_EVENTS_EXTENSION_ID, type McpServerEventPayload } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v3';

import type { McpServerEventType } from '../database/entities/mcp-server-event-type.entity';
import type { McpServerEvent } from '../database/entities/mcp-server-event.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServerEventTypeRepository } from '../database/repositories/mcp-server-event-type.repository';
import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';
import { McpServersConfig } from '../mcp-servers.config';
import {
	inputSchemaOf,
	matchesArguments,
	payloadSchemaOf,
	unknownArguments,
} from '../utils/mcp-server-event-schema';
import { McpServerEventHub } from './mcp-server-event-hub.service';
import { McpServerEventSubscriptions } from './mcp-server-event-subscriptions.service';

type Sdk = typeof import('@modelcontextprotocol/server');
// Only the low-level `Server` takes the custom methods of an extension.
// oxlint-disable-next-line typescript/no-deprecated
type SdkServer = InstanceType<Sdk['Server']>;

/** The error codes of the events extension. `InvalidParams` is the JSON-RPC code. */
const EVENT_ERROR = {
	invalidParams: -32602,
	notFound: -32023,
	forbidden: -32024,
	resourceExhausted: -32025,
} as const;

/** The key that ties each notification of a stream to its `events/stream` request. */
const SUBSCRIPTION_ID_META_KEY = 'io.modelcontextprotocol/subscriptionId';

/** The delivery modes of every event type. A webhook needs outbound calls, which the POC leaves out. */
const DELIVERY_MODES = ['push', 'poll'] as const;

const DEFAULT_HEARTBEAT_MS = 30_000;
const MIN_HEARTBEAT_MS = 5_000;
const MAX_HEARTBEAT_MS = 60_000;
/** How often a client without a stream asks for new events. */
const NEXT_POLL_MS = 5_000;
/** The most rows that one read of the log takes. */
const READ_BATCH_SIZE = 100;
/**
 * How often an open stream reads the log when nothing woke it. An occurrence that another
 * process wrote (a worker, another main) arrives after this time at the latest.
 */
const LOG_READ_INTERVAL_MS = 2_000;
/** How often an open stream checks that the person can still use the server. */
const ACCESS_CHECK_INTERVAL_MS = 60_000;

const subscriptionParams = z
	.object({
		name: z.string().min(1),
		arguments: z.record(z.unknown()).nullish(),
		cursor: z.string().nullish(),
		maxAgeMs: z.number().int().positive().nullish(),
	})
	.passthrough();
const pollParams = subscriptionParams.extend({
	maxEvents: z.number().int().positive().nullish(),
});
const streamParams = subscriptionParams.extend({
	heartbeatMs: z.number().int().positive().nullish(),
});
const listParams = z.object({ cursor: z.string().optional() }).passthrough().optional();

type SubscriptionParams = z.infer<typeof subscriptionParams>;

/** What a stream learns when it checks the access of its person again. */
export type EventAccess = 'ok' | 'expired' | 'revoked';

export interface EventRuntimeCaller {
	userId: string;
	/** The name of the client, for the list of live subscriptions. */
	clientName: () => Promise<string>;
	/** Checks the token and the access of the person again, for a stream that stays open. */
	recheckAccess?: () => Promise<EventAccess>;
}

interface Occurrence {
	eventId: string;
	name: string;
	timestamp: string;
	data: McpServerEventPayload;
}

interface ReadResult {
	rows: McpServerEvent[];
	position: number;
	hasMore: boolean;
	/** `true` when the age limit of the client left out at least one matching occurrence. */
	skippedByAge: boolean;
}

function toOccurrence(row: McpServerEvent): Occurrence {
	return {
		eventId: row.eventId,
		name: row.name,
		timestamp: row.createdAt.toISOString(),
		data: row.data,
	};
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/** Whether the client of this request says that it supports the events extension. */
export function declaresEventsExtension(envelope: unknown): boolean {
	if (!isRecord(envelope)) return false;
	const capabilities = envelope['io.modelcontextprotocol/clientCapabilities'];
	if (!isRecord(capabilities) || !isRecord(capabilities.extensions)) return false;
	return MCP_EVENTS_EXTENSION_ID in capabilities.extensions;
}

/**
 * The MCP events extension of a server: `events/list`, `events/poll`, and `events/stream`.
 * The event log is the source for both delivery modes, so a client resumes from a cursor after
 * a disconnect, and any main instance can serve it.
 */
@Service()
export class McpServerEventsRuntime {
	/** The open streams of each server, for the limit of `McpServersConfig.maxEventStreams`. */
	private readonly openStreams = new Map<string, number>();

	constructor(
		private readonly eventTypes: McpServerEventTypeRepository,
		private readonly events: McpServerEventRepository,
		private readonly hub: McpServerEventHub,
		private readonly subscriptions: McpServerEventSubscriptions,
		private readonly config: McpServersConfig,
		private readonly logger: Logger,
	) {}

	async listTypes(server: McpServer): Promise<McpServerEventType[]> {
		return await this.eventTypes.listByServer(server.id);
	}

	async hasBuiltin(
		server: McpServer,
		kind: NonNullable<McpServerEventType['builtinKind']>,
	): Promise<boolean> {
		return (await this.eventTypes.listBuiltinByServers([server.id], kind)).length > 0;
	}

	register(sdk: Sdk, mcp: SdkServer, server: McpServer, caller: EventRuntimeCaller) {
		const { ProtocolError } = sdk;

		const resolve = async (params: SubscriptionParams) => {
			const eventType = await this.eventTypes.findByName(server.id, params.name);
			if (!eventType) {
				throw new ProtocolError(EVENT_ERROR.notFound, `Unknown event: ${params.name}`, {
					kind: 'event',
				});
			}
			const args = params.arguments ?? {};
			const unknown = unknownArguments(eventType.filters, args);
			if (unknown.length > 0) {
				throw new ProtocolError(
					EVENT_ERROR.invalidParams,
					`The event ${eventType.name} has no filter ${unknown.map((name) => `"${name}"`).join(', ')}.`,
				);
			}
			if (params.cursor && !/^\d{1,15}$/.test(params.cursor)) {
				throw new ProtocolError(EVENT_ERROR.invalidParams, 'The cursor is not valid.');
			}
			return { eventType, args };
		};

		mcp.setRequestHandler('events/list', { params: listParams }, async () => ({
			events: await this.describeTypes(server),
		}));

		mcp.setRequestHandler('events/poll', { params: pollParams }, async (params) => {
			const { eventType, args } = await resolve(params);
			const head = await this.events.head(server.id);
			const subscription = {
				serverId: server.id,
				eventName: eventType.name,
				arguments: args,
				userId: caller.userId,
				clientName: await caller.clientName(),
			};
			if (!params.cursor) {
				this.subscriptions.polled(subscription, 0);
				return {
					events: [],
					cursor: String(head),
					truncated: false,
					hasMore: false,
					nextPollMs: NEXT_POLL_MS,
				};
			}
			// A cursor past the end of the log comes from another log. The client starts from now.
			const requested = Number(params.cursor);
			const start = Math.min(requested, head);
			const read = await this.read(server, eventType, args, caller.userId, start, {
				limit: Math.min(params.maxEvents ?? READ_BATCH_SIZE, READ_BATCH_SIZE),
				maxAgeMs: params.maxAgeMs ?? undefined,
			});
			await this.countDeliveries(read.rows);
			this.subscriptions.polled(subscription, read.rows.length);
			return {
				events: read.rows.map(toOccurrence),
				cursor: String(read.hasMore ? read.position : Math.max(read.position, head)),
				truncated: requested > head || read.skippedByAge,
				hasMore: read.hasMore,
				nextPollMs: NEXT_POLL_MS,
			};
		});

		mcp.setRequestHandler('events/stream', { params: streamParams }, async (params, ctx) => {
			const { eventType, args } = await resolve(params);
			const release = this.acquireStream(server.id);
			if (!release) {
				throw new ProtocolError(
					EVENT_ERROR.resourceExhausted,
					'This server has too many open event streams. Try again later.',
					{ limit: 'subscriptions', max: this.config.maxEventStreams },
				);
			}
			const meta = { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id };
			const { signal } = ctx.mcpReq;
			let lastSentAt = 0;
			/** `false` when the client is gone, so the stream stops. */
			const send = async (method: string, payload: Record<string, unknown>) => {
				if (signal.aborted) return false;
				try {
					await ctx.mcpReq.notify({ method, params: { ...payload, _meta: meta } });
					lastSentAt = Date.now();
					return true;
				} catch (error) {
					this.logger.debug('An event stream of a custom MCP server stopped', {
						error: ensureError(error).message,
					});
					return false;
				}
			};

			const handle = this.subscriptions.open({
				serverId: server.id,
				eventName: eventType.name,
				arguments: args,
				userId: caller.userId,
				clientName: await caller.clientName(),
			});
			try {
				const head = await this.events.head(server.id);
				const requested = params.cursor ? Number(params.cursor) : head;
				let position = Math.min(requested, head);
				let maxAgeMs = params.cursor ? (params.maxAgeMs ?? undefined) : undefined;
				const heartbeatMs = clamp(
					params.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
					MIN_HEARTBEAT_MS,
					MAX_HEARTBEAT_MS,
				);
				const startedAt = Date.now();
				let lastAccessCheckAt = startedAt;
				let truncated = requested > head;

				let open = await send('notifications/events/active', {
					cursor: String(position),
					truncated,
					heartbeatMs,
				});
				while (open && !signal.aborted) {
					let hasMore = true;
					while (open && hasMore) {
						const read = await this.read(server, eventType, args, caller.userId, position, {
							limit: READ_BATCH_SIZE,
							maxAgeMs,
						});
						// The age limit of the client counts for the backlog only.
						maxAgeMs = undefined;
						if (read.skippedByAge && !truncated) {
							truncated = true;
							open = await send('notifications/events/active', {
								cursor: String(read.position),
								truncated,
								heartbeatMs,
							});
						}
						for (const row of read.rows) {
							open =
								open &&
								(await send('notifications/events/event', {
									...toOccurrence(row),
									cursor: String(row.id),
								}));
							if (!open) break;
							handle.delivered();
							await this.countDeliveries([row]);
						}
						position = read.position;
						hasMore = read.hasMore;
					}
					if (!open) break;

					if (Date.now() - lastAccessCheckAt >= ACCESS_CHECK_INTERVAL_MS) {
						lastAccessCheckAt = Date.now();
						const reason = await this.endReason(server, eventType, caller);
						if (reason === 'expired') break;
						if (reason) {
							await send('notifications/events/terminated', { error: reason });
							break;
						}
					}
					const maxMs = this.config.eventStreamMaxSeconds * 1000;
					// The client opens a new stream from its cursor, with a token that is still valid.
					if (maxMs > 0 && Date.now() - startedAt >= maxMs) break;

					await this.hub.waitForNext(server.id, signal, LOG_READ_INTERVAL_MS);
					if (Date.now() - lastSentAt >= heartbeatMs) {
						open = await send('notifications/events/heartbeat', { cursor: String(position) });
						handle.touch();
					}
				}
			} finally {
				handle.close();
				release();
			}
			return { _meta: meta };
		});
	}

	/** The event types as `events/list` gives them to a client. */
	private async describeTypes(server: McpServer) {
		const types = await this.eventTypes.listByServer(server.id);
		return await Promise.all(
			types.map(async (eventType) => ({
				name: eventType.name,
				...(eventType.description && { description: eventType.description }),
				delivery: [...DELIVERY_MODES],
				inputSchema: inputSchemaOf(eventType.filters),
				payloadSchema: payloadSchemaOf(await this.payloadExampleOf(eventType)),
			})),
		);
	}

	/** Without an example from the builder, the last occurrence is the example. */
	private async payloadExampleOf(eventType: McpServerEventType) {
		if (eventType.payloadExample) return eventType.payloadExample;
		return (await this.events.findLatestOfType(eventType.id))?.data ?? null;
	}

	/**
	 * Reads the occurrences after a position that this subscription gets: the filters match, and
	 * the person is a recipient.
	 */
	private async read(
		server: McpServer,
		eventType: McpServerEventType,
		args: Record<string, unknown>,
		userId: string,
		position: number,
		options: { limit: number; maxAgeMs?: number },
	): Promise<ReadResult> {
		const scanned = await this.events.listAfter(server.id, eventType.name, position, options.limit);
		const oldest = options.maxAgeMs ? Date.now() - options.maxAgeMs : undefined;
		let skippedByAge = false;
		const rows = scanned.filter((row) => {
			if (row.recipientUserIds && !row.recipientUserIds.includes(userId)) return false;
			if (!matchesArguments(row.data, args)) return false;
			if (oldest !== undefined && row.createdAt.getTime() < oldest) {
				skippedByAge = true;
				return false;
			}
			return true;
		});
		return {
			rows,
			position: scanned.at(-1)?.id ?? position,
			hasMore: scanned.length === options.limit,
			skippedByAge,
		};
	}

	/** Why an open stream must end, or `null` when it can go on. */
	private async endReason(
		server: McpServer,
		eventType: McpServerEventType,
		caller: EventRuntimeCaller,
	): Promise<'expired' | { code: number; message: string; data?: object } | null> {
		const current = await this.eventTypes.findById(server.id, eventType.id);
		if (!current) {
			return { code: EVENT_ERROR.notFound, message: 'NotFound', data: { kind: 'event' } };
		}
		const access = (await caller.recheckAccess?.()) ?? 'ok';
		if (access === 'expired') return 'expired';
		if (access === 'revoked') {
			return {
				code: EVENT_ERROR.forbidden,
				message: 'Forbidden',
				data: { reason: 'Access revoked' },
			};
		}
		return null;
	}

	/** The delivery count only informs builders. A failed write must not stop the delivery. */
	private async countDeliveries(rows: McpServerEvent[]) {
		try {
			await Promise.all(rows.map(async (row) => await this.events.addDelivery(row.id)));
		} catch (error) {
			this.logger.warn('Could not count the delivery of an MCP event', {
				error: ensureError(error).message,
			});
		}
	}

	private acquireStream(serverId: string): (() => void) | null {
		const open = this.openStreams.get(serverId) ?? 0;
		const max = this.config.maxEventStreams;
		if (max > 0 && open >= max) return null;
		this.openStreams.set(serverId, open + 1);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			const next = (this.openStreams.get(serverId) ?? 1) - 1;
			if (next <= 0) this.openStreams.delete(serverId);
			else this.openStreams.set(serverId, next);
		};
	}
}
