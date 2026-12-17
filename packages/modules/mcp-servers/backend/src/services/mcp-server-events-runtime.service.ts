import type { McpServerEventDefinition } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { z } from 'zod/v3';

import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';

export const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events';

const NEXT_POLL_MS = 30_000;
// Bound both the scan for a sparse filter and the size of a response with 64 KiB payloads.
const PAGE_SIZE = 32;
const pollParams = z.object({
	name: z.string().min(1).max(64),
	arguments: z.record(z.string()).nullish(),
	cursor: z.string().max(64).nullish(),
	maxEvents: z.number().int().positive().nullish(),
	maxAgeMs: z.number().int().positive().nullish(),
});

type Sdk = typeof import('@modelcontextprotocol/server');
// Only the low-level server accepts extension methods.
// oxlint-disable-next-line typescript/no-deprecated
type SdkServer = InstanceType<Sdk['Server']>;

@Service()
export class McpServerEventsRuntime {
	constructor(private readonly log: McpServerEventRepository) {}

	register(sdk: Sdk, mcp: SdkServer, serverId: string, definitions: McpServerEventDefinition[]) {
		mcp.setRequestHandler('events/list', { params: z.object({}).optional() }, async () => ({
			events: definitions.map(({ name, description, filters }) => ({
				name,
				description,
				delivery: ['poll'],
				inputSchema: {
					type: 'object',
					properties: Object.fromEntries(filters.map((key) => [key, { type: 'string' }])),
					additionalProperties: false,
				},
				payloadSchema: { type: 'object' },
			})),
		}));

		mcp.setRequestHandler('events/poll', { params: pollParams }, async (params) => {
			const definition = definitions.find(({ name }) => name === params.name);
			if (!definition) {
				throw new sdk.ProtocolError(-32023, 'Unknown event.', { kind: 'event' });
			}
			const filters = Object.entries(params.arguments ?? {});
			if (filters.some(([key]) => !definition.filters.includes(key))) {
				throw new sdk.ProtocolError(sdk.ProtocolErrorCode.InvalidParams, 'Unknown event filter.');
			}
			const { id, name } = definition;
			// A new subscription starts at the current position, even if the log is empty.
			if (params.cursor === undefined || params.cursor === null) {
				const head = await this.log.latest(serverId, id);
				return {
					events: [],
					cursor: `${id}:${head}`,
					hasMore: false,
					truncated: false,
					nextPollMs: NEXT_POLL_MS,
				};
			}
			// A new definition with the same name must not inherit the old subscription.
			const [typeId, offset] = params.cursor.split(':');
			if (typeId !== id || !/^\d{1,15}$/.test(offset) || params.cursor !== `${id}:${offset}`) {
				throw new sdk.ProtocolError(sdk.ProtocolErrorCode.InvalidParams, 'Invalid event cursor.');
			}
			let position = Number(offset);
			const rows = await this.log.readAfter(serverId, id, position, PAGE_SIZE + 1);
			let truncated = !(await this.log.hasCursor(serverId, id, position));
			const oldest = params.maxAgeMs ? Date.now() - params.maxAgeMs : 0;
			const events = [];
			let scanned = 0;
			for (const row of rows) {
				if (scanned === PAGE_SIZE || events.length === params.maxEvents) break;
				// Advance past non-matching rows too. Otherwise a quiet subscription can get stuck.
				position = row.id;
				scanned++;
				if (
					!filters.every(([key, value]) => Object.hasOwn(row.data, key) && row.data[key] === value)
				)
					continue;
				if (row.createdAt.getTime() < oldest) {
					truncated = true;
					continue;
				}
				events.push({
					eventId: String(row.id),
					name,
					timestamp: row.createdAt.toISOString(),
					data: row.data,
				});
			}
			return {
				events,
				cursor: `${id}:${position}`,
				hasMore: scanned < rows.length,
				truncated,
				nextPollMs: NEXT_POLL_MS,
			};
		});
	}
}
