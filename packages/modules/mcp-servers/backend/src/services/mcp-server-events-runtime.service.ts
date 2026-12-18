import { normalizeMcpServerEventFilter, type McpServerEventDefinition } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { z } from 'zod/v3';

import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';

export const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events';

const NEXT_POLL_MS = 30_000;
// Bound both the scan for a sparse filter and the size of a response with 64 KiB payloads.
const PAGE_SIZE = 32;
const MAX_FILTER_VALUES = 20;
const FILTER_HELP =
	'Each field takes one value, a list of values (any of them matches), or { "not": value or list } to leave those values out. All fields must match.';
const scalar = z.union([z.string(), z.number().finite(), z.boolean()]);
const values = z.union([scalar, z.array(scalar).min(1).max(MAX_FILTER_VALUES)]);
const pollParams = z.object({
	name: z.string().min(1).max(64),
	arguments: z.record(z.union([values, z.object({ not: values }).strict()])).nullish(),
	cursor: z.string().max(64).nullish(),
	maxEvents: z.number().int().positive().nullish(),
	maxAgeMs: z.number().int().positive().nullish(),
});

function filterProperties(filters: McpServerEventDefinition['filters']) {
	return Object.fromEntries(
		filters.map((filter) => {
			const { name, type, allowedValues } = normalizeMcpServerEventFilter(filter);
			const item = { type, ...(allowedValues && { enum: allowedValues }) };
			const list = { type: 'array', items: item, minItems: 1, maxItems: MAX_FILTER_VALUES };
			const exclude = {
				type: 'object',
				properties: { not: { anyOf: [item, list] } },
				required: ['not'],
				additionalProperties: false,
			};
			return [name, { anyOf: [item, list, exclude] }];
		}),
	);
}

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
					description: FILTER_HELP,
					properties: filterProperties(filters),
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
			const fields = definition.filters.map(normalizeMcpServerEventFilter);
			const filters = Object.entries(params.arguments ?? {}).map(([key, input]) => {
				const field = fields.find(({ name }) => name === key);
				if (!field) {
					throw new sdk.ProtocolError(sdk.ProtocolErrorCode.InvalidParams, 'Unknown event filter.');
				}
				const exclude = typeof input === 'object' && !Array.isArray(input);
				const given = exclude ? input.not : input;
				const values = Array.isArray(given) ? given : [given];
				const allowed = field.allowedValues && new Set<unknown>(field.allowedValues);
				if (
					values.some((value) => typeof value !== field.type || (allowed && !allowed.has(value)))
				) {
					throw new sdk.ProtocolError(
						sdk.ProtocolErrorCode.InvalidParams,
						`Invalid value for filter ${key}.`,
					);
				}
				return { key, exclude, values: new Set<unknown>(values) };
			});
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
					!filters.every(
						({ key, exclude, values }) =>
							(Object.hasOwn(row.data, key) && values.has(row.data[key])) !== exclude,
					)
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
