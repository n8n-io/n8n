import type { AuthenticatedRequest, User } from '@n8n/db';
import { NotFoundError, UserError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { expectProjectScopedAgentRoutes } from './test-utils/controller-route-metadata';

import { hashAgentSandboxPrincipal } from '../agent-sandbox-principal';
import { AgentWakeupsController } from '../agent-wakeups.controller';
import type { ProjectAgent } from '../entities/agent.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentWakeupTimer } from '../entities/agent-wakeup-timer.entity';
import type { N8nMemory } from '../integrations/n8n-memory';
import type { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentRepository } from '../repositories/agent.repository';
import type { AgentWakeupTimerService } from '../scheduling/agent-wakeup-timer.service';
import { N8N_CHAT_PRODUCTION_SOURCE } from '../utils/agent-thread-access';

describe('AgentWakeupsController', () => {
	const now = new Date('2026-12-15T12:00:00.000Z');
	const futureIso = '2026-12-15T13:00:00.000Z';
	const user1Principal = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' });
	const user2Principal = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-2' });

	let wakeupTimerService: ReturnType<typeof mock<AgentWakeupTimerService>>;
	let agentRepository: ReturnType<typeof mock<AgentRepository>>;
	let threadRepository: ReturnType<typeof mock<AgentExecutionThreadRepository>>;
	let n8nMemory: ReturnType<typeof mock<N8nMemory>>;
	let executionRepository: ReturnType<typeof mock<AgentExecutionRepository>>;
	let controller: AgentWakeupsController;

	const makeReq = (projectId = 'project-1', userId = 'user-1') =>
		({
			params: { projectId },
			user: { id: userId } as User,
		}) as unknown as AuthenticatedRequest<{ projectId: string }>;

	const makeTimer = (overrides: Partial<AgentWakeupTimer> = {}): AgentWakeupTimer =>
		({
			id: 'timer-1',
			agentId: 'agent-1',
			projectId: 'project-1',
			threadId: null,
			resourceId: 'n8n-chat-production:user-1',
			principalHash: user1Principal,
			executionId: null,
			wakeAt: new Date(futureIso),
			reason: 'Send reminder',
			mode: 'new_session',
			status: 'pending',
			metadata: { source_app: 'calendar' },
			firedAt: null,
			cancelledAt: null,
			createdAt: now,
			updatedAt: now,
			...overrides,
		}) as AgentWakeupTimer;

	beforeEach(() => {
		wakeupTimerService = mock<AgentWakeupTimerService>();
		agentRepository = mock<AgentRepository>();
		threadRepository = mock<AgentExecutionThreadRepository>();
		n8nMemory = mock<N8nMemory>();
		executionRepository = mock<AgentExecutionRepository>();
		controller = new AgentWakeupsController(
			wakeupTimerService,
			agentRepository,
			threadRepository,
			n8nMemory,
			executionRepository,
		);
	});

	describe('route access scopes', () => {
		expectProjectScopedAgentRoutes(AgentWakeupsController);
	});

	it('lists project-wide wakeups scoped to the caller and calendar filters', async () => {
		wakeupTimerService.listWakeups.mockResolvedValue([makeTimer()]);

		const result = await controller.listProjectWakeups(makeReq(), mock<Response>(), {
			from: '2026-12-15T00:00:00.000Z',
			to: '2026-12-16T00:00:00.000Z',
		});

		expect(wakeupTimerService.listWakeups).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: 'project-1',
				status: 'pending',
				callerUserId: 'user-1',
				callerPrincipalHash: user1Principal,
			}),
		);
		expect(result).toHaveLength(1);
		expect(result[0]?.metadata).toEqual({ source_app: 'calendar' });
	});

	it('creates a standalone new_session wakeup via REST API without threadId', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			activeVersionId: 'ver-1',
		} as ProjectAgent);
		agentRepository.isN8nChatPublished.mockResolvedValue(true);
		wakeupTimerService.scheduleWakeup.mockResolvedValue(makeTimer());

		const result = await controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
			wakeAt: futureIso,
			reason: 'Send reminder',
			metadata: { source_app: 'calendar' },
		});

		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: null,
				mode: 'new_session',
				resourceId: 'n8n-chat-production:user-1',
				principalHash: user1Principal,
				metadata: { source_app: 'calendar' },
			}),
		);
		expect(result.id).toBe('timer-1');
	});

	it('uses draft scope for standalone wakeups when agent is published without n8n Chat', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			activeVersionId: 'ver-1',
		} as ProjectAgent);
		agentRepository.isN8nChatPublished.mockResolvedValue(false);
		wakeupTimerService.scheduleWakeup.mockResolvedValue(
			makeTimer({ resourceId: 'draft-chat:user-1' }),
		);

		await controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
			wakeAt: futureIso,
			reason: 'Slack-only published agent reminder',
		});

		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: null,
				mode: 'new_session',
				resourceId: 'draft-chat:user-1',
			}),
		);
	});

	it('copies draft memory scope from the thread even when the agent is published', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			activeVersionId: 'ver-1',
		} as ProjectAgent);
		threadRepository.findOneBy.mockResolvedValue({
			id: 'thread-1',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'user',
			ownerId: 'user-1',
		} as AgentExecutionThread);
		n8nMemory.getImplementation.mockReturnValue(
			mock<ReturnType<N8nMemory['getImplementation']>>({
				getThread: vi.fn().mockResolvedValue({ resourceId: 'draft-chat:user-1' }),
			}),
		);
		wakeupTimerService.scheduleWakeup.mockResolvedValue(
			makeTimer({ threadId: 'thread-1', mode: 'same_session', resourceId: 'draft-chat:user-1' }),
		);

		await controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
			threadId: 'thread-1',
			wakeAt: futureIso,
			reason: 'Follow up',
		});

		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-1',
				mode: 'same_session',
				resourceId: 'draft-chat:user-1',
			}),
		);
	});

	it('preserves production chat scope for memory-disabled published agent threads', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			activeVersionId: 'ver-1',
		} as ProjectAgent);
		threadRepository.findOneBy.mockResolvedValue({
			id: 'thread-prod',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'user',
			ownerId: 'user-1',
			testChat: false,
			parentThreadId: null,
			taskId: null,
			testTaskId: null,
		} as AgentExecutionThread);
		n8nMemory.getImplementation.mockReturnValue(
			mock<ReturnType<N8nMemory['getImplementation']>>({
				getThread: vi.fn().mockResolvedValue(null),
			}),
		);
		executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
			new Map([['thread-prod', N8N_CHAT_PRODUCTION_SOURCE]]),
		);
		wakeupTimerService.scheduleWakeup.mockResolvedValue(
			makeTimer({
				threadId: 'thread-prod',
				mode: 'same_session',
				resourceId: 'n8n-chat-production:user-1',
			}),
		);

		await controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
			threadId: 'thread-prod',
			wakeAt: futureIso,
			reason: 'Follow up',
		});

		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-prod',
				mode: 'same_session',
				resourceId: 'n8n-chat-production:user-1',
			}),
		);
	});

	it('uses draft scope for memory-disabled preview threads even when the agent is published', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			activeVersionId: 'ver-1',
		} as ProjectAgent);
		threadRepository.findOneBy.mockResolvedValue({
			id: 'thread-preview',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'user',
			ownerId: 'user-1',
			testChat: false,
			parentThreadId: null,
			taskId: null,
			testTaskId: null,
		} as AgentExecutionThread);
		n8nMemory.getImplementation.mockReturnValue(
			mock<ReturnType<N8nMemory['getImplementation']>>({
				getThread: vi.fn().mockResolvedValue(null),
			}),
		);
		executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
			new Map([['thread-preview', 'chat']]),
		);
		wakeupTimerService.scheduleWakeup.mockResolvedValue(
			makeTimer({
				threadId: 'thread-preview',
				mode: 'same_session',
				resourceId: 'draft-chat:user-1',
			}),
		);

		await controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
			threadId: 'thread-preview',
			wakeAt: futureIso,
			reason: 'Follow up',
		});

		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-preview',
				mode: 'same_session',
				resourceId: 'draft-chat:user-1',
			}),
		);
	});

	it('rejects same_session creation without threadId', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			activeVersionId: null,
		} as ProjectAgent);

		await expect(
			controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
				wakeAt: futureIso,
				reason: 'Resume thread',
				mode: 'same_session',
			}),
		).rejects.toThrow(UserError);
	});

	it('rejects updating or cancelling another user private thread timer or standalone timer', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
		} as ProjectAgent);
		wakeupTimerService.findByIdForAgent.mockResolvedValue(
			makeTimer({ threadId: 'private-thread', principalHash: user2Principal }),
		);
		threadRepository.findOneBy.mockResolvedValue({
			id: 'private-thread',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'user',
			ownerId: 'user-2',
		} as AgentExecutionThread);

		await expect(
			controller.updateWakeup(
				makeReq('project-1', 'user-1'),
				mock<Response>(),
				'agent-1',
				'timer-1',
				{
					reason: 'Hijack',
				},
			),
		).rejects.toThrow(NotFoundError);

		wakeupTimerService.findByIdForAgent.mockResolvedValue(
			makeTimer({ threadId: null, principalHash: user2Principal }),
		);
		await expect(
			controller.cancelWakeup(
				makeReq('project-1', 'user-1'),
				mock<Response>(),
				'agent-1',
				'timer-1',
			),
		).rejects.toThrow(NotFoundError);
	});

	it('rejects updating an integration thread timer whose principal does not match the caller', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
		} as ProjectAgent);
		wakeupTimerService.findByIdForAgent.mockResolvedValue(
			makeTimer({
				threadId: 'slack-thread-1',
				resourceId: 'slack:C123',
				principalHash: 'slack-principal-hash',
			}),
		);
		threadRepository.findOneBy.mockResolvedValue({
			id: 'slack-thread-1',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'project',
			ownerId: null,
		} as AgentExecutionThread);

		await expect(
			controller.updateWakeup(
				makeReq('project-1', 'user-1'),
				mock<Response>(),
				'agent-1',
				'timer-1',
				{ reason: 'Rewrite prompt' },
			),
		).rejects.toThrow(NotFoundError);
		expect(wakeupTimerService.updateWakeup).not.toHaveBeenCalled();
	});

	it('throws NotFoundError when cancelling a missing timer', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
		} as ProjectAgent);
		wakeupTimerService.findByIdForAgent.mockResolvedValue(null);

		await expect(
			controller.cancelWakeup(makeReq(), mock<Response>(), 'agent-1', 'missing-id'),
		).rejects.toThrow(NotFoundError);
	});

	it('rejects scheduling and updating wakeups on an archived agent', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			isArchived: true,
		} as ProjectAgent);

		await expect(
			controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
				wakeAt: futureIso,
				reason: 'Send reminder',
			}),
		).rejects.toThrow(UserError);

		await expect(
			controller.updateWakeup(makeReq(), mock<Response>(), 'agent-1', 'timer-1', {
				reason: 'Updated reminder',
			}),
		).rejects.toThrow(UserError);

		expect(wakeupTimerService.scheduleWakeup).not.toHaveBeenCalled();
		expect(wakeupTimerService.updateWakeup).not.toHaveBeenCalled();
	});

	it('rejects scheduling a wakeup on a simulated test chat thread', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			isArchived: false,
		} as ProjectAgent);
		threadRepository.findOneBy.mockResolvedValue({
			id: 'test-chat-1',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'user',
			ownerId: 'user-1',
			testChat: true,
		} as AgentExecutionThread);

		await expect(
			controller.createWakeup(makeReq(), mock<Response>(), 'agent-1', {
				threadId: 'test-chat-1',
				wakeAt: futureIso,
				reason: 'Follow up',
			}),
		).rejects.toThrow(UserError);
		expect(wakeupTimerService.scheduleWakeup).not.toHaveBeenCalled();
	});

	it('rejects scheduling a thread-bound wakeup when thread memory belongs to another user', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue({
			id: 'agent-1',
			projectId: 'project-1',
			isArchived: false,
		} as ProjectAgent);
		threadRepository.findOneBy.mockResolvedValue({
			id: 'thread-1',
			projectId: 'project-1',
			agentId: 'agent-1',
			accessScope: 'project',
			ownerId: null,
			testChat: false,
		} as AgentExecutionThread);
		n8nMemory.getImplementation.mockReturnValue(
			mock<ReturnType<N8nMemory['getImplementation']>>({
				getThread: vi.fn().mockResolvedValue({ resourceId: 'draft-chat:user-2' }),
			}),
		);

		await expect(
			controller.createWakeup(makeReq('project-1', 'user-1'), mock<Response>(), 'agent-1', {
				threadId: 'thread-1',
				wakeAt: futureIso,
				reason: 'Impersonate user 2',
			}),
		).rejects.toThrow(NotFoundError);
		expect(wakeupTimerService.scheduleWakeup).not.toHaveBeenCalled();
	});
});
