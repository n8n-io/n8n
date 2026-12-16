import {
	MCP_SERVER_EVENT_PAYLOAD_MAX_BYTES,
	type McpServerEventOccurrenceSource,
	type McpServerEventPayload,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { jsonSizeExceeds } from '@n8n/utils/json/json-size-exceeds';
import { randomUUID } from 'node:crypto';

import type { McpServerEventType } from '../database/entities/mcp-server-event-type.entity';
import type { McpServerEvent } from '../database/entities/mcp-server-event.entity';
import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';
import { McpServerEventHub } from './mcp-server-event-hub.service';

export interface McpServerEventInput {
	data: McpServerEventPayload;
	/** The ID of the event in its source system. n8n makes one when the sender gives none. */
	eventId?: string;
	/** The users who can receive the occurrence. Without it, every subscriber can. */
	recipientUserIds?: string[];
	source: McpServerEventOccurrenceSource;
	workflowId?: string;
	executionId?: string;
}

const EVENT_ID_MAX_LENGTH = 255;

/** Writes one occurrence to the event log of a server and wakes the open streams. */
@Service()
export class McpServerEventSender {
	constructor(
		private readonly events: McpServerEventRepository,
		private readonly hub: McpServerEventHub,
	) {}

	async send(eventType: McpServerEventType, input: McpServerEventInput): Promise<McpServerEvent> {
		if (jsonSizeExceeds(input.data, MCP_SERVER_EVENT_PAYLOAD_MAX_BYTES)) {
			throw new BadRequestError(
				`The payload of an event can be at most ${MCP_SERVER_EVENT_PAYLOAD_MAX_BYTES} bytes as JSON. Send the facts that identify the event, and let the client get the details with a tool.`,
			);
		}
		const eventId = input.eventId?.trim().slice(0, EVENT_ID_MAX_LENGTH) || `evt_${randomUUID()}`;
		const row = await this.events.insert({
			serverId: eventType.serverId,
			eventTypeId: eventType.id,
			name: eventType.name,
			eventId,
			data: input.data,
			recipientUserIds: input.recipientUserIds?.length ? input.recipientUserIds : null,
			source: input.source,
			workflowId: input.workflowId ?? null,
			executionId: input.executionId ?? null,
		});
		this.hub.notify(eventType.serverId);
		return row;
	}
}
