import { ScheduledJobMisfirePolicy, ScheduledJobOwnerType } from '@n8n/constants';
import type { GlobalConfig } from '@n8n/config';
import { LockAcquisitionTimeoutError, type Logger } from '@n8n/backend-common';
import type { User, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { InstanceSettings, ScheduledTaskManager } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import * as checkAccess from '@/permissions.ee/check-access';
import type { AgentSessionScheduledJobOwner } from '@/scheduling/agent-session-scheduled-job-owner';
import type { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';

import { AgentExecutionService } from '../../agent-execution.service';
import type { AgentExecutionUpdateBroadcaster } from '../../agent-execution-update-broadcaster';
import type { AgentMessageQueueService } from '../../agent-message-queue.service';
import type { AgentExecutionThread } from '../../entities/agent-execution-thread.entity';
import type { AgentWakeupTimer } from '../../entities/agent-wakeup-timer.entity';
import type { ChatIntegrationRegistry } from '../../integrations/agent-chat-integration';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentWakeupTimerRepository } from '../../repositories/agent-wakeup-timer.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import type { SystemAgentExecutionService } from '../../system-agents/system-agent-execution.service';
import type { SystemAgentRegistry } from '../../system-agents/system-agent-registry';
import { AGENT_WAKEUP_TIMER_TASK_TYPE } from '../agent-wakeup-timer-job';
import {
	AgentWakeupTimerService,
	MAX_PENDING_WAKEUPS_PER_THREAD,
	WAKEUP_MAX_DELAY_MS,
} from '../agent-wakeup-timer.service';

describe('AgentWakeupTimerService', () => {
	const now = new Date('2026-12-14T12:00:00.000Z');

	let logger: ReturnType<typeof mock<Logger>>;
	let globalConfig: GlobalConfig;
	let timerRepository: ReturnType<typeof mock<AgentWakeupTimerRepository>>;
	let provisioner: ReturnType<typeof mock<DurableJobProvisioner>>;
	let owner: AgentSessionScheduledJobOwner;
	let updates: ReturnType<typeof mock<AgentExecutionUpdateBroadcaster>>;
	let messageQueue: ReturnType<typeof mock<AgentMessageQueueService>>;
	let agentRepository: ReturnType<typeof mock<AgentRepository>>;
	let threadRepository: ReturnType<typeof mock<AgentExecutionThreadRepository>>;
	let userRepository: ReturnType<typeof mock<UserRepository>>;
	let integrationRegistry: ReturnType<typeof mock<ChatIntegrationRegistry>>;
	let systemAgents: ReturnType<typeof mock<SystemAgentRegistry>>;
	let systemAgentExecution: ReturnType<typeof mock<SystemAgentExecutionService>>;
	let scheduledTaskManager: ReturnType<typeof mock<ScheduledTaskManager>>;
	let instanceSettings: ReturnType<typeof mock<InstanceSettings>>;
	let executionService: ReturnType<typeof mock<AgentExecutionService>>;
	let service: AgentWakeupTimerService;

	const makeTimer = (overrides: Partial<AgentWakeupTimer> = {}): AgentWakeupTimer =>
		({
			id: 'timer-1',
			threadId: 'thread-1',
			agentId: 'agent-1',
			projectId: 'project-1',
			resourceId: 'draft-chat:user-1',
			principalHash: null,
			executionId: 'exec-1',
			wakeAt: new Date(now.getTime() - 1_000),
			reason: 'Check build status',
			mode: 'same_session',
			status: 'pending',
			metadata: null,
			firedAt: null,
			cancelledAt: null,
			createdAt: now,
			updatedAt: now,
			...overrides,
		}) as AgentWakeupTimer;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);

		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		globalConfig = { scheduler: { enabled: true } } as unknown as GlobalConfig;
		timerRepository = mock<AgentWakeupTimerRepository>();
		provisioner = mock<DurableJobProvisioner>();
		owner = {
			ownerType: ScheduledJobOwnerType.AgentSession,
			member: (threadId: string, timerId: string) => ({
				ownerType: ScheduledJobOwnerType.AgentSession,
				ownerId: threadId,
				ownerMemberId: timerId,
			}),
			ref: (threadId: string) => ({
				ownerType: ScheduledJobOwnerType.AgentSession,
				ownerId: threadId,
			}),
			standaloneMember: (agentId: string, timerId: string) => ({
				ownerType: ScheduledJobOwnerType.AgentWakeup,
				ownerId: agentId,
				ownerMemberId: timerId,
			}),
			standaloneRef: (agentId: string) => ({
				ownerType: ScheduledJobOwnerType.AgentWakeup,
				ownerId: agentId,
			}),
		} as unknown as AgentSessionScheduledJobOwner;
		updates = mock<AgentExecutionUpdateBroadcaster>();
		messageQueue = mock<AgentMessageQueueService>();
		agentRepository = mock<AgentRepository>();
		threadRepository = mock<AgentExecutionThreadRepository>();
		threadRepository.isScheduleTest.mockResolvedValue(false);
		userRepository = mock<UserRepository>();
		integrationRegistry = mock<ChatIntegrationRegistry>();
		systemAgents = mock<SystemAgentRegistry>();
		systemAgents.get.mockReturnValue(undefined);
		systemAgentExecution = mock<SystemAgentExecutionService>();
		scheduledTaskManager = mock<ScheduledTaskManager>();
		scheduledTaskManager.registerOnce.mockReturnValue(true);
		instanceSettings = mock<InstanceSettings>({ isLeader: true });
		timerRepository.countPendingByAgent.mockResolvedValue(0);
		executionService = mock<AgentExecutionService>();
		executionService.classifyExistingDraftThread.mockResolvedValue({
			usable: true,
			previewChat: true,
		});
		Container.set(AgentExecutionService, executionService);

		service = new AgentWakeupTimerService(
			logger,
			globalConfig,
			timerRepository,
			provisioner,
			owner,
			updates,
			messageQueue,
			agentRepository,
			threadRepository,
			userRepository,
			integrationRegistry,
			systemAgents,
			systemAgentExecution,
			scheduledTaskManager,
			instanceSettings,
		);
	});

	afterEach(() => {
		Container.reset();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('scheduleWakeup', () => {
		it('rejects schedule-test sessions', async () => {
			threadRepository.isScheduleTest.mockResolvedValue(true);

			await expect(
				service.scheduleWakeup({
					threadId: 'thread-1',
					agentId: 'agent-1',
					projectId: 'project-1',
					resourceId: 'draft-chat:user-1',
					principalHash: null,
					executionId: 'exec-1',
					wakeAt: new Date(now.getTime() + 60_000),
					reason: 'Check later',
				}),
			).rejects.toThrow(UserError);
		});

		it('rejects wake times less than 10 seconds in the future', async () => {
			await expect(
				service.scheduleWakeup({
					threadId: 'thread-1',
					agentId: 'agent-1',
					projectId: 'project-1',
					resourceId: 'draft-chat:user-1',
					principalHash: null,
					executionId: 'exec-1',
					wakeAt: new Date(now.getTime() + 5_000),
					reason: 'Too soon',
				}),
			).rejects.toThrow(UserError);
		});

		it('rejects wake times more than 30 days in the future', async () => {
			await expect(
				service.scheduleWakeup({
					threadId: 'thread-1',
					agentId: 'agent-1',
					projectId: 'project-1',
					resourceId: 'draft-chat:user-1',
					principalHash: null,
					executionId: 'exec-1',
					wakeAt: new Date(now.getTime() + WAKEUP_MAX_DELAY_MS + 60_000),
					reason: 'Too far',
				}),
			).rejects.toThrow(UserError);
		});

		it('rejects when the thread already has the maximum pending timers', async () => {
			timerRepository.countPendingByThread.mockResolvedValue(MAX_PENDING_WAKEUPS_PER_THREAD);

			await expect(
				service.scheduleWakeup({
					threadId: 'thread-1',
					agentId: 'agent-1',
					projectId: 'project-1',
					resourceId: 'draft-chat:user-1',
					principalHash: null,
					executionId: 'exec-1',
					wakeAt: new Date(now.getTime() + 60_000),
					reason: 'Overflow',
				}),
			).rejects.toThrow(UserError);
		});

		it('persists the timer, provisions a one_off durable job with Coalesce, and notifies clients', async () => {
			const wakeAt = new Date(now.getTime() + 30 * 60_000);
			const created = makeTimer({ wakeAt });
			timerRepository.countPendingByThread.mockResolvedValue(0);
			timerRepository.create.mockResolvedValue(created);

			const result = await service.scheduleWakeup({
				threadId: 'thread-1',
				agentId: 'agent-1',
				projectId: 'project-1',
				resourceId: 'draft-chat:user-1',
				principalHash: null,
				executionId: 'exec-1',
				wakeAt,
				reason: '  Check build status  ',
			});

			expect(result).toBe(created);
			expect(provisioner.provision).toHaveBeenCalledWith({
				owner: {
					ownerType: ScheduledJobOwnerType.AgentSession,
					ownerId: 'thread-1',
					ownerMemberId: 'timer-1',
				},
				taskType: AGENT_WAKEUP_TIMER_TASK_TYPE,
				payload: {
					timerId: 'timer-1',
					threadId: 'thread-1',
					agentId: 'agent-1',
				},
				desired: [
					{
						name: 'agent-wakeup:timer-1',
						schedule: { kind: 'one_off', fireAt: wakeAt },
						firstRunAt: wakeAt,
					},
				],
				misfirePolicy: ScheduledJobMisfirePolicy.Coalesce,
			});
			expect(updates.notify).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'exec-1',
			});
		});

		it('cancels the persisted timer row if durable job provisioning fails', async () => {
			const wakeAt = new Date(now.getTime() + 60_000);
			const created = makeTimer({ wakeAt });
			timerRepository.countPendingByThread.mockResolvedValue(0);
			timerRepository.create.mockResolvedValue(created);
			provisioner.provision.mockRejectedValue(new Error('DB write failed'));

			await expect(
				service.scheduleWakeup({
					threadId: 'thread-1',
					agentId: 'agent-1',
					projectId: 'project-1',
					resourceId: 'draft-chat:user-1',
					principalHash: null,
					executionId: 'exec-1',
					wakeAt,
					reason: 'Check build status',
				}),
			).rejects.toThrow('DB write failed');

			expect(timerRepository.cancelById).toHaveBeenCalledWith('timer-1', 'thread-1', now);
		});

		it('delegates to ScheduledTaskManager.registerOnce when the durable scheduler is disabled', async () => {
			globalConfig.scheduler.enabled = false;
			const wakeAt = new Date(now.getTime() + 30 * 60_000);
			const created = makeTimer({ wakeAt });
			timerRepository.countPendingByThread.mockResolvedValue(0);
			timerRepository.create.mockResolvedValue(created);

			await service.scheduleWakeup({
				threadId: 'thread-1',
				agentId: 'agent-1',
				projectId: 'project-1',
				resourceId: 'draft-chat:user-1',
				principalHash: null,
				executionId: 'exec-1',
				wakeAt,
				reason: 'Check monthly report',
			});

			expect(provisioner.provision).not.toHaveBeenCalled();
			expect(scheduledTaskManager.registerOnce).toHaveBeenCalledWith(
				{ type: 'agent-wakeup-timer', id: 'thread:thread-1' },
				'timer-1',
				wakeAt,
				expect.any(Function),
			);
		});
	});

	describe('handleScheduledFire', () => {
		it('returns stale when the timer is already cancelled', async () => {
			timerRepository.findById.mockResolvedValue(makeTimer({ status: 'cancelled' }));

			const outcome = await service.handleScheduledFire('timer-1');

			expect(outcome).toBe('stale');
			expect(messageQueue.enqueue).not.toHaveBeenCalled();
			expect(provisioner.deprovisionOwnerMember).not.toHaveBeenCalled();
		});

		it('leaves the timer pending when dispatch fails so a retry can succeed', async () => {
			const timer = makeTimer({ resourceId: 'draft-chat:user-1' });
			timerRepository.findById.mockResolvedValue(timer);
			threadRepository.findOneBy.mockResolvedValue({ id: 'thread-1' } as AgentExecutionThread);
			userRepository.findByIdWithRole.mockResolvedValue({ id: 'user-1', disabled: false } as User);
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);
			messageQueue.enqueue.mockRejectedValueOnce(new Error('transient DB error'));

			await expect(service.handleScheduledFire('timer-1')).rejects.toThrow('transient DB error');
			expect(timerRepository.claimForFire).not.toHaveBeenCalled();
		});

		it('enqueues a hidden message for a preview draft chat session without deprovisioning the running job', async () => {
			const timer = makeTimer({ resourceId: 'draft-chat:user-1' });
			timerRepository.findById.mockResolvedValue(timer);
			timerRepository.claimForFire.mockResolvedValue(true);
			threadRepository.findOneBy.mockResolvedValue({ id: 'thread-1' } as AgentExecutionThread);
			userRepository.findByIdWithRole.mockResolvedValue({ id: 'user-1', disabled: false } as User);
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);

			const outcome = await service.handleScheduledFire('timer-1');

			expect(outcome).toBe('dispatched');
			expect(provisioner.deprovisionOwnerMember).not.toHaveBeenCalled();
			expect(executionService.classifyExistingDraftThread).toHaveBeenCalledWith(
				'thread-1',
				'project-1',
				'agent-1',
				'user-1',
			);
			expect(messageQueue.enqueue).toHaveBeenCalledWith({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'existing',
				source: 'chat',
				payload: {
					kind: 'preview',
					userId: 'user-1',
					resourceId: 'draft-chat:user-1',
					message: expect.stringContaining('Check build status'),
					hidden: true,
					messageId: 'wakeup-timer:timer-1',
				},
			});
			expect(timerRepository.claimForFire).toHaveBeenCalledWith('timer-1', expect.any(Date));
		});

		it('starts a brand-new ephemeral session without publishing when mode is new_session', async () => {
			const timer = makeTimer({
				resourceId: 'draft-chat:user-1',
				mode: 'new_session',
				reason: 'Run one-off release check',
			});
			timerRepository.findById.mockResolvedValue(timer);
			timerRepository.claimForFire.mockResolvedValue(true);
			threadRepository.findOneBy.mockResolvedValue({ id: 'thread-1' } as AgentExecutionThread);
			userRepository.findByIdWithRole.mockResolvedValue({ id: 'user-1', disabled: false } as User);
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);

			const outcome = await service.handleScheduledFire('timer-1');

			expect(outcome).toBe('dispatched');
			expect(executionService.classifyExistingDraftThread).not.toHaveBeenCalled();
			expect(messageQueue.enqueue).toHaveBeenCalledWith({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'wakeup-timer-1',
				sessionMode: 'new',
				source: 'chat',
				payload: {
					kind: 'preview',
					userId: 'user-1',
					resourceId: 'draft-chat:user-1',
					message: expect.stringContaining('Run one-off release check'),
					hidden: false,
					messageId: 'wakeup-timer:timer-1',
				},
			});
		});

		it('enqueues a hidden published message for an n8n-chat production session', async () => {
			const timer = makeTimer({ resourceId: 'n8n-chat-production:user-2' });
			timerRepository.findById.mockResolvedValue(timer);
			timerRepository.claimForFire.mockResolvedValue(true);
			threadRepository.findOneBy.mockResolvedValue({ id: 'thread-1' } as AgentExecutionThread);
			userRepository.findByIdWithRole.mockResolvedValue({ id: 'user-2', disabled: false } as User);
			vi.spyOn(checkAccess, 'userHasScopes').mockResolvedValue(true);

			const outcome = await service.handleScheduledFire('timer-1');

			expect(outcome).toBe('dispatched');
			expect(messageQueue.enqueue).toHaveBeenCalledWith(
				expect.objectContaining({
					sessionMode: 'existing',
					source: 'n8n_chat_production',
					payload: expect.objectContaining({
						kind: 'n8n_chat',
						userId: 'user-2',
						hidden: true,
						messageId: 'wakeup-timer:timer-1',
					}),
				}),
			);
		});
	});

	describe('cancelAllForThread', () => {
		it('cancels all pending timers under lock, deprovisions the thread owner, and broadcasts an update', async () => {
			timerRepository.findPendingByThread.mockResolvedValue([
				makeTimer({ id: 'timer-1', threadId: 'thread-1' }),
				makeTimer({ id: 'timer-2', threadId: 'thread-1' }),
			]);
			timerRepository.cancelById.mockResolvedValue(true);

			const count = await service.cancelAllForThread('thread-1', {
				projectId: 'project-1',
				agentId: 'agent-1',
			});

			expect(count).toBe(2);
			expect(timerRepository.cancelById).toHaveBeenCalledTimes(2);
			expect(scheduledTaskManager.deregisterGroup).toHaveBeenCalledWith({
				type: 'agent-wakeup-timer',
				id: 'thread:thread-1',
			});
			expect(provisioner.deprovisionOwner).toHaveBeenCalledWith({
				ownerType: ScheduledJobOwnerType.AgentSession,
				ownerId: 'thread-1',
			});
			expect(updates.notify).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: '',
			});
		});
	});

	describe('standalone API wakeups & metadata', () => {
		it('schedules a standalone new_session wakeup without threadId and stores metadata', async () => {
			const wakeAt = new Date(now.getTime() + 120_000);
			const created = makeTimer({
				id: 'timer-standalone',
				threadId: null,
				mode: 'new_session',
				wakeAt,
				metadata: { source_app: 'calendar-ui', hidden: false },
			});
			timerRepository.create.mockResolvedValue(created);

			const result = await service.scheduleWakeup({
				threadId: null,
				agentId: 'agent-1',
				projectId: 'project-1',
				resourceId: 'n8n-chat-production:user-1',
				principalHash: null,
				executionId: null,
				wakeAt,
				reason: 'Send daily digest',
				mode: 'new_session',
				metadata: { source_app: 'calendar-ui', hidden: false },
			});

			expect(result.id).toBe('timer-standalone');
			expect(provisioner.provision).toHaveBeenCalledWith(
				expect.objectContaining({
					owner: {
						ownerType: ScheduledJobOwnerType.AgentWakeup,
						ownerId: 'agent-1',
						ownerMemberId: 'timer-standalone',
					},
				}),
			);
			expect(updates.notify).not.toHaveBeenCalled();
		});

		it('rejects same_session wakeups when threadId is null', async () => {
			await expect(
				service.scheduleWakeup({
					threadId: null,
					agentId: 'agent-1',
					projectId: 'project-1',
					resourceId: 'n8n-chat-production:user-1',
					principalHash: null,
					executionId: null,
					wakeAt: new Date(now.getTime() + 120_000),
					reason: 'Resume thread',
					mode: 'same_session',
				}),
			).rejects.toThrow(UserError);
		});

		it('filters out metadata.hidden timers by default in listWakeups', async () => {
			const visible = makeTimer({ id: 't1', metadata: { source_app: 'calendar' } });
			const hidden = makeTimer({ id: 't2', metadata: { hidden: true, source_app: 'cleanup' } });
			timerRepository.findByFilter.mockResolvedValue([visible, hidden]);

			const defaultList = await service.listWakeups({ projectId: 'project-1' });
			expect(defaultList.map((t) => t.id)).toEqual(['t1']);

			const allList = await service.listWakeups({ projectId: 'project-1', includeHidden: true });
			expect(allList.map((t) => t.id)).toEqual(['t1', 't2']);
		});

		it('re-provisions execution when updateWakeup changes wakeAt', async () => {
			const nextWakeAt = new Date(now.getTime() + 300_000);
			const updated = makeTimer({
				id: 'timer-standalone',
				threadId: null,
				mode: 'new_session',
				wakeAt: nextWakeAt,
				reason: 'Updated reason',
			});
			timerRepository.updatePending.mockResolvedValue(updated);

			const result = await service.updateWakeup('project-1', 'agent-1', 'timer-standalone', {
				wakeAt: nextWakeAt,
				reason: 'Updated reason',
			});

			expect(result?.id).toBe('timer-standalone');
			expect(provisioner.provision).toHaveBeenCalledWith(
				expect.objectContaining({
					desired: [
						expect.objectContaining({
							schedule: { kind: 'one_off', fireAt: nextWakeAt },
						}),
					],
				}),
			);
		});

		it('deregisters all fallback local timers on leader stepdown', () => {
			service.stopAllLocalTimers();
			expect(scheduledTaskManager.deregisterGroups).toHaveBeenCalledWith('agent-wakeup-timer');
		});

		it('cancels all pending timers for an agent across threads and standalone owners', async () => {
			timerRepository.findPendingByAgent.mockResolvedValue([
				{
					id: 'timer-thread',
					threadId: 'thread-1',
					projectId: 'project-1',
					agentId: 'agent-1',
					executionId: 'exec-1',
				},
				{
					id: 'timer-standalone',
					threadId: null,
					projectId: 'project-1',
					agentId: 'agent-1',
					executionId: null,
				},
			]);
			timerRepository.cancelById.mockResolvedValue(true);

			const count = await service.cancelAllForAgent('agent-1');

			expect(count).toBe(2);
			expect(timerRepository.findPendingByAgent).toHaveBeenCalledWith('agent-1', undefined);
			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
				{ type: 'agent-wakeup-timer', id: 'thread:thread-1' },
				'timer-thread',
			);
			expect(scheduledTaskManager.deregisterTarget).toHaveBeenCalledWith(
				{ type: 'agent-wakeup-timer', id: 'agent:agent-1' },
				'timer-standalone',
			);
			expect(provisioner.deprovisionOwnerMember).toHaveBeenCalledTimes(2);
			expect(provisioner.deprovisionOwner).toHaveBeenCalledWith({
				ownerType: ScheduledJobOwnerType.AgentWakeup,
				ownerId: 'agent-1',
			});
			expect(updates.notify).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'exec-1',
			});
			expect(updates.notifyBackgroundJobsUpdated).toHaveBeenCalledWith('agent-1', 'thread-1');
		});

		it('cancels only published timers on unpublish without clearing standalone draft owners', async () => {
			timerRepository.findPendingByAgent.mockResolvedValue([
				{
					id: 'timer-prod',
					threadId: 'thread-prod',
					projectId: 'project-1',
					agentId: 'agent-1',
					executionId: null,
				},
			]);
			timerRepository.cancelById.mockResolvedValue(true);

			const count = await service.cancelAllForAgent('agent-1', { publishedOnly: true });

			expect(count).toBe(1);
			expect(timerRepository.findPendingByAgent).toHaveBeenCalledWith('agent-1', {
				publishedOnly: true,
			});
			expect(provisioner.deprovisionOwnerMember).toHaveBeenCalledTimes(1);
			expect(provisioner.deprovisionOwner).not.toHaveBeenCalled();
		});

		it('reconciles past-due durable timers at now + 1s to avoid colliding with prior completed rows', async () => {
			const pastWakeAt = new Date(now.getTime() - 30_000);
			timerRepository.findAllPending.mockResolvedValue([makeTimer({ wakeAt: pastWakeAt })]);

			await service.reconcilePendingDurableTimers();

			expect(provisioner.provision).toHaveBeenCalledWith(
				expect.objectContaining({
					desired: [
						expect.objectContaining({
							schedule: { kind: 'one_off', fireAt: new Date(now.getTime() + 1_000) },
						}),
					],
				}),
			);
		});

		it('re-provisions an early durable fire at wakeAt + 1s so it does not collide with the running row', async () => {
			const futureWakeAt = new Date(now.getTime() + 50);
			timerRepository.findById.mockResolvedValue(makeTimer({ wakeAt: futureWakeAt }));

			const outcome = await service.handleScheduledFire('timer-1');

			expect(outcome).toBe('duplicate');
			expect(provisioner.provision).toHaveBeenCalledWith(
				expect.objectContaining({
					desired: [
						expect.objectContaining({
							schedule: { kind: 'one_off', fireAt: new Date(futureWakeAt.getTime() + 1_000) },
						}),
					],
				}),
			);
		});

		it('reschedules a fallback local timer when withTimerLock times out', async () => {
			globalConfig.scheduler.enabled = false;
			const timer = makeTimer({ wakeAt: new Date(now.getTime() - 1_000) });
			timerRepository.findAllPending.mockResolvedValue([timer]);
			vi.spyOn(service, 'handleScheduledFire').mockRejectedValueOnce(
				new LockAcquisitionTimeoutError('agent-wakeup-timer:timer-1'),
			);

			await service.rearmPendingLocalTimers();
			await Promise.resolve();
			await Promise.resolve();

			expect(scheduledTaskManager.registerOnce).toHaveBeenCalledTimes(1);
			expect(scheduledTaskManager.registerOnce.mock.calls[0]?.[2]).toEqual(
				new Date(now.getTime() + 15_000),
			);
		});

		it('re-arms a fallback local timer with backoff and caps retries on non-busy errors', async () => {
			globalConfig.scheduler.enabled = false;
			const timer = makeTimer({ wakeAt: new Date(now.getTime() - 1_000) });
			timerRepository.findAllPending.mockResolvedValue([timer]);
			vi.spyOn(service, 'handleScheduledFire').mockRejectedValue(new Error('DB connection lost'));

			await service.rearmPendingLocalTimers();
			await Promise.resolve();
			await Promise.resolve();

			const expectedDelays = [15_000, 30_000, 60_000, 120_000, 240_000];
			for (const [i, delayMs] of expectedDelays.entries()) {
				expect(scheduledTaskManager.registerOnce).toHaveBeenCalledTimes(i + 1);
				expect(scheduledTaskManager.registerOnce.mock.calls[i]?.[2]).toEqual(
					new Date(now.getTime() + delayMs),
				);
				const callback = scheduledTaskManager.registerOnce.mock.calls[i]?.[3];
				expect(typeof callback).toBe('function');
				callback?.(new Date(now.getTime() + delayMs));
				await Promise.resolve();
				await Promise.resolve();
			}

			// 6th failure (after 5 retries) should not re-arm again
			expect(scheduledTaskManager.registerOnce).toHaveBeenCalledTimes(expectedDelays.length);
		});
	});
});
