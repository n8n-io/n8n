import {
	CreateAgentWakeupTimerDto,
	ListAgentWakeupTimersQueryDto,
	UpdateAgentWakeupTimerDto,
	type AgentWakeupTimerDto,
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
	Query,
	RestController,
} from '@n8n/decorators';
import { NotFoundError, UserError } from '@n8n/errors';
import type { Response } from 'express';

import { hashAgentSandboxPrincipal } from './agent-sandbox-principal';
import { N8nMemory } from './integrations/n8n-memory';
import { AgentExecutionRepository } from './repositories/agent-execution.repository';
import { AgentExecutionThreadRepository } from './repositories/agent-execution-thread.repository';
import { AgentRepository } from './repositories/agent.repository';
import {
	AgentWakeupTimerService,
	toAgentWakeupTimerDto,
} from './scheduling/agent-wakeup-timer.service';
import {
	draftChatMemoryResourceId,
	productionChatMemoryResourceId,
	userIdFromDraftChatMemoryResourceId,
	userIdFromProductionChatMemoryResourceId,
} from './utils/agent-memory-scope';
import {
	canContinueThreadInN8nChat,
	canContinueThreadInPreview,
} from './utils/agent-thread-access';
import { getAgentOrThrow } from './utils/get-agent-or-throw';

const DEFAULT_WAKEUPS_LIST_LIMIT = 100;

@RestController('/projects/:projectId/agents/v2')
export class AgentWakeupsController {
	constructor(
		private readonly wakeupTimerService: AgentWakeupTimerService,
		private readonly agentRepository: AgentRepository,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly n8nMemory?: N8nMemory,
		private readonly executionRepository?: AgentExecutionRepository,
	) {}

	@Get('/wakeups')
	@ProjectScope('agent:read')
	async listProjectWakeups(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Query query: ListAgentWakeupTimersQueryDto,
	): Promise<AgentWakeupTimerDto[]> {
		return await this.listForScope(req.params.projectId, req.user.id, query, query.agentId);
	}

	@Get('/:agentId/wakeups')
	@ProjectScope('agent:read')
	async listAgentWakeups(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Query query: ListAgentWakeupTimersQueryDto,
	): Promise<AgentWakeupTimerDto[]> {
		await getAgentOrThrow(this.agentRepository, agentId, req.params.projectId);
		return await this.listForScope(req.params.projectId, req.user.id, query, agentId);
	}

