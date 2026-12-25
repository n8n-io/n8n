import {
	type AgentBudgetSpend,
	type AgentConfigValidationResponse,
	UpdateAgentConfigDto,
} from '@n8n/api-types';
import { budgetMonthKey } from '@n8n/agents';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Delete, Get, Param, ProjectScope, Put, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { AgentsCredentialProvider } from './adapters/agents-credential-provider';
import { AgentConfigService } from './agent-config.service';
import { AgentCustomToolsService } from './agent-custom-tools.service';
import { AgentValidationService } from './agent-validation.service';
import { AgentSpendLedger } from './budget-guardrail';
import { AgentRepository } from './repositories/agent.repository';
import { AgentsService } from './agents.service';
import { getAgentConfigHash } from './utils/agent-config-hash';
import { AgentWriteLockService } from './agent-write-lock.service';
import { CredentialsService } from '@/credentials/credentials.service';
import { NotFoundError } from '@n8n/errors';

@RestController('/projects/:projectId/agents/v2')
export class AgentsConfigController {
	constructor(
		private readonly agentConfigService: AgentConfigService,
		private readonly agentCustomToolsService: AgentCustomToolsService,
		private readonly agentValidationService: AgentValidationService,
		private readonly credentialsService: CredentialsService,
		private readonly agentRepository: AgentRepository,
		private readonly agentWriteLockService: AgentWriteLockService,
		private readonly agentSpendLedger: AgentSpendLedger,
		private readonly agentsService: AgentsService,
	) {}

	@Get('/:agentId/budget')
	@ProjectScope('agent:read')
	async getBudget(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
	): Promise<AgentBudgetSpend> {
		const { projectId, agentId } = req.params;
		const exists = await this.agentRepository.existsByIdAndProjectId(agentId, projectId);
		if (!exists) {
			throw new NotFoundError('Agent not found');
		}
		const spentUsd = await this.agentSpendLedger.read(budgetMonthKey(agentId));
		return { spentUsd };
	}

	@Get('/:agentId/config')
	@ProjectScope('agent:read')
	async getConfig(req: AuthenticatedRequest<{ projectId: string; agentId: string }>) {
		const { projectId, agentId } = req.params;
		const config = await this.agentConfigService.getConfig(agentId, projectId);
		return { config, configHash: getAgentConfigHash(config) };
	}

	/**
	 * Static, authoritative readiness check for the current draft — powers the
	 * capability chip error states and the disabled Publish tooltip. Never
	 * performs live/network validation; the publish endpoint re-checks this
	 * independently so a stale or bypassed frontend can't publish an invalid
	 * agent.
	 */
	@Get('/:agentId/validation')
	@ProjectScope('agent:read')
	async getValidation(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
	): Promise<AgentConfigValidationResponse> {
		const { projectId, agentId } = req.params;
		const agent = await this.agentRepository.findByIdAndProjectId(agentId, projectId);
		if (!agent) {
			throw new NotFoundError('Agent not found');
		}
		const credentialProvider = new AgentsCredentialProvider(
			this.credentialsService,
			projectId,
			req.user,
			agentId,
		);
		return await this.agentValidationService.validateLoadedAgentConfiguration(
			agent,
			projectId,
			credentialProvider,
			'publish',
			undefined,
			req.user,
		);
	}

	@Put('/:agentId/config')
	@ProjectScope('agent:update')
	async putConfig(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Body payload: UpdateAgentConfigDto,
	) {
		const { projectId } = req.params;
		const { config, baseConfigHash, tags, customFields } = payload;
		const clientId = req.headers?.['push-ref'];
		await this.agentWriteLockService.validateAgentWriteLock(
			req.user.id,
			clientId,
			projectId,
			agentId,
			'update',
		);
		// Validate the tag write before the config is committed, so a rejected
		// tag list cannot leave the request half-applied. Omitted `tags` leave
		// the agent's tags alone; an explicit list replaces them after the save.
		const validatedTags =
			tags === undefined
				? undefined
				: await this.agentsService.validateAgentTags(agentId, projectId, tags);
		const result = await this.agentConfigService.updateConfig(
			agentId,
			projectId,
			config,
			req.user,
			{
				baseConfigHash,
				modifiedBy: 'user',
				customFields,
				pushRef: req.headers?.['push-ref'],
			},
		);
		if (validatedTags !== undefined) {
			await this.agentsService.applyValidatedAgentTags(agentId, validatedTags);
		}
		return result;
	}

	@Delete('/:agentId/tools/:toolId')
	@ProjectScope('agent:update')
	async deleteTool(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; toolId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('toolId') toolId: string,
	) {
		const { projectId } = req.params;
		const clientId = req.headers?.['push-ref'];
		await this.agentWriteLockService.validateAgentWriteLock(
			req.user.id,
			clientId,
			projectId,
			agentId,
			'delete',
		);
		await this.agentCustomToolsService.deleteCustomTool(agentId, projectId, toolId, {
			user: req.user,
			modifiedBy: 'user',
			pushRef: req.headers?.['push-ref'],
		});
		return { ok: true };
	}
}
