import {
	CreateAgentSkillDto,
	UpdateAttachedAgentSkillDto,
	type AgentSkillWorkflowAccessResponse,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Param,
	Patch,
	Post,
	ProjectScope,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { AgentSkillWorkflowAccessService } from './agent-skill-workflow-access.service';
import { AgentSkillsService } from './agent-skills.service';
import { AgentWriteLockService } from './agent-write-lock.service';

@RestController('/projects/:projectId/agents/v2')
export class AgentsSkillsController {
	constructor(
		private readonly agentSkillsService: AgentSkillsService,
		private readonly agentWriteLockService: AgentWriteLockService,
		private readonly skillWorkflowAccessService: AgentSkillWorkflowAccessService,
	) {}

	@Get('/:agentId/skills')
	@ProjectScope('agent:read')
	async listSkills(req: AuthenticatedRequest<{ projectId: string; agentId: string }>) {
		const { projectId, agentId } = req.params;
		return await this.agentSkillsService.listSkills(agentId, projectId);
	}

	@Get('/:agentId/skills/:skillId')
	@ProjectScope('agent:read')
	async getSkill(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; skillId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('skillId') skillId: string,
	) {
		const { projectId } = req.params;
		return await this.agentSkillsService.getSkill(agentId, projectId, skillId);
	}

	@Get('/:agentId/skill-workflow-access/:skillId')
	@ProjectScope('agent:read')
	async getSkillWorkflowAccess(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; skillId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('skillId') skillId: string,
	): Promise<AgentSkillWorkflowAccessResponse> {
		const { projectId } = req.params;
		return {
			outsideProjectWorkflowIds:
				await this.skillWorkflowAccessService.findOutsideProjectWorkflowIds(
					req.user,
					projectId,
					agentId,
					skillId,
				),
		};
	}

	@Post('/:agentId/skills')
	@ProjectScope('agent:update')
	async createSkill(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Body payload: CreateAgentSkillDto,
	) {
		const { projectId } = req.params;
		const clientId = req.headers?.['push-ref'];
		await this.agentWriteLockService.validateAgentWriteLock(
			req.user.id,
			clientId,
			projectId,
			agentId,
			'create skill for',
		);
		const { availableTo, method, telemetry, ...skill } = payload;
		return await this.agentSkillsService.createAndAttachSkill(
			agentId,
			projectId,
			skill,
			{
				user: req.user,
				modifiedBy: 'user',
				pushRef: req.headers?.['push-ref'],
			},
			availableTo,
			method,
			telemetry,
		);
	}

	@Patch('/:agentId/skills/:skillId')
	@ProjectScope('agent:update')
	async updateSkill(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; skillId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('skillId') skillId: string,
		@Body payload: UpdateAttachedAgentSkillDto,
	) {
		const { projectId } = req.params;
		const { baseSkillHash, availableTo, ...updates } = payload;
		const clientId = req.headers?.['push-ref'];
		await this.agentWriteLockService.validateAgentWriteLock(
			req.user.id,
			clientId,
			projectId,
			agentId,
			'update skill for',
		);
		return await this.agentSkillsService.updateSkill(
			agentId,
			projectId,
			skillId,
			updates,
			{
				user: req.user,
				modifiedBy: 'user',
				pushRef: req.headers?.['push-ref'],
			},
			baseSkillHash,
			undefined,
			availableTo,
		);
	}

	@Delete('/:agentId/skills/:skillId')
	@ProjectScope('agent:update')
	async deleteSkill(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; skillId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('skillId') skillId: string,
	) {
		const { projectId } = req.params;
		const clientId = req.headers?.['push-ref'];
		await this.agentWriteLockService.validateAgentWriteLock(
			req.user.id,
			clientId,
			projectId,
			agentId,
			'delete skill for',
		);
		await this.agentSkillsService.deleteSkill(agentId, projectId, skillId, {
			user: req.user,
			modifiedBy: 'user',
			pushRef: req.headers?.['push-ref'],
		});
		return { ok: true };
	}
}
