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
const FALLBACK_ERROR_RETRY_BASE_MS = 15_000;
const FALLBACK_ERROR_MAX_RETRIES = 5;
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
		firedAt: timer.firedAt?.toISOString() ?? null,
		cancelledAt: timer.cancelledAt?.toISOString() ?? null,
		createdAt: timer.createdAt.toISOString(),
	};
}
const groupIdForTimer = (timer: Pick<AgentWakeupTimer, 'threadId' | 'agentId'>) =>
	timer.threadId ? `thread:${timer.threadId}` : `agent:${timer.agentId}`;
const wakeupTaskGroup = (groupId: string): ScheduledTaskGroup => ({
	type: WAKEUP_TIMER_GROUP_TYPE,
	id: groupId,
});
const isBusyWakeError = (error: unknown) =>
	error instanceof LockAcquisitionTimeoutError ||
	(error instanceof OperationalError && error.message.includes('deferring wakeup timer'));
function validateWakeAt(wakeAt: Date): void {
	const wakeMs = wakeAt.getTime();
	if (!Number.isFinite(wakeMs)) throw new UserError('Wake time must be a valid timestamp.');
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

		if (
			params.threadId &&
			(await this.timerRepository.countPendingByThread(params.threadId)) >=
				MAX_PENDING_WAKEUPS_PER_THREAD
		) {
			throw new UserError(
				`This session already has ${MAX_PENDING_WAKEUPS_PER_THREAD} pending wakeup timers. Cancel one before scheduling another.`,
			);
		}
		if (
			(await this.timerRepository.countPendingByAgent(params.agentId)) >=
			MAX_PENDING_WAKEUPS_PER_AGENT
		) {
			throw new UserError(
				`This agent already has ${MAX_PENDING_WAKEUPS_PER_AGENT} pending wakeup timers. Cancel one before scheduling another.`,
			);
		}

		const timer = await this.timerRepository.create({
			id: randomUUID(),
			...params,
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

	async findByIdForAgent(timerId: string, projectId: string, agentId: string) {
		return await this.timerRepository.findByIdForAgent(timerId, projectId, agentId);
	}

	async listWakeups(params: ListWakeupsParams): Promise<AgentWakeupTimer[]> {
		const timers = await this.timerRepository.findByFilter(params);
		return params.includeHidden ? timers : timers.filter((t) => t.metadata?.hidden !== true);
	}

	async listPendingForThread(threadId: string) {
		return await this.timerRepository.findPendingByThread(threadId);
	}

	async findPendingThreadIdsByProject(projectId: string) {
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

		return await this.withTimerLockOrConflict(timerId, 'updated', async () => {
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
	}

	async cancelWakeup(timerId: string, threadId: string): Promise<boolean> {
		return await this.withTimerLockOrConflict(timerId, 'cancelled', async () => {
			const existing = await this.timerRepository.findById(timerId);
			if (!(await this.timerRepository.cancelById(timerId, threadId, new Date()))) return false;
			await this.cleanupCancelledTimer(
				existing ?? { id: timerId, threadId, agentId: '', projectId: '', executionId: null },
			);
			return true;
		});
	}

	async cancelWakeupForAgent(
		projectId: string,
		agentId: string,
		timerId: string,
	): Promise<boolean> {
		return await this.withTimerLockOrConflict(timerId, 'cancelled', async () => {
			const existing = await this.timerRepository.findByIdForAgent(timerId, projectId, agentId);
			if (
				!existing ||
				!(await this.timerRepository.cancelByIdForAgent(timerId, projectId, agentId, new Date()))
			) {
				return false;
			}
			await this.cleanupCancelledTimer(existing);
			return true;
		});
	}

	async cancelAllForThread(
		threadId: string,
		scope?: { projectId: string; agentId: string },
	): Promise<number> {
		const pending = await this.timerRepository.findPendingByThread(threadId);
		const { cancelledCount, hadConflict } = await this.cancelPendingWithLock(pending);
		if (!hadConflict) {
			this.scheduledTaskManager.deregisterGroup(wakeupTaskGroup(`thread:${threadId}`));
			await this.deprovisionOwnerSafely(this.owner.ref(threadId));
		}
		if (cancelledCount > 0 && scope) {
			this.notifyIfThreaded({ ...scope, threadId, executionId: null });
		}
		if (hadConflict) {
			throw new ConflictError('Wakeup timer is currently firing and cannot be cancelled.');
		}
		return cancelledCount;
	}

	async cancelAllForAgent(agentId: string, options?: { publishedOnly?: boolean }): Promise<number> {
		const pending = await this.timerRepository.findPendingByAgent(agentId, options);
		const notifiedThreads = new Set<string>();
		const { cancelledCount, hadConflict } = await this.cancelPendingWithLock(pending, (timer) => {
			if (timer.threadId && !notifiedThreads.has(timer.threadId)) {
				notifiedThreads.add(timer.threadId);
				this.notifyIfThreaded(timer);
			}
		});
		if (!hadConflict && !options?.publishedOnly) {
			this.scheduledTaskManager.deregisterGroup(wakeupTaskGroup(`agent:${agentId}`));
			await this.deprovisionOwnerSafely(this.owner.standaloneRef(agentId));
		}
		if (hadConflict) {
			throw new ConflictError('Wakeup timer is currently firing and cannot be cancelled.');
		}
		return cancelledCount;
	}

	private async cancelPendingWithLock<
		T extends Pick<AgentWakeupTimer, 'id' | 'threadId' | 'agentId' | 'projectId' | 'executionId'>,
	>(
		timers: T[],
		onCancelled?: (timer: T) => void,
	): Promise<{ cancelledCount: number; hadConflict: boolean }> {
		let cancelledCount = 0;
		let hadConflict = false;
		for (const timer of timers) {
			try {
				const ok = await this.withTimerLock(timer.id, async () => {
					if (!(await this.timerRepository.cancelById(timer.id, timer.threadId, new Date()))) {
						return false;
					}
					await this.cleanupCancelledTimer(timer, { skipNotify: true });
					return true;
				});
				if (ok) {
					cancelledCount += 1;
					onCancelled?.(timer);
				}
			} catch (error) {
				if (error instanceof LockAcquisitionTimeoutError) {
					hadConflict = true;
					continue;
				}
				throw error;
			}
		}
		return { cancelledCount, hadConflict };
	}

	async cleanupDeletedThread(threadId: string, _knownTimerIds?: string[]): Promise<void> {
		this.scheduledTaskManager.deregisterGroup(wakeupTaskGroup(`thread:${threadId}`));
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

	async reconcilePendingDurableTimers(): Promise<void> {
		await this.runDurableOp('reconcile pending durable wakeup timers at startup', {}, async () => {
			for (const timer of await this.timerRepository.findAllPending()) {
				const fireAt = new Date(Math.max(timer.wakeAt.getTime(), Date.now() + 1_000));
				await this.scheduleExecution(timer, fireAt);
			}
		});
	}

	async rearmPendingLocalTimers(): Promise<void> {
		if (this.isDurableSchedulerEnabled() || !this.instanceSettings.isLeader) return;
		try {
			for (const timer of await this.timerRepository.findAllPending()) {
				if (timer.wakeAt.getTime() <= Date.now()) this.triggerLocalFire(timer);
				else this.scheduleLocalTimer(timer);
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
				const nextFireAt = this.isDurableSchedulerEnabled()
					? new Date(Math.max(timer.wakeAt.getTime() + 1_000, now.getTime() + 1_000))
					: timer.wakeAt;
				await this.scheduleExecution(timer, nextFireAt);
				return 'duplicate';
			}

			if (
				timer.threadId !== null &&
				!(await this.threadRepository.findOneBy({ id: timer.threadId }))
			) {
				await this.timerRepository.cancelById(timer.id, timer.threadId, now);
				return 'stale';
			}

			let outcome: 'dispatched' | 'claimed' | 'stale';
			try {
				outcome = await this.dispatchWakeTurn(timer, now);
			} catch (error) {
				if (isBusyWakeError(error)) {
					await this.scheduleExecution(timer, new Date(Date.now() + FALLBACK_BUSY_RETRY_MS));
					return 'duplicate';
				}
				throw error;
			}
			const result: WakeupFireOutcome =
				outcome === 'stale'
					? (await this.timerRepository.cancelById(timer.id, timer.threadId, new Date()), 'stale')
					: outcome === 'claimed'
						? 'dispatched'
						: (await this.timerRepository.claimForFire(timer.id, now))
							? 'dispatched'
							: 'duplicate';
			this.notifyIfThreaded(timer);
			return result;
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
		if (!this.isDurableSchedulerEnabled()) {
			this.scheduleLocalTimer(timer, fireAt);
			return;
		}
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
	}

	private scheduleLocalTimer(
		timer: AgentWakeupTimer,
		fireAt: Date = timer.wakeAt,
		attempt = 0,
	): void {
		const groupId = groupIdForTimer(timer);
		const group = wakeupTaskGroup(groupId);
		this.scheduledTaskManager.deregisterTarget(group, timer.id);
		const registered = this.scheduledTaskManager.registerOnce(group, timer.id, fireAt, () => {
			this.triggerLocalFire(timer, attempt);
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

	private triggerLocalFire(timer: AgentWakeupTimer, attempt = 0): void {
		void this.handleScheduledFire(timer.id).catch((error: unknown) => {
			if (isBusyWakeError(error)) {
				this.scheduleLocalTimer(timer, new Date(Date.now() + FALLBACK_BUSY_RETRY_MS), attempt);
				return;
			}
			const message = error instanceof Error ? error.message : String(error);
			if (attempt < FALLBACK_ERROR_MAX_RETRIES) {
				const nextAttempt = attempt + 1;
				const retryDelayMs = FALLBACK_ERROR_RETRY_BASE_MS * 2 ** attempt;
				this.logger.warn('Fallback wakeup timer fire failed; scheduling retry', {
					timerId: timer.id,
					threadId: timer.threadId,
					attempt: nextAttempt,
					maxRetries: FALLBACK_ERROR_MAX_RETRIES,
					retryDelayMs,
					error: message,
				});
				this.scheduleLocalTimer(timer, new Date(Date.now() + retryDelayMs), nextAttempt);
				return;
			}
			this.logger.warn('Fallback wakeup timer fire failed; retry limit reached', {
				timerId: timer.id,
				threadId: timer.threadId,
				attempts: attempt,
				error: message,
			});
		});
	}

	private async cleanupCancelledTimer(
		timer: Pick<AgentWakeupTimer, 'id' | 'threadId' | 'agentId' | 'projectId' | 'executionId'>,
		options?: { skipNotify?: boolean },
	): Promise<void> {
		const groupId = groupIdForTimer(timer);
		this.scheduledTaskManager.deregisterTarget(wakeupTaskGroup(groupId), timer.id);
		await this.runDurableOp('deprovision wakeup timer job', { timerId: timer.id }, async () => {
			await this.provisioner.deprovisionOwnerMember(this.ownerMemberFor(timer));
		});
		if (!this.isDurableSchedulerEnabled() && !this.instanceSettings.isLeader && timer.agentId) {
			this.broadcastWakeupChanged(timer.agentId, timer.id, groupId);
		}
		if (!options?.skipNotify) this.notifyIfThreaded(timer);
	}

	private async withTimerLockOrConflict<T>(
		timerId: string,
		action: 'updated' | 'cancelled',
		fn: () => Promise<T>,
	): Promise<T> {
		try {
			return await this.withTimerLock(timerId, fn);
		} catch (error) {
			if (error instanceof LockAcquisitionTimeoutError) {
				throw new ConflictError(`Wakeup timer is currently firing and cannot be ${action}.`);
			}
			throw error;
		}
	}

	private async deprovisionOwnerSafely(
		ownerRef: ReturnType<AgentSessionScheduledJobOwner['ref']>,
	): Promise<void> {
		await this.runDurableOp(
			'deprovision wakeup timer owner jobs',
			{ ownerId: ownerRef.ownerId, ownerType: ownerRef.ownerType },
			async () => {
				await this.provisioner.deprovisionOwner(ownerRef);
			},
		);
	}

	private async runDurableOp(
		label: string,
		meta: Record<string, unknown>,
		fn: () => Promise<void>,
	): Promise<void> {
		if (!this.isDurableSchedulerEnabled()) return;
		try {
			await fn();
		} catch (error) {
			this.logger.warn(`Failed to ${label}`, {
				...meta,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private async withTimerLock<T>(timerId: string, fn: () => Promise<T>): Promise<T> {
		return await Container.get(LockService).withLease(
			LockNamespace.KNOWN_LOCKS,
			`agent-wakeup-timer:${timerId}`,
			fn,
			{ waitTimeoutMs: WAKE_LOCK_WAIT_MS, leaseTtlMs: WAKE_LOCK_TTL_MS },
		);
	}

	private notifyIfThreaded(
		timer: Pick<AgentWakeupTimer, 'projectId' | 'agentId' | 'threadId' | 'executionId'>,
	): void {
		if (!timer.threadId || !timer.projectId || !timer.agentId) return;
		this.updates.notify({
			projectId: timer.projectId,
			agentId: timer.agentId,
			threadId: timer.threadId,
			executionId: timer.executionId ?? '',
		});
		this.updates.notifyBackgroundJobsUpdated(timer.agentId, timer.threadId);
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
			const thread =
				timer.threadId !== null
					? await this.threadRepository.findOwnedById(systemAgent.agentId, user.id, timer.threadId)
					: null;
			if (timer.threadId !== null && !thread) return 'stale';
			const projectId = thread?.projectId ?? timer.projectId;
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
		const prodUserId = draftUserId
			? null
			: userIdFromProductionChatMemoryResourceId(timer.resourceId);
		const chatUserId = draftUserId ?? prodUserId;
		if (chatUserId) {
			const user = await this.assertUserCanExecute(
				chatUserId,
				timer.projectId,
				timer.principalHash,
			);
			if (!user) return 'stale';
			if (draftUserId && !isNewSession) {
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
						{ type: 'draft', user, principalHash },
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
				source: draftUserId ? 'chat' : N8N_CHAT_PRODUCTION_SOURCE,
				payload: {
					kind: draftUserId ? 'preview' : 'n8n_chat',
					userId: chatUserId,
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

		const { AgentExecutionOrchestratorService } = await import(
			'../agent-execution-orchestrator.service.js'
		);
		let claimedInAdmitted = false;
		let started = false;
		await Container.get(LockService).withLease(
			LockNamespace.KNOWN_LOCKS,
			`agent-background-wake:${targetThreadId}`,
			async (signal) => {
				const [state, hasQueued] = await Promise.all([
					Container.get(AgentConversationStateService).inspect(
						timer.agentId,
						targetThreadId,
						{},
						{ includeBackground: false },
					),
					Container.get(AgentMessageQueueRepository).hasItems(targetThreadId),
				]);
				if (state.running || state.suspendedCheckpoint !== null || hasQueued) {
					throw new OperationalError('Agent session is busy; deferring wakeup timer');
				}
				try {
					await Container.get(AgentExecutionOrchestratorService).executeForWake({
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
					if (started) {
						this.logger.warn('Wakeup timer turn failed after runtime started; not retrying', {
							timerId: timer.id,
							threadId: targetThreadId,
							error: error instanceof Error ? error.message : String(error),
						});
						return;
					}
					if (claimedInAdmitted) {
						await this.timerRepository.releaseFireClaim(timer.id);
						claimedInAdmitted = false;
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
		if (
			principalHash &&
			hashAgentSandboxPrincipal({ type: 'n8n-user', userId }) !== principalHash
		) {
			this.logger.warn('Wakeup timer identity does not match its principal; marking stale', {
				userId,
				projectId,
			});
			return null;
		}
		const user = await this.userRepository.findByIdWithRole(userId);
		if (!user || user.disabled) return null;
		return (await userHasScopes(user, ['agent:execute'], false, { projectId })) ? user : null;
	}
}
