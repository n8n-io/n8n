import {
	type AgentCapabilitySummary,
	AgentJsonConfigSchema,
	CreateAgentDto,
	ListAgentsQueryDto,
	MoveAgentDto,
	SimulateUserGoalsResponse,
	SimulateUserTurnChunk,
	SimulateUserTurnDto,
	UpdateAgentDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Param,
	Post,
	Patch,
	Licensed,
	ProjectScope,
	Put,
	Query,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { NotFoundError } from '@n8n/errors';
import { AgentWriteLockService } from './agent-write-lock.service';

import { AgentConfigService } from './agent-config.service';
import { AgentDefaultModelResolverService } from './agent-default-model-resolver.service';
import { STREAM_SEPARATOR } from '@/constants';
import type { FlushableResponse } from './agent-sse-stream';
import { AgentResponseMapper } from './agent-response.mapper';
import { AgentUserSimulatorService } from './agent-user-simulator.service';
import { AgentsService } from './agents.service';

@RestController('/projects/:projectId/agents/v2')
export class AgentsController {
	constructor(
		private readonly agentsService: AgentsService,
		private readonly agentResponseMapper: AgentResponseMapper,
		private readonly agentDefaultModelResolverService: AgentDefaultModelResolverService,
		private readonly agentWriteLockService: AgentWriteLockService,
		private readonly agentConfigService: AgentConfigService,
		private readonly userSimulator: AgentUserSimulatorService,
	) {}

	@Post('/')
	@ProjectScope('agent:create')
	async create(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Body payload: CreateAgentDto,
	) {
		const { projectId } = req.params;
		const isDuplicate = Boolean(payload.schema);

		const defaultModel =
			isDuplicate || payload.config?.model !== undefined
				? undefined
				: await this.agentDefaultModelResolverService.resolve(req.user, projectId);

		const { agent, ...creationState } = await this.agentsService.createOrAdopt(
			projectId,
			payload.name,
			{
				actor: { kind: 'user', user: req.user },
				user: req.user,
				ctx: req.ctx,
				createdBy: 'user',
				pushRef: req.headers?.['push-ref'],
				id: payload.id,
				parentFolderId: payload.parentFolderId,
				config: payload.config,
				tagIds: payload.tags,
				...(defaultModel ? { defaultModel } : {}),
				// Keep the config name in sync with the entity name so the list and
				// builder never disagree on a directly-seeded create. Narrowing
				// payload.schema here keeps the spread over a defined config, so its
				// required fields (model, instructions) stay required for the service.
				...(isDuplicate && payload.schema
					? {
							schema: { ...AgentJsonConfigSchema.parse(payload.schema), name: payload.name },
							skills: payload.skills,
							tools: payload.tools,
						}
					: {}),
			},
		);

		return {
			...(await this.agentResponseMapper.toAgentDto(agent, projectId, req.user)),
			adopted: creationState.adopted,
		};
	}

	@Get('/')
	@ProjectScope('agent:list')
	async list(
		req: AuthenticatedRequest<
			{ projectId: string },
			unknown,
			unknown,
			{ filter?: string; offset?: string; limit?: string; sortBy?: string }
		>,
		res: Response,
		@Query query: ListAgentsQueryDto,
	) {
		const page = await this.agentsService.findByProjectIdPaginated(req.params.projectId, query);
		res.json({
			count: page.count,
			data: page.data.map((agent) => this.agentResponseMapper.toAgentListItem(agent)),
		});
	}

	@Put('/:agentId')
	@ProjectScope('agent:update')
	async update(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Body payload: UpdateAgentDto,
	) {
		const { projectId } = req.params;
		const clientId = req.headers?.['push-ref'];
		await this.agentWriteLockService.validateAgentWriteLock(
			req.user.id,
			clientId,
			projectId,
			agentId,
			'update',
		);
		await this.agentConfigService.updateConfig(agentId, projectId, payload.config, req.user, {
			baseConfigHash: payload.baseConfigHash,
			modifiedBy: 'user',
			pushRef: req.headers?.['push-ref'],
		});
		const agent = await this.agentsService.findById(agentId, projectId);
		if (!agent) {
			throw new NotFoundError(`Agent "${agentId}" not found`);
		}
		return await this.agentResponseMapper.toAgentDto(agent, projectId, req.user);
	}

	@Get('/:agentId')
	@ProjectScope('agent:read')
	async get(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
	) {
		const agent = await this.agentsService.findById(agentId, req.params.projectId);

		if (!agent) {
			throw new NotFoundError(`Agent "${agentId}" not found`);
		}

		return await this.agentResponseMapper.toAgentDto(agent, req.params.projectId, req.user);
	}

	/** Capability metadata for the canvas node card (model + chip labels). */
	@Get('/:agentId/summary')
	@ProjectScope('agent:read')
	async getSummary(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
	): Promise<AgentCapabilitySummary> {
		const { projectId, agentId } = req.params;
		return await this.agentsService.getCapabilitySummary(agentId, projectId);
	}

	/** Returns goals that the user can pick to simulate a conversation. */
	@Post('/:agentId/simulate-user/goals')
	@ProjectScope('agent:execute')
	async suggestSimulationGoals(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
	): Promise<SimulateUserGoalsResponse> {
		return await this.userSimulator.suggestGoals(req.user, req.params.projectId, agentId);
	}

	/** Returns the next message of a simulated user for the agent preview. */
	@Post('/:agentId/simulate-user')
	@ProjectScope('agent:execute')
	async simulateUser(
		req: AuthenticatedRequest<{ projectId: string }>,
		res: Response,
		@Param('agentId') agentId: string,
		@Body payload: SimulateUserTurnDto,
	) {
		// The tool calls of the simulated user stream live. The last line is the turn.
		res.header('Content-type', 'application/json-lines').flushHeaders();
		const write = (chunk: SimulateUserTurnChunk) => {
			res.write(JSON.stringify(chunk) + STREAM_SEPARATOR);
			(res as FlushableResponse).flush?.();
		};
		try {
			const turn = await this.userSimulator.nextTurn(
				req.user,
				req.params.projectId,
				agentId,
				payload,
				write,
			);
			write({ type: 'turn', turn });
		} catch (error) {
			write({ type: 'error', message: error instanceof Error ? error.message : String(error) });
		}
		res.end();
	}

	@Delete('/:agentId')
	@ProjectScope('agent:delete')
	async delete(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
	) {
		const deleted = await this.agentsService.delete(
			agentId,
			req.user,
			req.params.projectId,
			{ requireArchived: true },
			req.ctx,
		);

		if (!deleted) {
			throw new NotFoundError(`Agent "${agentId}" not found`);
		}

		return { success: true };
	}

	@Patch('/:agentId/move')
	@Licensed('feat:folders')
	@ProjectScope('agent:update')
	async move(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
		_res: Response,
		@Body payload: MoveAgentDto,
	) {
		const moved = await this.agentsService.move(
			req.params.agentId,
			req.params.projectId,
			payload.parentFolderId,
		);

		if (!moved) {
			throw new NotFoundError('Agent not found');
		}

		return { success: true };
	}

	@Get('/:agentId/collaboration/write-lock')
	@ProjectScope('agent:read')
	async getWriteLock(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
	) {
		return await this.agentWriteLockService.getAgentWriteLock(req.params.projectId, agentId);
	}
}
