import {
	MCP_SERVER_BUILTIN_EVENTS,
	MCP_SERVER_EVENTS_MAX_COUNT,
	mcpServerSchema,
	type CreateMcpServerEventDto,
	type ListMcpServerEventOccurrencesDto,
	type McpServerEventOccurrenceResponse,
	type McpServerEventOccurrencesResponse,
	type McpServerEventSubscriptionResponse,
	type McpServerEventTestResponse,
	type McpServerEventTypeResponse,
	type McpServerPerson,
	type SendTestMcpServerEventDto,
	type UpdateMcpServerEventDto,
} from '@n8n/api-types';
import { isPerson, UserRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';

import type { McpServerEventType } from '../database/entities/mcp-server-event-type.entity';
import type { McpServerEvent } from '../database/entities/mcp-server-event.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServerEventTypeRepository } from '../database/repositories/mcp-server-event-type.repository';
import {
	McpServerEventRepository,
	type McpServerEventStats,
} from '../database/repositories/mcp-server-event.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerEventNotFoundError } from '../errors/mcp-server-event-not-found.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { EventTriggerPort, type EventTriggerState } from '../ports/event-trigger.port';
import { McpServerEventSender } from './mcp-server-event-sender.service';
import { McpServerEventSubscriptions } from './mcp-server-event-subscriptions.service';

// An id that is not a UUID cannot exist, and Postgres refuses it in a uuid column.
const isUuid = (id: string) => mcpServerSchema.shape.id.safeParse(id).success;

/** How long a test waits, so that the answer has the deliveries to the open streams. */
const TEST_DELIVERY_WAIT_MS = 400;

function unknownPerson(userId: string): McpServerPerson {
	return { userId, firstName: null, lastName: null, email: null };
}

/** The event types of a custom MCP server, its event log, and its live subscriptions. */
@Service()
export class McpServerEventsService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly eventTypes: McpServerEventTypeRepository,
		private readonly events: McpServerEventRepository,
		private readonly sender: McpServerEventSender,
		private readonly subscriptions: McpServerEventSubscriptions,
		private readonly triggers: EventTriggerPort,
		private readonly users: UserRepository,
	) {}

	async list(projectId: string, serverId: string): Promise<McpServerEventTypeResponse[]> {
		const server = await this.serverOf(projectId, serverId);
		return await this.toResponses(server, await this.eventTypes.listByServer(server.id));
	}

	/** The names and descriptions of the event types, for the share page. */
	async listForShare(server: McpServer): Promise<Array<{ name: string; description: string }>> {
		const types = await this.eventTypes.listByServer(server.id);
		return types.map(({ name, description }) => ({ name, description }));
	}

	async create(
		projectId: string,
		serverId: string,
		dto: CreateMcpServerEventDto,
		user: User,
	): Promise<McpServerEventTypeResponse> {
		const server = await this.serverOf(projectId, serverId);
		if ((await this.eventTypes.countByServer(server.id)) >= MCP_SERVER_EVENTS_MAX_COUNT) {
			throw new BadRequestError(
				`A server can have at most ${MCP_SERVER_EVENTS_MAX_COUNT} events. Remove one to add another.`,
			);
		}
		const created = await this.createRow(server, dto, user);
		const [response] = await this.toResponses(server, [created]);
		return response;
	}

	private async createRow(
		server: McpServer,
		dto: CreateMcpServerEventDto,
		user: User,
	): Promise<McpServerEventType> {
		if (dto.source === 'builtin') {
			if (!dto.builtinKind) throw new BadRequestError('Choose a built-in event.');
			const builtin = MCP_SERVER_BUILTIN_EVENTS[dto.builtinKind];
			return await this.eventTypes.create({
				serverId: server.id,
				name: builtin.name,
				description: builtin.description,
				source: 'builtin',
				builtinKind: dto.builtinKind,
				filters: builtin.filters,
				payloadExample: builtin.payloadExample,
				workflowId: null,
				triggerNodeType: null,
				triggerNodeName: null,
			});
		}

		if (!dto.name) throw new BadRequestError('Give the event a name.');
		if (await this.eventTypes.findByName(server.id, dto.name)) {
			throw new BadRequestError(`This server already has an event with the name "${dto.name}".`);
		}
		const row = {
			serverId: server.id,
			name: dto.name,
			description: dto.description ?? '',
			filters: dto.filters ?? [],
			payloadExample: dto.payloadExample ?? null,
			builtinKind: null,
		};

		if (dto.source === 'workflow') {
			return await this.eventTypes.create({
				...row,
				source: 'workflow',
				workflowId: null,
				triggerNodeType: null,
				triggerNodeName: null,
			});
		}

		if (!dto.node) throw new BadRequestError('Choose the trigger of the event.');
		const { workflowId } = await this.triggers.create(user, server.projectId, {
			workflowName: `MCP event: ${dto.name} (${server.name})`,
			node: dto.node,
			serverId: server.id,
			serverName: server.name,
			eventName: dto.name,
		});
		try {
			return await this.eventTypes.create({
				...row,
				source: 'trigger',
				workflowId,
				triggerNodeType: dto.node.nodeType,
				triggerNodeName: dto.node.name,
			});
		} catch (error) {
			// Without the event type, the workflow has nothing to send to.
			await this.triggers.remove(user, server.projectId, workflowId).catch(() => {});
			throw error;
		}
	}

	async update(
		projectId: string,
		serverId: string,
		eventTypeId: string,
		dto: UpdateMcpServerEventDto,
	): Promise<McpServerEventTypeResponse> {
		const server = await this.serverOf(projectId, serverId);
		const eventType = await this.eventTypeOf(server, eventTypeId);
		if (eventType.source === 'builtin') {
			throw new BadRequestError('n8n sets the text of a built-in event.');
		}
		const updated = await this.eventTypes.update(server.id, eventType.id, {
			...(dto.description !== undefined && { description: dto.description }),
			...(dto.filters !== undefined && { filters: dto.filters }),
			...(dto.payloadExample !== undefined && { payloadExample: dto.payloadExample }),
		});
		if (!updated) throw new McpServerEventNotFoundError();
		const [response] = await this.toResponses(server, [updated]);
		return response;
	}

	async remove(projectId: string, serverId: string, eventTypeId: string, user: User) {
		const server = await this.serverOf(projectId, serverId);
		const eventType = await this.eventTypeOf(server, eventTypeId);
		await this.eventTypes.delete(server.id, eventType.id);
		if (eventType.source === 'trigger' && eventType.workflowId) {
			await this.triggers.remove(user, server.projectId, eventType.workflowId);
		}
	}

	async sendTest(
		projectId: string,
		serverId: string,
		eventTypeId: string,
		dto: SendTestMcpServerEventDto,
	): Promise<McpServerEventTestResponse> {
		const server = await this.serverOf(projectId, serverId);
		const eventType = await this.eventTypeOf(server, eventTypeId);
		const sent = await this.sender.send(eventType, {
			data: dto.data ?? eventType.payloadExample ?? {},
			source: 'test',
		});
		await new Promise((resolve) => setTimeout(resolve, TEST_DELIVERY_WAIT_MS));
		const row = (await this.events.findById(sent.id)) ?? sent;
		const [occurrence] = await this.toOccurrences([row]);
		return { occurrence };
	}

	async listOccurrences(
		projectId: string,
		serverId: string,
		query: ListMcpServerEventOccurrencesDto,
	): Promise<McpServerEventOccurrencesResponse> {
		const server = await this.serverOf(projectId, serverId);
		const { items, total } = await this.events.listByServer(server.id, {
			name: query.name,
			limit: query.limit,
			offset: query.offset,
		});
		return { items: await this.toOccurrences(items), total };
	}

	async listSubscriptions(
		projectId: string,
		serverId: string,
	): Promise<McpServerEventSubscriptionResponse[]> {
		const server = await this.serverOf(projectId, serverId);
		const live = this.subscriptions.list(server.id);
		const people = await this.people(live.map((subscription) => subscription.userId));
		return live.map((subscription) => ({
			id: subscription.id,
			eventName: subscription.eventName,
			arguments: Object.fromEntries(
				Object.entries(subscription.arguments).filter(
					([, value]) => value !== null && value !== undefined && !isRecord(value),
				),
			) as McpServerEventSubscriptionResponse['arguments'],
			mode: subscription.mode,
			person: people.get(subscription.userId) ?? unknownPerson(subscription.userId),
			clientName: subscription.clientName,
			since: subscription.since.toISOString(),
			lastActivityAt: subscription.lastActivityAt.toISOString(),
			deliveredCount: subscription.deliveredCount,
		}));
	}

	private async serverOf(projectId: string, serverId: string): Promise<McpServer> {
		const server = isUuid(serverId) ? await this.servers.findInProject(projectId, serverId) : null;
		if (!server) throw new McpServerNotFoundError();
		return server;
	}

	private async eventTypeOf(server: McpServer, eventTypeId: string): Promise<McpServerEventType> {
		const eventType = isUuid(eventTypeId)
			? await this.eventTypes.findById(server.id, eventTypeId)
			: null;
		if (!eventType) throw new McpServerEventNotFoundError();
		return eventType;
	}

	private async toResponses(
		server: McpServer,
		types: McpServerEventType[],
	): Promise<McpServerEventTypeResponse[]> {
		const workflowIds = types.flatMap((type) => (type.workflowId ? [type.workflowId] : []));
		const [stats, triggerStates] = await Promise.all([
			this.events.statsByServer(server.id),
			workflowIds.length > 0
				? this.triggers.describe(server.projectId, workflowIds)
				: new Map<string, EventTriggerState>(),
		]);
		return types.map((type) => this.toResponse(type, stats.get(type.id), triggerStates));
	}

	private toResponse(
		type: McpServerEventType,
		stats: McpServerEventStats | undefined,
		triggerStates: Map<string, EventTriggerState>,
	): McpServerEventTypeResponse {
		const trigger = type.workflowId ? triggerStates.get(type.workflowId) : undefined;
		return {
			id: type.id,
			serverId: type.serverId,
			name: type.name,
			description: type.description,
			source: type.source,
			builtinKind: type.builtinKind,
			filters: type.filters ?? [],
			payloadExample: type.payloadExample,
			workflowId: type.workflowId,
			triggerNodeType: type.triggerNodeType,
			triggerNodeName: type.triggerNodeName,
			triggerUrl: trigger?.triggerUrl ?? null,
			active: type.source === 'trigger' ? (trigger?.active ?? false) : true,
			occurrenceCount: stats?.count ?? 0,
			lastOccurredAt: stats?.lastOccurredAt?.toISOString() ?? null,
			createdAt: type.createdAt.toISOString(),
			updatedAt: type.updatedAt.toISOString(),
		};
	}

	private async toOccurrences(rows: McpServerEvent[]): Promise<McpServerEventOccurrenceResponse[]> {
		const workflowIds = [
			...new Set(rows.flatMap((row) => (row.workflowId ? [row.workflowId] : []))),
		];
		const [people, workflowNames] = await Promise.all([
			this.people(rows.flatMap((row) => row.recipientUserIds ?? [])),
			workflowIds.length > 0 ? this.triggers.workflowNames(workflowIds) : new Map<string, string>(),
		]);
		return rows.map((row) => ({
			id: row.id,
			eventTypeId: row.eventTypeId,
			name: row.name,
			eventId: row.eventId,
			data: row.data,
			recipients:
				row.recipientUserIds?.map((userId) => people.get(userId) ?? unknownPerson(userId)) ?? null,
			source: row.source,
			workflowId: row.workflowId,
			workflowName: row.workflowId ? (workflowNames.get(row.workflowId) ?? null) : null,
			executionId: row.executionId,
			deliveryCount: row.deliveryCount,
			createdAt: row.createdAt.toISOString(),
		}));
	}

	private async people(userIds: string[]): Promise<Map<string, McpServerPerson>> {
		const ids = [...new Set(userIds)].filter(isUuid);
		if (ids.length === 0) return new Map();
		const users = (await this.users.findManyByIds(ids)).filter(isPerson);
		return new Map(
			users.map((user) => [
				user.id,
				{ userId: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email },
			]),
		);
	}
}