	@Post('/:agentId/wakeups')
	@ProjectScope('agent:execute')
	async createWakeup(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Body payload: CreateAgentWakeupTimerDto,
	): Promise<AgentWakeupTimerDto> {
		const projectId = req.params.projectId;
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		if (agent.isArchived) {
			throw new UserError('Cannot schedule wakeup timers for an archived agent.');
		}

		const threadId = payload.threadId ?? null;
		const mode = payload.mode ?? (threadId ? 'same_session' : 'new_session');
		if (mode === 'same_session' && !threadId) {
			throw new UserError('A threadId is required for same_session wakeups.');
		}

		const isN8nChatPublished = await this.agentRepository.isN8nChatPublished(agentId, projectId);
		let resourceId = isN8nChatPublished
			? productionChatMemoryResourceId(req.user.id)
			: draftChatMemoryResourceId(req.user.id);
		let principalHash: string = hashAgentSandboxPrincipal({
			type: 'n8n-user',
			userId: req.user.id,
		});

		if (threadId) {
			const thread = await this.threadRepository.findOneBy({ id: threadId, projectId, agentId });
			if (!thread || (thread.accessScope === 'user' && thread.ownerId !== req.user.id)) {
				throw new NotFoundError(`Thread "${threadId}" not found`);
			}

			if (thread.testChat) {
				throw new UserError('Wakeup timers are not available inside test chat sessions.');
			}

			// Copy memory scope from the thread's own session rather than the agent's publish state.
			const memoryThread = await this.n8nMemory?.getImplementation(agentId).getThread(threadId);
			if (memoryThread?.resourceId) {
				const chatUserId =
					userIdFromDraftChatMemoryResourceId(memoryThread.resourceId) ??
					userIdFromProductionChatMemoryResourceId(memoryThread.resourceId);
				if (!chatUserId) {
					throw new UserError(
						'Scheduling a thread-bound wakeup via REST is only supported for chat threads.',
					);
				}

				if (chatUserId !== req.user.id) {
					throw new NotFoundError(`Thread "${threadId}" not found`);
				}

				resourceId = memoryThread.resourceId;
				principalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: chatUserId });
			} else {
				const firstSource = (
					await this.executionRepository?.findFirstSourceByThreadIds([threadId])
				)?.get(threadId);
				if (canContinueThreadInPreview(thread, req.user.id, firstSource, false)) {
					resourceId = draftChatMemoryResourceId(req.user.id);
				} else if (canContinueThreadInN8nChat(thread, req.user.id, firstSource, false)) {
					resourceId = productionChatMemoryResourceId(req.user.id);
				} else if (firstSource) {
					throw new UserError(
						'Scheduling a thread-bound wakeup via REST is only supported for chat threads.',
					);
				}
			}
		}

		const timer = await this.wakeupTimerService.scheduleWakeup({
			threadId,
			agentId,
			projectId,
			resourceId,
			principalHash,
			executionId: null,
			wakeAt: new Date(payload.wakeAt),
			reason: payload.reason,
			mode,
			metadata: payload.metadata ?? null,
		});
		return toAgentWakeupTimerDto(timer);
	}

	@Patch('/:agentId/wakeups/:timerId')
	@ProjectScope('agent:execute')
	async updateWakeup(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('timerId') timerId: string,
		@Body payload: UpdateAgentWakeupTimerDto,
	): Promise<AgentWakeupTimerDto> {
		const projectId = req.params.projectId;
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		if (agent.isArchived) {
			throw new UserError('Cannot update wakeup timers for an archived agent.');
		}

		await this.assertCanManageTimer(projectId, agentId, timerId, req.user.id, {
			requireCallerPrincipal: true,
		});
		const updated = await this.wakeupTimerService.updateWakeup(projectId, agentId, timerId, {
			wakeAt: payload.wakeAt !== undefined ? new Date(payload.wakeAt) : undefined,
			reason: payload.reason,
			metadata: payload.metadata,
		});
		if (!updated) {
			throw new NotFoundError(`Pending wakeup timer "${timerId}" not found`);
		}
		return toAgentWakeupTimerDto(updated);
	}

	@Delete('/:agentId/wakeups/:timerId')
	@ProjectScope('agent:execute')
	async cancelWakeup(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('timerId') timerId: string,
	): Promise<{ success: true }> {
		const projectId = req.params.projectId;
		await getAgentOrThrow(this.agentRepository, agentId, projectId);
		await this.assertCanManageTimer(projectId, agentId, timerId, req.user.id);
		const cancelled = await this.wakeupTimerService.cancelWakeupForAgent(
			projectId,
			agentId,
			timerId,
		);
		if (!cancelled) {
			throw new NotFoundError(`Pending wakeup timer "${timerId}" not found`);
		}
		return { success: true };
	}

	private async listForScope(
		projectId: string,
		callerUserId: string,
		query: ListAgentWakeupTimersQueryDto,
		agentId?: string,
	): Promise<AgentWakeupTimerDto[]> {
		const callerPrincipalHash = hashAgentSandboxPrincipal({
			type: 'n8n-user',
			userId: callerUserId,
		});
		const timers = await this.wakeupTimerService.listWakeups({
			projectId,
			agentId,
			threadId: query.threadId,
			status: query.status ?? 'pending',
			from: query.from ? new Date(query.from) : undefined,
			to: query.to ? new Date(query.to) : undefined,
			limit: query.limit ?? DEFAULT_WAKEUPS_LIST_LIMIT,
			callerUserId,
			callerPrincipalHash,
		});
		return timers.map(toAgentWakeupTimerDto);
	}

	private async assertCanManageTimer(
		projectId: string,
		agentId: string,
		timerId: string,
		callerUserId: string,
		options?: { requireCallerPrincipal?: boolean },
	): Promise<void> {
		const timer = await this.wakeupTimerService.findByIdForAgent(timerId, projectId, agentId);
		if (timer?.status !== 'pending') {
			throw new NotFoundError(`Pending wakeup timer "${timerId}" not found`);
		}

		const callerPrincipalHash = hashAgentSandboxPrincipal({
			type: 'n8n-user',
			userId: callerUserId,
		});
		if (options?.requireCallerPrincipal && timer.principalHash !== callerPrincipalHash) {
			throw new NotFoundError(`Pending wakeup timer "${timerId}" not found`);
		}

		if (timer.threadId !== null) {
			const thread = await this.threadRepository.findOneBy({
				id: timer.threadId,
				projectId,
				agentId,
			});
			if (!thread || (thread.accessScope === 'user' && thread.ownerId !== callerUserId)) {
				throw new NotFoundError(`Pending wakeup timer "${timerId}" not found`);
			}
			return;
		}

		if (timer.principalHash !== callerPrincipalHash) {
			throw new NotFoundError(`Pending wakeup timer "${timerId}" not found`);
		}
	}
}
