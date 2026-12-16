import type { AgentWakeupTimerDto } from '@n8n/api-types';
import {
	LockAcquisitionTimeoutError,
	LockNamespace,
	LockService,
	Logger,
} from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { ScheduledJobMisfirePolicy } from '@n8n/constants';
import { UserRepository, type User } from '@n8n/db';
import {
	OnLeaderStepdown,
	OnLeaderTakeover,
	OnPubSubEvent,
	OnShutdown,
	type PubSubCommandMap,
} from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { ConflictError, OperationalError, UserError } from '@n8n/errors';
import { InstanceSettings, ScheduledTaskManager, type ScheduledTaskGroup } from 'n8n-core';
import { randomUUID } from 'node:crypto';

import { userHasScopes } from '@/permissions.ee/check-access';
import { AgentSessionScheduledJobOwner } from '@/scheduling/agent-session-scheduled-job-owner';
import { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';

import { AgentChangePublisher } from '../agent-change-publisher.service';
import { AgentConversationStateService } from '../agent-conversation-state.service';
import type { ExecuteForWakeConfig } from '../agent-execution-orchestrator.service';
import { AgentExecutionUpdateBroadcaster } from '../agent-execution-update-broadcaster';
import { AgentMessageQueueService } from '../agent-message-queue.service';
import { hashAgentSandboxPrincipal, isAgentSandboxPrincipalHash } from '../agent-sandbox-principal';
import type { AgentWakeupTimer, AgentWakeupTimerMode } from '../entities/agent-wakeup-timer.entity';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import {
	AgentWakeupTimerRepository,
	type AgentWakeupTimerListFilter,
	type UpdateAgentWakeupTimerInput,
} from '../repositories/agent-wakeup-timer.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { canUseSystemAgent } from '../system-agents/system-agent-access';
import { SystemAgentExecutionService } from '../system-agents/system-agent-execution.service';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import {
	integrationTypeFromMemoryResourceId,
	userIdFromDraftChatMemoryResourceId,
	userIdFromProductionChatMemoryResourceId,
	userIdFromSystemChatMemoryResourceId,
} from '../utils/agent-memory-scope';
import { N8N_CHAT_PRODUCTION_SOURCE } from '../utils/agent-thread-access';
import {
	AGENT_WAKEUP_TIMER_TASK_TYPE,
	agentWakeupTimerJobName,
	wakeupTargetThreadId,
	type AgentWakeupTimerJobPayload,
} from './agent-wakeup-timer-job';

export const WAKEUP_MIN_DELAY_MS = 10_000;
export const WAKEUP_MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PENDING_WAKEUPS_PER_THREAD = 10;
export const MAX_PENDING_WAKEUPS_PER_AGENT = 100;
export const WAKEUP_REASON_MAX_CHARS = 1000;
export const WAKEUP_METADATA_MAX_BYTES = 4096;

const WAKEUP_TIMER_GROUP_TYPE = 'agent-wakeup-timer';
const FALLBACK_BUSY_RETRY_MS = 15_000;
const WAKE_LOCK_WAIT_MS = 250;
const WAKE_LOCK_TTL_MS = 30_000;

export { wakeupTargetThreadId };

export interface ScheduleWakeupParams {
	threadId: string | null;
	agentId: string;
	projectId: string;
	resourceId: string;
	principalHash: string | null;
	executionId: string | null;
	wakeAt: Date;
	reason: string;
	mode?: AgentWakeupTimerMode;
	metadata?: Record<string, unknown> | null;
}

export interface ListWakeupsParams extends AgentWakeupTimerListFilter {
	includeHidden?: boolean;
}

export type WakeupFireOutcome = 'dispatched' | 'stale' | 'duplicate';

export function toAgentWakeupTimerDto(timer: AgentWakeupTimer): AgentWakeupTimerDto {
	return {
		id: timer.id,
		agentId: timer.agentId,
		projectId: timer.projectId,
		threadId: timer.threadId,
		wakeAt: timer.wakeAt.toISOString(),
		reason: timer.reason,
		mode: timer.mode,
		status: timer.status,
		metadata: timer.metadata ?? null,
		firedAt: timer.firedAt ? timer.firedAt.toISOString() : null,
		cancelledAt: timer.cancelledAt ? timer.cancelledAt.toISOString() : null,
		createdAt: timer.createdAt.toISOString(),
	};
}

function groupIdForThread(threadId: string): string {
	return `thread:${threadId}`;
}

function groupIdForAgent(agentId: string): string {
	return `agent:${agentId}`;
}

function groupIdForTimer(timer: Pick<AgentWakeupTimer, 'threadId' | 'agentId'>): string {
	return timer.threadId ? groupIdForThread(timer.threadId) : groupIdForAgent(timer.agentId);
}

function wakeupTaskGroup(groupId: string): ScheduledTaskGroup {
	return { type: WAKEUP_TIMER_GROUP_TYPE, id: groupId };
}

function validateWakeAt(wakeAt: Date): void {
	const wakeMs = wakeAt.getTime();
	if (!Number.isFinite(wakeMs)) {
		throw new UserError('Wake time must be a valid timestamp.');
	}
	const delayMs = wakeMs - Date.now();
	if (delayMs < WAKEUP_MIN_DELAY_MS) {
		throw new UserError(
			`Wake time must be at least ${Math.ceil(WAKEUP_MIN_DELAY_MS / 1000)} seconds in the future.`,
		);
	}
	if (delayMs > WAKEUP_MAX_DELAY_MS) {
		throw new UserError('Wake time cannot be more than 30 days in the future.');
	}
}

function validateReason(rawReason: string): string {
	const reason = rawReason.trim();
	if (!reason) throw new UserError('Wakeup reason must not be empty.');
	if (reason.length > WAKEUP_REASON_MAX_CHARS) {
		throw new UserError(`Wakeup reason must not exceed ${WAKEUP_REASON_MAX_CHARS} characters.`);
	}
	return reason;
}

function validateMetadata(
	metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
	if (metadata === undefined || metadata === null) return null;
	if (typeof metadata !== 'object' || Array.isArray(metadata)) {
		throw new UserError('Wakeup metadata must be a JSON object.');
	}
	let serialized: string;
	try {
		serialized = JSON.stringify(metadata);
	} catch {
		throw new UserError('Wakeup metadata must be JSON-serializable.');
	}
	if (Buffer.byteLength(serialized, 'utf8') > WAKEUP_METADATA_MAX_BYTES) {
		throw new UserError(`Wakeup metadata must not exceed ${WAKEUP_METADATA_MAX_BYTES} bytes.`);
	}
	return metadata;
}

export function formatWakeupTimerMessage(
	timer: Pick<AgentWakeupTimer, 'id' | 'wakeAt' | 'reason' | 'mode'>,
): string {
	const isNew = timer.mode === 'new_session';
	return [
		'<wakeup-timer>',
		isNew
			? 'This new session was started by a scheduled follow-up.'
			: 'Your scheduled follow-up has fired.',
		`${isNew ? 'Objective' : 'Reason'}: ${timer.reason}`,
		`${isNew ? 'Carry out the requested task' : 'Continue your task'} or follow up with the user in plain language without mentioning internal timer IDs or raw UTC timestamps.`,
		'</wakeup-timer>',
	].join('\n');
}

@Service()
export class AgentWakeupTimerService {
	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly timerRepository: AgentWakeupTimerRepository,
		private readonly provisioner: DurableJobProvisioner,
		private readonly owner: AgentSessionScheduledJobOwner,
		private readonly updates: AgentExecutionUpdateBroadcaster,
		private readonly messageQueue: AgentMessageQueueService,
		private readonly agentRepository: AgentRepository,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly userRepository: UserRepository,
		private readonly integrationRegistry: ChatIntegrationRegistry,
		private readonly systemAgents: SystemAgentRegistry,
		private readonly systemAgentExecution: SystemAgentExecutionService,
		private readonly scheduledTaskManager: ScheduledTaskManager,
		private readonly instanceSettings: InstanceSettings,
		private readonly changePublisher?: AgentChangePublisher,
	) {
		this.logger = this.logger.scoped('agents');
	}

	async scheduleWakeup(params: ScheduleWakeupParams): Promise<AgentWakeupTimer> {
		const mode: AgentWakeupTimerMode =
			params.mode ?? (params.threadId ? 'same_session' : 'new_session');
		if (mode === 'same_session' && !params.threadId) {
			throw new UserError('A threadId is required for same_session wakeups.');
		}
		if (params.threadId && (await this.threadRepository.isScheduleTest(params.threadId))) {
			throw new UserError('Wakeup timers are not available inside schedule test sessions.');
		}

		validateWakeAt(params.wakeAt);
		const reason = validateReason(params.reason);
		const metadata = validateMetadata(params.metadata);

		if (params.threadId) {
			const pendingCount = await this.timerRepository.countPendingByThread(params.threadId);
			if (pendingCount >= MAX_PENDING_WAKEUPS_PER_THREAD) {
				throw new UserError(
					`This session already has ${MAX_PENDING_WAKEUPS_PER_THREAD} pending wakeup timers. Cancel one before scheduling another.`,
				);
			}
		}

		const agentPendingCount = await this.timerRepository.countPendingByAgent(params.agentId);
		if (agentPendingCount >= MAX_PENDING_WAKEUPS_PER_AGENT) {
			throw new UserError(
				`This agent already has ${MAX_PENDING_WAKEUPS_PER_AGENT} pending wakeup timers. Cancel one before scheduling another.`,
			);
		}

		const timer = await this.timerRepository.create({
			id: randomUUID(),
			threadId: params.threadId,
			agentId: params.agentId,
			projectId: params.projectId,
			resourceId: params.resourceId,
			principalHash: params.principalHash,
			executionId: params.executionId,
			wakeAt: params.wakeAt,
			reason,
			mode,
			metadata,
		});

		try {
			await this.scheduleExecution(timer);
		} catch (error) {
			await this.timerRepository.cancelById(timer.id, timer.threadId, new Date());
			throw error;
		}

		this.notifyIfThreaded(timer);
		return timer;
	}

	async findByIdForAgent(
		timerId: string,
		projectId: string,
		agentId: string,
	): Promise<AgentWakeupTimer | null> {
		return await this.timerRepository.findByIdForAgent(timerId, projectId, agentId);
	}

	async listWakeups(params: ListWakeupsParams): Promise<AgentWakeupTimer[]> {
		const timers = await this.timerRepository.findByFilter(params);
		if (params.includeHidden) return timers;
		return timers.filter((timer) => timer.metadata?.hidden !== true);
	}

	async listPendingForThread(threadId: string): Promise<AgentWakeupTimer[]> {
		return await this.timerRepository.findPendingByThread(threadId);
	}

	async findPendingThreadIdsByProject(projectId: string): Promise<string[]> {
		return await this.timerRepository.findPendingThreadIdsByProject(projectId);
	}

	async updateWakeup(
		projectId: string,
		agentId: string,
		timerId: string,
		patch: UpdateAgentWakeupTimerInput,
	): Promise<AgentWakeupTimer | null> {
		const validated: UpdateAgentWakeupTimerInput = {};
		if (patch.wakeAt !== undefined) {
			validateWakeAt(patch.wakeAt);
			validated.wakeAt = patch.wakeAt;
		}
		if (patch.reason !== undefined) validated.reason = validateReason(patch.reason);
		if (patch.metadata !== undefined) validated.metadata = validateMetadata(patch.metadata);

		try {
			return await this.withTimerLock(timerId, async () => {
				const previous =
					validated.wakeAt !== undefined
						? await this.timerRepository.findByIdForAgent(timerId, projectId, agentId)
						: null;
				const updated = await this.timerRepository.updatePending(
					timerId,
					projectId,
					agentId,
					validated,
				);
				if (!updated) return null;

				if (validated.wakeAt !== undefined) {
					try {
						await this.scheduleExecution(updated);
					} catch (error) {
						if (previous) {
							await this.timerRepository.updatePending(timerId, projectId, agentId, {
								wakeAt: previous.wakeAt,
							});
						}
						throw error;
					}
				}
				this.notifyIfThreaded(updated);
				return updated;
			});
		} catch (error) {
			if (error instanceof LockAcquisitionTimeoutError) {
				throw new ConflictError('Wakeup timer is currently firing and cannot be updated.');
			}
			throw error;
		}
	}

	async cancelWakeup(timerId: string, threadId: string): Promise<boolean> {
		try {
			return await this.withTimerLock(timerId, async () => {
				const existing = await this.timerRepository.findById(timerId);
				const cancelled = await this.timerRepository.cancelById(timerId, threadId, new Date());
				if (!cancelled) return false;

				await this.cleanupCancelledTimer(
					existing ?? { id: timerId, threadId, agentId: '', projectId: '', executionId: null },
				);
				return true;
			});
		} catch (error) {
			if (error instanceof LockAcquisitionTimeoutError) {
				throw new ConflictError('Wakeup timer is currently firing and cannot be cancelled.');
			}
			throw error;
		}
	}

	async cancelWakeupForAgent(
		projectId: string,
		agentId: string,
		timerId: string,
	): Promise<boolean> {
		try {
			return await this.withTimerLock(timerId, async () => {
				const existing = await this.timerRepository.findByIdForAgent(timerId, projectId, agentId);
				if (!existing) return false;

				const cancelled = await this.timerRepository.cancelByIdForAgent(
					timerId,
					projectId,
					agentId,
					new Date(),
				);
				if (!cancelled) return false;

				await this.cleanupCancelledTimer(existing);
				return true;
			});
		} catch (error) {
			if (error instanceof LockAcquisitionTimeoutError) {
				throw new ConflictError('Wakeup timer is currently firing and cannot be cancelled.');
			}
			throw error;
		}
	}

	async cancelAllForThread(
		threadId: string,
		scope?: { projectId: string; agentId: string },
	): Promise<number> {
		const cancelledIds = await this.timerRepository.cancelAllPendingForThread(threadId, new Date());
		this.scheduledTaskManager.deregisterGroup(wakeupTaskGroup(groupIdForThread(threadId)));
		await this.deprovisionOwnerSafely(this.owner.ref(threadId));
		if (!this.isDurableSchedulerEnabled() && !this.instanceSettings.isLeader && scope) {
			for (const timerId of cancelledIds) {
				this.broadcastWakeupChanged(scope.agentId, timerId, groupIdForThread(threadId));
			}
		}

		if (cancelledIds.length > 0 && scope) {
			this.notifyThreadUpdated(scope.projectId, scope.agentId, threadId, null);
		}
		return cancelledIds.length;
	}

	/**
	 * Cancels pending wakeup timers for an agent (all, or published-only on unpublish),
	 * deregistering in-memory tasks and deprovisioning durable scheduler jobs.
	 */
	async cancelAllForAgent(agentId: string, options?: { publishedOnly?: boolean }): Promise<number> {
		const cancelled = await this.timerRepository.cancelAllPendingForAgent(
			agentId,
			new Date(),
			options,
		);
		const notifiedThreads = new Set<string>();
		for (const timer of cancelled) {
			const groupId = groupIdForTimer(timer);
			this.scheduledTaskManager.deregisterTarget(wakeupTaskGroup(groupId), timer.id);
			await this.deprovisionMemberSafely(timer);
			if (!this.isDurableSchedulerEnabled() && !this.instanceSettings.isLeader) {
				this.broadcastWakeupChanged(agentId, timer.id, groupId);
			}
			if (timer.threadId && !notifiedThreads.has(timer.threadId)) {
				notifiedThreads.add(timer.threadId);
				this.notifyThreadUpdated(timer.projectId, timer.agentId, timer.threadId, timer.executionId);
			}
		}
		if (!options?.publishedOnly) {
			this.scheduledTaskManager.deregisterGroup(wakeupTaskGroup(groupIdForAgent(agentId)));
			await this.deprovisionOwnerSafely(this.owner.standaloneRef(agentId));
		}
		return cancelled.length;
	}

	/**
	 * Clears in-process scheduled tasks and durable scheduler jobs for a thread whose DB
	 * rows were already removed by cascade delete.
	 */
	async cleanupDeletedThread(threadId: string, _knownTimerIds?: string[]): Promise<void> {
		this.scheduledTaskManager.deregisterGroup(wakeupTaskGroup(groupIdForThread(threadId)));
		await this.deprovisionOwnerSafely(this.owner.ref(threadId));
	}

	@OnPubSubEvent('agent-wakeup-changed', { instanceType: 'main' })
	async handleWakeupChanged(payload: PubSubCommandMap['agent-wakeup-changed']): Promise<void> {
		if (this.isDurableSchedulerEnabled() || !this.instanceSettings.isLeader) return;
		const timer = await this.timerRepository.findById(payload.timerId);
		if (!timer || timer.status !== 'pending') {
			this.scheduledTaskManager.deregisterTarget(wakeupTaskGroup(payload.groupId), payload.timerId);
			return;
		}
		if (timer.wakeAt.getTime() <= Date.now()) {
			this.triggerLocalFire(timer);
		} else {
			this.scheduleLocalTimer(timer);
		}
	}

	@OnLeaderTakeover()
	async onLeaderTakeover(): Promise<void> {
		await this.rearmPendingLocalTimers();
	}

	@OnLeaderStepdown()
	@OnShutdown()
	stopAllLocalTimers(): void {
		this.scheduledTaskManager.deregisterGroups(WAKEUP_TIMER_GROUP_TYPE);
	}

	/**
	 * Provisions durable jobs for any existing pending timers on startup so timers
	 * created while the durable scheduler was disabled are not stranded when it turns on.
	 */
	async reconcilePendingDurableTimers(): Promise<void> {
		if (!this.isDurableSchedulerEnabled()) return;
		try {
			const pending = await this.timerRepository.findAllPending();
			for (const timer of pending) {
				await this.scheduleExecution(timer, timer.wakeAt);
			}
		} catch (error) {
			this.logger.warn('Failed to reconcile pending durable wakeup timers at startup', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Re-arms pending DB wakeup timers on the leader after a process restart or
	 * leader takeover when the durable scheduler is disabled.
	 */
	async rearmPendingLocalTimers(): Promise<void> {
		if (this.isDurableSchedulerEnabled() || !this.instanceSettings.isLeader) return;
		try {
			const pending = await this.timerRepository.findAllPending();
			for (const timer of pending) {
				if (timer.wakeAt.getTime() <= Date.now()) {
					this.triggerLocalFire(timer);
				} else {
					this.scheduleLocalTimer(timer);
				}
			}
		} catch (error) {
			this.logger.warn('Failed to re-arm pending fallback wakeup timers at startup', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	async handleScheduledFire(timerId: string): Promise<WakeupFireOutcome> {
		return await this.withTimerLock(timerId, async () => {
			const timer = await this.timerRepository.findById(timerId);
			if (!timer || timer.status !== 'pending') return 'stale';

			this.scheduledTaskManager.deregisterTarget(wakeupTaskGroup(groupIdForTimer(timer)), timer.id);

			const now = new Date();
			if (timer.wakeAt.getTime() > now.getTime()) {
				await this.scheduleExecution(timer, timer.wakeAt);
				return 'duplicate';
			}

			if (timer.threadId !== null) {
				const thread = await this.threadRepository.findOneBy({ id: timer.threadId });
				if (!thread) {
					this.logger.debug('Dropping wakeup timer for deleted thread', {
						timerId: timer.id,
						threadId: timer.threadId,
					});
					await this.timerRepository.cancelById(timer.id, timer.threadId, now);
					return 'stale';
				}
			}

			// Dispatch before marking fired so transient failures remain retryable;
			// orchestrator wakes claim in onAdmitted before the runtime starts.
			let outcome: 'dispatched' | 'claimed' | 'stale';
			try {
				outcome = await this.dispatchWakeTurn(timer, now);
			} catch (error) {
				if (
					error instanceof LockAcquisitionTimeoutError ||
					(error instanceof OperationalError && error.message.includes('deferring wakeup timer'))
				) {
					await this.scheduleExecution(timer, new Date(Date.now() + FALLBACK_BUSY_RETRY_MS));
					return 'duplicate';
				}
				throw error;
			}
			if (outcome === 'stale') {
				await this.timerRepository.cancelById(timer.id, timer.threadId, new Date());
				this.notifyIfThreaded(timer);
				return 'stale';
			}

			if (outcome === 'claimed') {
				this.notifyIfThreaded(timer);
				return 'dispatched';
			}

			const claimed = await this.timerRepository.claimForFire(timer.id, now);
			this.notifyIfThreaded(timer);
			return claimed ? 'dispatched' : 'duplicate';
		});
	}

	private isDurableSchedulerEnabled(): boolean {
		// oxlint-disable-next-line typescript/no-deprecated -- mirrors DurableScheduler activation
		return this.globalConfig.scheduler.enabled;
	}

	private ownerMemberFor(timer: Pick<AgentWakeupTimer, 'id' | 'threadId' | 'agentId'>) {
		return timer.threadId
			? this.owner.member(timer.threadId, timer.id)
			: this.owner.standaloneMember(timer.agentId, timer.id);
	}

	private async scheduleExecution(
		timer: AgentWakeupTimer,
		fireAt: Date = timer.wakeAt,
	): Promise<void> {
		if (this.isDurableSchedulerEnabled()) {
			const payload: AgentWakeupTimerJobPayload = {
				timerId: timer.id,
				threadId: timer.threadId,
				agentId: timer.agentId,
			};
			await this.provisioner.provision({
				owner: this.ownerMemberFor(timer),
				taskType: AGENT_WAKEUP_TIMER_TASK_TYPE,
				payload: { ...payload },
				desired: [
					{
						name: agentWakeupTimerJobName(timer.id),
						schedule: { kind: 'one_off', fireAt },
						firstRunAt: fireAt,
					},
				],
				misfirePolicy: ScheduledJobMisfirePolicy.Coalesce,
			});
			return;
		}

		this.scheduleLocalTimer(timer, fireAt);
	}

	private scheduleLocalTimer(timer: AgentWakeupTimer, fireAt: Date = timer.wakeAt): void {
		const groupId = groupIdForTimer(timer);
		const group = wakeupTaskGroup(groupId);
		this.scheduledTaskManager.deregisterTarget(group, timer.id);
		const registered = this.scheduledTaskManager.registerOnce(group, timer.id, fireAt, () => {
			this.triggerLocalFire(timer);
		});
		if (!registered && !this.instanceSettings.isLeader) {
			this.broadcastWakeupChanged(timer.agentId, timer.id, groupId);
		}
	}

	private broadcastWakeupChanged(agentId: string, timerId: string, groupId: string): void {
		void this.changePublisher?.publish({
			command: 'agent-wakeup-changed',
			payload: { agentId, timerId, groupId },
		});
	}

	private triggerLocalFire(timer: AgentWakeupTimer): void {
		void this.handleScheduledFire(timer.id).catch((error: unknown) => {
			if (
				error instanceof LockAcquisitionTimeoutError ||
				(error instanceof OperationalError && error.message.includes('deferring wakeup timer'))
			) {
				this.scheduleLocalTimer(timer, new Date(Date.now() + FALLBACK_BUSY_RETRY_MS));
				return;
			}
			this.logger.warn('Fallback wakeup timer fire failed', {
				timerId: timer.id,
				threadId: timer.threadId,
				error: error instanceof Error ? error.message : String(error),
			});
		});
	}

	private async cleanupCancelledTimer(
		timer: Pick<AgentWakeupTimer, 'id' | 'threadId' | 'agentId' | 'projectId' | 'executionId'>,
	): Promise<void> {
		const groupId = groupIdForTimer(timer);
		this.scheduledTaskManager.deregisterTarget(wakeupTaskGroup(groupId), timer.id);
		await this.deprovisionMemberSafely(timer);
		if (!this.isDurableSchedulerEnabled() && !this.instanceSettings.isLeader && timer.agentId) {
			this.broadcastWakeupChanged(timer.agentId, timer.id, groupId);
		}
		this.notifyIfThreaded(timer);
	}

	private async deprovisionMemberSafely(
		timer: Pick<AgentWakeupTimer, 'id' | 'threadId' | 'agentId'>,
	): Promise<void> {
		if (!this.isDurableSchedulerEnabled()) return;
		try {
			await this.provisioner.deprovisionOwnerMember(this.ownerMemberFor(timer));
		} catch (error) {
			this.logger.warn('Failed to deprovision wakeup timer job', {
				timerId: timer.id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private async deprovisionOwnerSafely(
		ownerRef: ReturnType<AgentSessionScheduledJobOwner['ref']>,
	): Promise<void> {
		if (!this.isDurableSchedulerEnabled()) return;
		try {
			await this.provisioner.deprovisionOwner(ownerRef);
		} catch (error) {
			this.logger.warn('Failed to deprovision wakeup timer owner jobs', {
				ownerId: ownerRef.ownerId,
				ownerType: ownerRef.ownerType,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private async withTimerLock<T>(timerId: string, fn: () => Promise<T>): Promise<T> {
		const lockService = Container.get(LockService);
		return await lockService.withLease(
			LockNamespace.KNOWN_LOCKS,
			`agent-wakeup-timer:${timerId}`,
			async () => await fn(),
			{ waitTimeoutMs: WAKE_LOCK_WAIT_MS, leaseTtlMs: WAKE_LOCK_TTL_MS },
		);
	}

	private notifyIfThreaded(
		timer: Pick<AgentWakeupTimer, 'projectId' | 'agentId' | 'threadId' | 'executionId'>,
	): void {
		if (timer.threadId && timer.projectId && timer.agentId) {
			this.notifyThreadUpdated(timer.projectId, timer.agentId, timer.threadId, timer.executionId);
		}
	}

	private notifyThreadUpdated(
		projectId: string,
		agentId: string,
		threadId: string,
		executionId: string | null,
	): void {
		this.updates.notify({ projectId, agentId, threadId, executionId: executionId ?? '' });
		this.updates.notifyBackgroundJobsUpdated(agentId, threadId);
	}

	private async dispatchWakeTurn(
		timer: AgentWakeupTimer,
		fireTime: Date,
	): Promise<'dispatched' | 'claimed' | 'stale'> {
		const isNewSession = timer.mode === 'new_session' || timer.threadId === null;
		const targetThreadId = wakeupTargetThreadId(timer);
		const sessionMode = isNewSession ? 'new' : 'existing';
		const message = formatWakeupTimerMessage(timer);
		const messageId = `wakeup-timer:${timer.id}`;

		const systemAgent = this.systemAgents.get(timer.agentId);
		if (systemAgent) {
			const userId = userIdFromSystemChatMemoryResourceId(timer.resourceId);
			const user = userId ? await this.userRepository.findByIdWithRole(userId) : null;
			if (!user || user.disabled) return 'stale';
			let projectId = timer.projectId;
			if (timer.threadId !== null) {
				const thread = await this.threadRepository.findOwnedById(
					systemAgent.agentId,
					user.id,
					timer.threadId,
				);
				if (!thread) return 'stale';
				projectId = thread.projectId;
			}
			if (!(await canUseSystemAgent(systemAgent, user, projectId))) return 'stale';

			if (isNewSession) {
				await this.systemAgentExecution.createThread({
					agentId: systemAgent.agentId,
					user,
					projectId,
					threadId: targetThreadId,
				});
			}
			await this.systemAgentExecution.sendMessage({
				agentId: systemAgent.agentId,
				user,
				threadId: targetThreadId,
				message,
				hidden: !isNewSession,
				messageId,
			});
			return 'dispatched';
		}

		const draftUserId = userIdFromDraftChatMemoryResourceId(timer.resourceId);
		if (draftUserId) {
			const user = await this.assertUserCanExecute(
				draftUserId,
				timer.projectId,
				timer.principalHash,
			);
			if (!user) return 'stale';
			if (!isNewSession) {
				if (!timer.threadId) return 'stale';
				const { AgentExecutionService } = await import('../agent-execution.service.js');
				const { usable, previewChat } = await Container.get(
					AgentExecutionService,
				).classifyExistingDraftThread(timer.threadId, timer.projectId, timer.agentId, draftUserId);
				if (!usable) return 'stale';
				if (!previewChat) {
					const principalHash =
						timer.principalHash && isAgentSandboxPrincipalHash(timer.principalHash)
							? timer.principalHash
							: hashAgentSandboxPrincipal({ type: 'n8n-user', userId: draftUserId });
					return await this.dispatchLockedOrchestratorWake(
						timer,
						targetThreadId,
						message,
						{
							type: 'draft',
							user,
							principalHash,
						},
						sessionMode,
						fireTime,
					);
				}
			}

			await this.messageQueue.enqueue({
				agentId: timer.agentId,
				projectId: timer.projectId,
				threadId: targetThreadId,
				sessionMode,
				source: 'chat',
				payload: {
					kind: 'preview',
					userId: draftUserId,
					resourceId: timer.resourceId,
					message,
					hidden: !isNewSession,
					messageId,
				},
			});
			return 'dispatched';
		}

		const prodUserId = userIdFromProductionChatMemoryResourceId(timer.resourceId);
		if (prodUserId) {
			const user = await this.assertUserCanExecute(
				prodUserId,
				timer.projectId,
				timer.principalHash,
			);
			if (!user) return 'stale';
			await this.messageQueue.enqueue({
				agentId: timer.agentId,
				projectId: timer.projectId,
				threadId: targetThreadId,
				sessionMode,
				source: N8N_CHAT_PRODUCTION_SOURCE,
				payload: {
					kind: 'n8n_chat',
					userId: prodUserId,
					resourceId: timer.resourceId,
					message,
					hidden: !isNewSession,
					messageId,
				},
			});
			return 'dispatched';
		}

		const integrationType = integrationTypeFromMemoryResourceId(timer.resourceId);
		if (
			integrationType &&
			this.integrationRegistry.get(integrationType) &&
			timer.principalHash &&
			isAgentSandboxPrincipalHash(timer.principalHash)
		) {
			return await this.dispatchLockedOrchestratorWake(
				timer,
				targetThreadId,
				message,
				{
					type: 'published',
					integrationType,
					principalHash: timer.principalHash,
				},
				sessionMode,
				fireTime,
			);
		}

		this.logger.warn('Unsupported wakeup timer resourceId; skipping wake dispatch', {
			timerId: timer.id,
			threadId: timer.threadId,
			resourceId: timer.resourceId,
		});
		return 'stale';
	}

	private async dispatchLockedOrchestratorWake(
		timer: AgentWakeupTimer,
		targetThreadId: string,
		message: string,
		identity: ExecuteForWakeConfig['identity'],
		sessionMode: 'new' | 'existing',
		fireTime: Date,
	): Promise<'dispatched' | 'claimed' | 'stale'> {
		const agent = await this.agentRepository.findById(timer.agentId);
		if (!agent) return 'stale';

		const lockService = Container.get(LockService);
		const conversationState = Container.get(AgentConversationStateService);
		const queueRepository = Container.get(AgentMessageQueueRepository);
		const { AgentExecutionOrchestratorService } = await import(
			'../agent-execution-orchestrator.service.js'
		);
		const orchestrator = Container.get(AgentExecutionOrchestratorService);

		let claimedInAdmitted = false;
		let started = false;
		await lockService.withLease(
			LockNamespace.KNOWN_LOCKS,
			`agent-background-wake:${targetThreadId}`,
			async (signal) => {
				const [state, hasQueued] = await Promise.all([
					conversationState.inspect(
						timer.agentId,
						targetThreadId,
						{},
						{ includeBackground: false },
					),
					queueRepository.hasItems(targetThreadId),
				]);
				if (state.running || state.suspendedCheckpoint !== null || hasQueued) {
					throw new OperationalError('Agent session is busy; deferring wakeup timer');
				}
				try {
					await orchestrator.executeForWake({
						agentId: agent.id,
						projectId: agent.projectId,
						message,
						memory: { threadId: targetThreadId, resourceId: timer.resourceId },
						abortSignal: signal,
						identity,
						sessionMode,
						...(timer.threadId && timer.threadId !== targetThreadId
							? { sourceThreadId: timer.threadId }
							: {}),
						onAdmitted: async () => {
							await this.timerRepository.claimForFire(timer.id, fireTime);
							claimedInAdmitted = true;
						},
						onRuntimeStarted: () => {
							started = true;
						},
					});
				} catch (error) {
					// Once admitted or started, retrying would repeat tool side effects.
					if (claimedInAdmitted || started) {
						this.logger.warn('Wakeup timer turn failed after admission; not retrying', {
							timerId: timer.id,
							threadId: targetThreadId,
							error: error instanceof Error ? error.message : String(error),
						});
						return;
					}
					throw error;
				}
			},
			{ waitTimeoutMs: WAKE_LOCK_WAIT_MS, leaseTtlMs: WAKE_LOCK_TTL_MS },
		);

		return claimedInAdmitted ? 'claimed' : 'dispatched';
	}

	private async assertUserCanExecute(
		userId: string,
		projectId: string,
		principalHash: string | null,
	): Promise<User | null> {
		if (principalHash) {
			const expectedHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId });
			if (expectedHash !== principalHash) {
				this.logger.warn('Wakeup timer identity does not match its principal; marking stale', {
					userId,
					projectId,
				});
				return null;
			}
		}

		const user = await this.userRepository.findByIdWithRole(userId);
		if (!user || user.disabled) {
			return null;
		}
		if (!(await userHasScopes(user, ['agent:execute'], false, { projectId }))) {
			return null;
		}
		return user;
	}
}
