import { AgentTaskApprovalDto, ListAgentSessionsQueryDto } from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Delete, Get, Post, ProjectScope, Query, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { NotFoundError } from '@n8n/errors';

import { AgentExecutionOrchestratorService } from './agent-execution-orchestrator.service';
import { AgentExecutionService } from './agent-execution.service';
import { AgentMemoryTraceService } from './agent-memory-trace.service';
import { AgentSessionLangSmithExportService } from './agent-session-langsmith-export.service';
import { AgentSessionStopService } from './agent-session-stop.service';
import { AgentRepository } from './repositories/agent.repository';
import { parseThreadListLimit } from './utils/parse-thread-list-limit';
import { toThreadDetailResponse } from './utils/thread-detail-response';

@RestController('/projects/:projectId/agents/v2')
export class AgentThreadsController {
	constructor(
		private readonly agentExecutionService: AgentExecutionService,
		private readonly memoryTraceService: AgentMemoryTraceService,
		private readonly langsmithExportService: AgentSessionLangSmithExportService,
		private readonly agentExecutionOrchestratorService: AgentExecutionOrchestratorService,
		private readonly agentRepository: AgentRepository,
		private readonly sessionStopService: AgentSessionStopService,
	) {}

	private async assertProjectAgent(agentId: string, projectId: string) {
		if (!(await this.agentRepository.existsByIdAndProjectId(agentId, projectId))) {
			throw new NotFoundError('Agent not found');
		}
	}

	@Get('/:agentId/threads')
	@ProjectScope('agent:read')
	async listThreads(
		req: AuthenticatedRequest<{ projectId: string; agentId: string }>,
		_res: Response,
		@Query query: ListAgentSessionsQueryDto,
	) {
		await this.assertProjectAgent(req.params.agentId, req.params.projectId);
		const { cursor, limit: requestedLimit, ...filters } = query;
		const limit = parseThreadListLimit(requestedLimit);

		return await this.agentExecutionService.getThreads(
			req.params.projectId,
			req.params.agentId,
			req.user.id,
			limit,
			cursor,
			filters,
		);
	}

	@Get('/:agentId/threads/:threadId')
	@ProjectScope('agent:read')
	async getThread(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>,
	) {
		const { projectId, agentId, threadId } = req.params;
		await this.assertProjectAgent(agentId, projectId);
		const result = await this.agentExecutionService.getThreadDetail(
			threadId,
			projectId,
			agentId,
			req.user.id,
		);
		if (!result) {
			throw new NotFoundError(`Thread "${threadId}" not found`);
		}
		const memory = await this.memoryTraceService.getThreadMemory({
			agentId,
			projectId,
			userId: req.user.id,
			threadId,
			executions: result.executions,
		});
		return toThreadDetailResponse(result, { userId: req.user.id, isSystemAgent: false, memory });
	}

	@Post('/:agentId/threads/:threadId/approval')
	@ProjectScope('agent:execute')
	async resumeTaskApproval(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>,
		// The route registry calls the handler as (req, res, body). This unused
		// response argument keeps the parsed body in the third position.
		_res: Response,
		@Body payload: AgentTaskApprovalDto,
	) {
		const { projectId, agentId, threadId } = req.params;
		await this.assertProjectAgent(agentId, projectId);
		await this.agentExecutionOrchestratorService.resumeTaskApproval({
			projectId,
			agentId,
			threadId,
			user: req.user,
			toolCallId: payload.toolCallId,
			resumeData: payload.resumeData,
		});
		return { success: true };
	}

	@Post('/:agentId/threads/:threadId/langsmith-export')
	@ProjectScope('agent:read')
	async exportThreadToLangSmith(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>,
	) {
		const { projectId, agentId, threadId } = req.params;
		await this.assertProjectAgent(agentId, projectId);
		return await this.langsmithExportService.exportSession({
			projectId,
			agentId,
			threadId,
			user: req.user,
		});
	}

	@Post('/:agentId/threads/:threadId/stop')
	@ProjectScope('agent:execute')
	async stopSession(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>,
	) {
		const { projectId, agentId, threadId } = req.params;
		await this.assertProjectAgent(agentId, projectId);
		return await this.sessionStopService.stopSession(projectId, agentId, threadId, req.user.id);
	}

	@Delete('/:agentId/threads/:threadId')
	@ProjectScope('agent:update')
	async deleteThread(
		req: AuthenticatedRequest<{ projectId: string; agentId: string; threadId: string }>,
	) {
		const { projectId, agentId, threadId } = req.params;
		await this.assertProjectAgent(agentId, projectId);
		const deleted = await this.agentExecutionService.deleteThread(
			projectId,
			agentId,
			threadId,
			req.user.id,
		);
		if (!deleted) {
			throw new NotFoundError(`Thread "${threadId}" not found`);
		}
		return { success: true };
	}
}
