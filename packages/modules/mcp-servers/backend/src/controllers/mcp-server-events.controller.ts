import {
	CreateMcpServerEventDto,
	ListMcpServerEventOccurrencesDto,
	MCP_SERVER_ACTION_SCOPES,
	SendTestMcpServerEventDto,
	UpdateMcpServerEventDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Patch,
	Post,
	ProjectScope,
	Query,
	RestController,
} from '@n8n/decorators';

import { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerEventsService } from '../services/mcp-server-events.service';

type ServerRequest = AuthenticatedRequest<{ projectId: string; serverId: string }>;
type EventRequest = AuthenticatedRequest<{ projectId: string; serverId: string; eventId: string }>;

/** The event types of a server, its event log, and the subscriptions that are live now. */
@RestController('/projects/:projectId/mcp-servers/:serverId')
export class McpServerEventsController {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly events: McpServerEventsService,
	) {}

	@Get('/events')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.listEvents)
	async list(req: ServerRequest) {
		await this.gate.assertEnabled();
		return await this.events.list(req.params.projectId, req.params.serverId);
	}

	@Post('/events')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.addEvent)
	async add(req: ServerRequest, _res: unknown, @Body dto: CreateMcpServerEventDto) {
		await this.gate.assertEnabled();
		return await this.events.create(req.params.projectId, req.params.serverId, dto, req.user);
	}

	@Patch('/events/:eventId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.updateEvent)
	async update(req: EventRequest, _res: unknown, @Body dto: UpdateMcpServerEventDto) {
		await this.gate.assertEnabled();
		return await this.events.update(
			req.params.projectId,
			req.params.serverId,
			req.params.eventId,
			dto,
		);
	}

	@Delete('/events/:eventId')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.removeEvent)
	async remove(req: EventRequest) {
		await this.gate.assertEnabled();
		await this.events.remove(
			req.params.projectId,
			req.params.serverId,
			req.params.eventId,
			req.user,
		);
	}

	@Post('/events/:eventId/test')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.sendTestEvent)
	async sendTest(req: EventRequest, _res: unknown, @Body dto: SendTestMcpServerEventDto) {
		await this.gate.assertEnabled();
		return await this.events.sendTest(
			req.params.projectId,
			req.params.serverId,
			req.params.eventId,
			dto,
		);
	}

	@Get('/event-occurrences')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.listEventOccurrences)
	async listOccurrences(
		req: ServerRequest,
		_res: unknown,
		@Query dto: ListMcpServerEventOccurrencesDto,
	) {
		await this.gate.assertEnabled();
		return await this.events.listOccurrences(req.params.projectId, req.params.serverId, dto);
	}

	@Get('/event-subscriptions')
	@ProjectScope(MCP_SERVER_ACTION_SCOPES.listEventSubscriptions)
	async listSubscriptions(req: ServerRequest) {
		await this.gate.assertEnabled();
		return await this.events.listSubscriptions(req.params.projectId, req.params.serverId);
	}
}
