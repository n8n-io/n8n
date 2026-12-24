import type { ContextCueEntry } from '@n8n/agents';
import { N8N_CHAT_INTEGRATION_TYPE } from '@n8n/api-types';
import { LockNamespace, LockService, Logger } from '@n8n/backend-common';
import { UserRepository } from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { userHasScopes } from '@/permissions.ee/check-access';
import { Publisher } from '@n8n/backend-services';

import { AgentConversationStateService } from '../agent-conversation-state.service';
import { AgentExecutionRecordingError } from '../agent-execution-recording.error';
import { AgentPlanService } from '../agent-plan.service';
import { planLeaves } from '../plans/agent-plan-state';
import { isFinal as isFinalPlanStatus } from '../plans/agent-plan.validation';
import {
	AgentExecutionOrchestratorService,
	type ExecuteForWakeConfig,
} from '../agent-execution-orchestrator.service';
import { hashAgentSandboxPrincipal, isAgentSandboxPrincipalHash } from '../agent-sandbox-principal';
import { AgentBackgroundJobService } from './agent-background-job.service';
import {
	AGENT_BACKGROUND_UPDATES_CLOSE_TAG,
	AGENT_BACKGROUND_UPDATES_OPEN_TAG,
	backgroundJobSignalOf,
	formatWakeMessage,
} from './background-job-messages';
import type { ProjectAgent } from '../entities/agent.entity';
import type { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import { ChatIntegrationRegistry } from '../integrations/agent-chat-integration';
import { AgentBackgroundJobRepository } from '../repositories/agent-background-job.repository';
import { AgentClusterService } from '../agent-cluster.service';
import { AgentTurnDispatcher } from '../queue/agent-turn-dispatcher.service';
import { AgentTurnHandlers } from '../queue/agent-turn-handlers.service';
import { AgentTurnPlacement } from '../queue/agent-turn-placement.service';
import { AgentRepository } from '../repositories/agent.repository';
import { canUseSystemAgent } from '../system-agents/system-agent-access';
import { SystemAgentExecutionService } from '../system-agents/system-agent-execution.service';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';
import {
	integrationTypeFromMemoryResourceId,
	userIdFromDraftChatMemoryResourceId,
	userIdFromProductionChatMemoryResourceId,
	userIdFromSystemChatMemoryResourceId,
} from '../utils/agent-memory-scope';

export const WAKE_DEBOUNCE_MS = 5_000;
export const MAX_CONSECUTIVE_FAILED_WAKES = 3;

const WAKE_LOCK_WAIT_MS = 250;
const WAKE_LOCK_TTL_MS = 30_000;
const HINT_TITLE_MAX_CHARS = 80;

type FailureState = { generation: string; count: number };

@Service()
export class AgentWakeService {
	private readonly timers = new Map<string, NodeJS.Timeout>();

	/** Debounced wakes that only this process knows of. See `scheduleLocal`. */
	private readonly forwardToLeader = new Set<string>();

	private readonly failures = new Map<string, FailureState>();

	/** Threads with an active wake in this process. */
	private readonly activeWakes = new Set<string>();

	constructor(
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly jobRepository: AgentBackgroundJobRepository,
		private readonly conversationState: AgentConversationStateService,
		private readonly agentRepository: AgentRepository,
		private readonly userRepository: UserRepository,
		private readonly integrationRegistry: ChatIntegrationRegistry,
		private readonly orchestrator: AgentExecutionOrchestratorService,
		private readonly lockService: LockService,
		private readonly publisher: Publisher,
		private readonly instanceSettings: InstanceSettings,
		private readonly logger: Logger,
		private readonly backgroundJobService: AgentBackgroundJobService,
		private readonly planService: AgentPlanService,
		private readonly systemAgents: SystemAgentRegistry,
		private readonly systemAgentExecution: SystemAgentExecutionService,
		private readonly cluster: AgentClusterService,
		private readonly placement: AgentTurnPlacement,
		private readonly dispatcher: AgentTurnDispatcher,
		handlers: AgentTurnHandlers,
	) {
		this.logger = this.logger.scoped('agents');
		handlers.handle('wake', {
			mode: 'detached',
			run: async ({ threadId }) => await this.attemptWake(threadId),
		});
	}

	async requestWake(threadId: string): Promise<void> {
		if (await this.threadRepository.isScheduleTest(threadId)) return;

		if (this.instanceSettings.isWorker) {
			await this.publisher.publishCommand({
				command: 'wake-agent-background-job',
				payload: { threadId },
			});
			return;
		}
		this.scheduleLocal(threadId);
	}

	@OnPubSubEvent('wake-agent-background-job', { instanceType: 'main' })
	handleWakeRelay({ threadId }: { threadId: string }): void {
		// Every main got this command, the leader too, so no main forwards it again.
		this.scheduleLocal(threadId, { forwardToLeader: false });
	}

	async drainUnconsumed(): Promise<void> {
		const threadIds = await this.jobRepository.findThreadsWithUnconsumedMail({});

		// The sweep runs on the leader too, so a follower does not forward these wakes.
		for (const threadId of threadIds) this.scheduleLocal(threadId, { forwardToLeader: false });
	}

	isWakeActive(threadId: string): boolean {
		return this.activeWakes.has(threadId);
	}

	/**
	 * Run a wake that another caller drives, such as the eval harness. Like a
	 * production wake, it gets no background-update cues for the results it delivers.
	 */
	async runAsActiveWake<T>(threadId: string, run: () => Promise<T>): Promise<T> {
		this.activeWakes.add(threadId);
		try {
			return await run();
		} finally {
			this.activeWakes.delete(threadId);
		}
	}

	async onParentTurnFinished(threadId: string): Promise<void> {
		this.failures.delete(threadId);
		const pending = await this.jobRepository.findWakeableUnconsumed(threadId, {});
		if (
			pending.length === 0 &&
			(await this.jobRepository.findUnconsumedSettledApprovals({ threadId }, {})).length === 0
		)
			return;
		await this.requestWake(threadId);
	}

	/**
	 * Return append-only context cues about pending job results or active stop
	 * requests for the current memory resource. Authors who share a thread see
	 * only their own jobs. Wake runs already receive these results as input and
	 * need no cue.
	 */
	async getBackgroundUpdateCues(
		threadId: string,
		resourceId: string,
		sentCueIds: ReadonlySet<string> = new Set(),
	): Promise<ContextCueEntry[]> {
		if (this.activeWakes.has(threadId)) return [];

		const [pending, stopIds] = await Promise.all([
			this.jobRepository.findWakeableUnconsumed(threadId, {}),
			this.jobRepository.findRequestedStopIds(threadId, resourceId, {}),
		]);
		const unseenJobs = pending.filter(
			(job) =>
				job.parentResourceId === resourceId &&
				job.status !== 'suspended' &&
				!job.pauseRequestId &&
				!job.wakeAttemptId &&
				!sentCueIds.has(settledJobCueId(job)),
		);
		const stopCueId = stopIds.length > 0 ? `background-updates:stop:${stopIds.join(',')}` : null;
		const includeStopCue = stopCueId !== null && !sentCueIds.has(stopCueId);
		if (unseenJobs.length === 0 && !includeStopCue) return [];

		const cues: ContextCueEntry[] = [];

		for (const [index, job] of unseenJobs.entries()) {
			// Remove tag characters so titles cannot close the surrounding tag.
			// Quote titles to distinguish them from instructions.
			const title = job.title.replace(/[<>]/g, '').slice(0, HINT_TITLE_MAX_CHARS);
			const checkInstruction =
				index === unseenJobs.length - 1
					? ' Call background_jobs with action "check" once before you finish this turn, only if you have not already checked in this turn. Collect all relevant jobs in that call.'
					: '';
			cues.push({
				id: settledJobCueId(job),
				content: `${AGENT_BACKGROUND_UPDATES_OPEN_TAG}Background job settled: ${JSON.stringify(title)} (${job.status}).${checkInstruction}${AGENT_BACKGROUND_UPDATES_CLOSE_TAG}`,
			});
		}

		if (includeStopCue) {
			cues.push({
				id: stopCueId,
				content: `${AGENT_BACKGROUND_UPDATES_OPEN_TAG}The user requested a stop for background tasks. Sub-agents pause at their checkpoints. Workflows stop through execution cancellation. One combined report follows when the selected tasks are inactive. Do not replace or resume these tasks automatically. First call background_jobs with action "resume" when the latest user message explicitly asks to continue. If that message arrived before the report, ask the user to wait and retry. Cancelled workflows need new calls through their normal tools. Check conversation history and current jobs before repeating a workflow call.${AGENT_BACKGROUND_UPDATES_CLOSE_TAG}`,
			});
		}

		return cues;
	}

	/**
	 * Ask for a follow-up wake for results that arrived during a delivery or belong
	 * to another author. A worker sends the request to the mains so it enters the
	 * worker queue instead of running outside the worker concurrency limit.
	 */
	private async requestFollowUpWake(threadId: string): Promise<void> {
		try {
			await this.requestWake(threadId);
		} catch (error) {
			// The interrupted-execution sweep still finds any remaining results later.
			this.logger.warn('Failed to request a follow-up background job wake', { threadId, error });
		}
	}

	/**
	 * Debounce a wake of the thread in this process. `forwardToLeader` is for a
	 * wake that only this process knows of: a follower main that leaves it to
	 * the leader sends it there.
	 */
	private scheduleLocal(threadId: string, { forwardToLeader = true } = {}): void {
		if (forwardToLeader) this.forwardToLeader.add(threadId);
		if (this.timers.has(threadId)) return;
		const timer = setTimeout(() => {
			this.timers.delete(threadId);
			const forward = this.forwardToLeader.delete(threadId);
			void this.startWake(threadId, forward);
		}, WAKE_DEBOUNCE_MS);
		timer.unref();
		this.timers.set(threadId, timer);
	}

	/**
	 * In agent queue mode, the leader sends the wake to an agent worker. Other
	 * mains leave it to the leader while a worker is up: they forward a wake
	 * that only they know of, and drop one that every main got. The wake lease
	 * and the claim on the results still block a second wake when two
	 * processes try. n8n never rejects a wake: in this process it waits until
	 * there is room.
	 */
	private async startWake(threadId: string, forwardToLeader: boolean): Promise<void> {
		const workerCapable = await this.workerCapable(threadId);
		if (workerCapable && !this.cluster.isLeader && (await this.dispatcher.goesToWorker())) {
			if (forwardToLeader) await this.forwardWakeToLeader(threadId);
			return;
		}
		await this.dispatcher
			.detached({ kind: 'wake', threadId }, { workerCapable })
			.catch((error: unknown) => {
				this.logger.warn('Failed to start a background job wake', { threadId, error });
			});
	}

	/**
	 * Send the wake to the mains, so the leader dispatches it. A process does
	 * not get its own commands, and other followers do not forward it again.
	 */
	private async forwardWakeToLeader(threadId: string): Promise<void> {
		try {
			await this.publisher.publishCommand({
				command: 'wake-agent-background-job',
				payload: { threadId },
			});
		} catch (error) {
			// The interrupted-execution sweep still finds the results later.
			this.logger.warn('Failed to send a background job wake to the leader', { threadId, error });
		}
	}

	/** Whether an agent worker can deliver the next wake of this thread. */
	private async workerCapable(threadId: string): Promise<boolean> {
		if (!this.placement.dispatchEnabled) return false;
		try {
			// Discord and WhatsApp replies need the connection of a main.
			return await this.canWakeOnWorker(threadId);
		} catch (error) {
			this.logger.warn('Failed to check whether an agent worker can take a wake', {
				threadId,
				error,
			});
			return false;
		}
	}

	/** Whether a worker can deliver the next wake of this thread. */
	private async canWakeOnWorker(threadId: string): Promise<boolean> {
		const [first] = await this.jobRepository.findWakeableUnconsumed(threadId, {});
		if (!first) return false;
		// System agents (the n8n Assistant) only exist on mains.
		if (this.systemAgents.get(first.parentAgentId)) return false;
		const integrationType = integrationTypeFromMemoryResourceId(first.parentResourceId);
		return (
			!integrationType ||
			integrationType === N8N_CHAT_INTEGRATION_TYPE ||
			this.placement.isWorkerKind('integration', integrationType)
		);
	}

	async attemptWake(threadId: string): Promise<void> {
		try {
			await this.lockService.withLease(
				LockNamespace.KNOWN_LOCKS,
				`agent-background-wake:${threadId}`,
				async (signal) => await this.deliverInsideLease(threadId, signal),
				{ waitTimeoutMs: WAKE_LOCK_WAIT_MS, leaseTtlMs: WAKE_LOCK_TTL_MS },
			);
		} catch (error) {
			this.logger.warn('Failed to acquire the background job wake lease', { threadId, error });
		}
	}

	private async deliverInsideLease(threadId: string, signal: AbortSignal): Promise<void> {
		const pendingStops = await this.threadRepository.findPendingStopReports(threadId);

		// The Stop report describes the state that Stop left. Wakes on its thread run after it.
		if (pendingStops.some((stop) => stop.threadId === threadId)) return;

		// A decision can settle before its originating turn releases the thread.
		await this.backgroundJobService.reconcileSettledApprovals({ threadId, signal });

		// The report delivers the results of captured jobs. Late results wake as usual.
		const owned = new Set(pendingStops.map((stop) => stop.pause.id));
		let pending = await this.jobRepository.findWakeableUnconsumed(threadId, {});

		pending = pending.filter((job) => !job.pauseRequestId || !owned.has(job.pauseRequestId));
		const stopped = pending.filter((job) => job.pauseRequestId);

		if (stopped.length > 0) {
			// A worker can stop after settlement and before it replaces older checkpoints.
			for (const job of stopped) await this.backgroundJobService.retainLatestStopGroup(job);

			pending = (await this.jobRepository.findWakeableUnconsumed(threadId, {})).filter(
				(job) => !job.pauseRequestId || !owned.has(job.pauseRequestId),
			);
		}

		// A started wake already received these results. Finish its consumption update.
		const received = pending.filter((job) => job.wakeAttemptId);
		if (received.length > 0) {
			if (!(await this.consumeReceived(threadId, received))) return;
			pending = pending.filter((job) => !job.wakeAttemptId);
		}

		for (const job of pending.filter(
			(item) => item.status === 'suspended' && !item.pauseRequestId,
		)) {
			if (signal.aborted) return;
			await this.deliverApproval(job, signal);
		}
		const settled = pending.filter((job) => job.status !== 'suspended');
		const first = settled[0];
		if (!first || signal.aborted) return;

		// Each wake delivers results for one author. The oldest pending job determines
		// the wake identity. Results for other authors stay pending for the next wake.
		const jobs = settled.filter(
			(job) =>
				this.hasSameParentIdentity(job, first) &&
				(job.pauseRequestId ?? null) === (first.pauseRequestId ?? null),
		);
		const generation = jobs
			.map((job) => `${job.id}:${job.status}:${job.updatedAt.toISOString()}`)
			.sort()
			.join(':');
		const failure = this.failures.get(threadId);
		if (failure?.generation === generation && failure.count >= MAX_CONSECUTIVE_FAILED_WAKES) {
			return;
		}

		const systemAgent = this.systemAgents.get(first.parentAgentId);
		if (systemAgent) {
			try {
				await this.deliverToSystemAgent(systemAgent, jobs, threadId);
				this.failures.delete(threadId);
			} catch {
				this.recordFailure(threadId, generation);
			}
			return;
		}

		const ids = jobs.map((job) => job.id);
		// The claim persists before the agent starts, so recovery on any main can tell
		// that the agent received these results, also after a restart.
		const wakeAttemptId = randomUUID();
		let ran = false;
		let started = false;
		try {
			const { agent, identity } = await this.resolveWakeTarget(first);
			const { running, suspendedCheckpoint } = await this.conversationState.inspect(
				first.parentAgentId,
				threadId,
				{},
				{ includeBackground: false },
			);
			if (running || suspendedCheckpoint !== null) return;
			await this.runWake(agent, identity, jobs, threadId, first.parentResourceId, signal, {
				onAdmitted: async () =>
					await this.jobRepository.claimForWake(threadId, ids, wakeAttemptId, {}),
				onRuntimeStarted: () => {
					started = true;
				},
			});
			ran = true;

			if (signal.aborted) return;
			await this.backgroundJobService.markMailConsumed(
				threadId,
				ids,
				Boolean(first.pauseRequestId),
			);
			this.failures.delete(threadId);

			// Check for results that arrived during this reply; an empty queue stops further checks.
			await this.requestFollowUpWake(threadId);
		} catch (error) {
			if (signal.aborted) {
				// The agent did not run. Release the claim so a later wake delivers these results.
				if (!started) await this.releaseClaim(threadId, wakeAttemptId);
				return;
			}
			if (ran || isStartedRecordingFailure(error)) {
				// The agent ran. Another run would repeat its tool actions.
				await this.consumeReceived(threadId, jobs);
				return;
			}
			// Ordinary failures retry. Release the claim so the next wake can select these results.
			await this.releaseClaim(threadId, wakeAttemptId);
			// Keep provider and tool error details in the execution record.
			// Log only that the wake failed.
			this.recordFailure(threadId, generation);
		}
	}

	/**
	 * Queues the results as a hidden message on the thread of a system agent.
	 * The message queue starts the turn, also when a turn runs now.
	 */
	private async deliverToSystemAgent(
		provider: SystemAgentProvider,
		jobs: AgentBackgroundJob[],
		threadId: string,
	): Promise<void> {
		const first = jobs[0];
		const ids = jobs.map((job) => job.id);
		const chat = await this.findSystemAgentChat(provider, first.parentResourceId, threadId);

		if (chat) {
			const { user, thread } = chat;
			const message = provider.formatBackgroundJobsMessage
				? await provider.formatBackgroundJobsMessage({ user, thread, jobs })
				: formatWakeMessage(jobs);
			if (message !== undefined) {
				await this.systemAgentExecution.sendMessage({
					agentId: provider.agentId,
					user,
					threadId,
					message,
					hidden: true,
					// The queue refuses a second message for the same results.
					messageId: `background-jobs:${ids.toSorted().join(',')}`,
					backgroundJobSignal: backgroundJobSignalOf(jobs),
				});
			}
		}
		// The results of a user who can no longer use the thread are dropped: nobody can read them.
		await this.backgroundJobService.markMailConsumed(threadId, ids, Boolean(first.pauseRequestId));
		try {
			provider.onBackgroundJobsConsumed?.({ jobs });
		} catch (error) {
			this.logger.warn('Failed to run the consumed hook of the system agent', { threadId, error });
		}
	}

	/** The user and the thread of a system agent's chat, when the user can still use it. */
	private async findSystemAgentChat(
		provider: SystemAgentProvider,
		resourceId: string,
		threadId: string,
	) {
		const userId = userIdFromSystemChatMemoryResourceId(resourceId);
		const user = userId ? await this.userRepository.findByIdWithRole(userId) : null;
		if (!user || user.disabled) return undefined;
		const thread = await this.threadRepository.findOwnedById(provider.agentId, user.id, threadId);
		if (!thread || !(await canUseSystemAgent(provider, user, thread.projectId))) return undefined;
		return { user, thread };
	}

	private async releaseClaim(threadId: string, wakeAttemptId: string): Promise<void> {
		try {
			await this.jobRepository.releaseWakeClaim(threadId, wakeAttemptId, {});
		} catch (error) {
			// Recovery then treats the results as received. No replay is safer than a lost retry.
			this.logger.warn('Failed to release background job results after a failed wake', {
				threadId,
				error,
			});
		}
	}

	/** Mark results consumed that a started wake received. Recovery retries on failure. */
	private async consumeReceived(threadId: string, jobs: AgentBackgroundJob[]): Promise<boolean> {
		try {
			await this.backgroundJobService.markMailConsumed(
				threadId,
				jobs.map((job) => job.id),
				true,
			);
			return true;
		} catch (error) {
			this.logger.warn('Failed to mark background job results consumed after a wake', {
				threadId,
				error,
			});
			return false;
		}
	}

	private async deliverApproval(job: AgentBackgroundJob, signal: AbortSignal): Promise<void> {
		try {
			const openSuspension = await this.backgroundJobService.getOpenSuspension(job);
			if (!openSuspension) return;
			const systemAgent = this.systemAgents.get(job.parentAgentId);
			if (systemAgent) {
				await this.checkSystemAgentChatAccess(systemAgent, job);
			} else {
				const { agent, identity } = await this.resolveWakeTarget(job);
				if (signal.aborted) return;
				await this.orchestrator.deliverBackgroundApproval(
					{
						agentId: agent.id,
						projectId: agent.projectId,
						memory: { threadId: job.parentThreadId, resourceId: job.parentResourceId },
						identity,
					},
					job.title,
					openSuspension,
				);
			}
			if (signal.aborted) return;
			await this.jobRepository.markApprovalDelivered(
				job.id,
				openSuspension.runId,
				openSuspension.serializedState,
				{},
			);
			this.failures.delete(job.parentThreadId);
			await this.requestFollowUpWake(job.parentThreadId);
		} catch {
			if (!signal.aborted) {
				this.logger.warn('Failed to deliver a background approval', { jobId: job.id });
			}
		}
	}

	/** Like the n8n Chat UI, the chat of a system agent reads approvals from its job list. */
	private async checkSystemAgentChatAccess(provider: SystemAgentProvider, job: AgentBackgroundJob) {
		const chat = await this.findSystemAgentChat(provider, job.parentResourceId, job.parentThreadId);
		if (!chat) throw new UserError('The user can no longer use the chat of the background job');
	}

	private async resolveIdentity(
		resourceId: string,
		principalHash: string,
		projectId: string,
	): Promise<ExecuteForWakeConfig['identity']> {
		const draftUserId = userIdFromDraftChatMemoryResourceId(resourceId);
		const userId = draftUserId ?? userIdFromProductionChatMemoryResourceId(resourceId);
		if (userId) {
			const expectedHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId });
			if (expectedHash !== principalHash) {
				throw new UnexpectedError('Wake identity does not match its principal');
			}

			// Load the current user role to verify that the user still has permission to run the agent.
			const user = await this.userRepository.findByIdWithRole(userId);
			if (!user || user.disabled) throw new OperationalError('Wake user is no longer active');
			if (!(await userHasScopes(user, ['agent:execute'], false, { projectId }))) {
				throw new OperationalError('Wake user can no longer execute this agent');
			}
			return draftUserId
				? { type: 'draft', user, principalHash: expectedHash }
				: {
						type: 'published',
						integrationType: N8N_CHAT_INTEGRATION_TYPE,
						principalHash: expectedHash,
					};
		}

		const integrationType = integrationTypeFromMemoryResourceId(resourceId);
		if (
			!integrationType ||
			!this.integrationRegistry.get(integrationType) ||
			!isAgentSandboxPrincipalHash(principalHash)
		) {
			throw new UnexpectedError('Published wake identity is invalid');
		}
		return { type: 'published', integrationType, principalHash };
	}

	private hasSameParentIdentity(job: AgentBackgroundJob, other: AgentBackgroundJob): boolean {
		return (
			job.parentAgentId === other.parentAgentId &&
			job.parentResourceId === other.parentResourceId &&
			job.parentPrincipalHash === other.parentPrincipalHash
		);
	}

	private recordFailure(threadId: string, generation: string): void {
		const previous = this.failures.get(threadId);
		const count = previous?.generation === generation ? previous.count + 1 : 1;
		this.failures.set(threadId, { generation, count });
		this.logger.warn('Failed to deliver background job results to the parent agent', {
			threadId,
			attempt: count,
			reason: 'Wake run failed',
		});
	}

	private async resolveWakeTarget(first: AgentBackgroundJob) {
		const agent = await this.agentRepository.findById(first.parentAgentId);
		if (!agent) throw new OperationalError('Background job parent agent no longer exists');
		const identity = await this.resolveIdentity(
			first.parentResourceId,
			first.parentPrincipalHash,
			agent.projectId,
		);
		return { agent, identity };
	}

	private async isFinalBatch(threadId: string, jobs: AgentBackgroundJob[]): Promise<boolean> {
		const first = jobs[0];
		if (first.pauseRequestId) return false;

		const plan = await this.planService.findActivePlan(threadId, {});
		const leaves = plan ? planLeaves(plan.data) : [];
		if (plan && !(leaves.length > 0 && leaves.every((task) => isFinalPlanStatus(task.status)))) {
			return false;
		}

		const deliveredIds = new Set(jobs.map((job) => job.id));
		return !(await this.jobRepository.findByParentThread(threadId, undefined, {})).some(
			(job) =>
				this.hasSameParentIdentity(job, first) &&
				(['running', 'suspended', 'paused'].includes(job.status) ||
					(job.notifiedAt === null && !deliveredIds.has(job.id))),
		);
	}

	private async runWake(
		agent: ProjectAgent,
		identity: ExecuteForWakeConfig['identity'],
		jobs: AgentBackgroundJob[],
		threadId: string,
		resourceId: string,
		signal: AbortSignal,
		{ onAdmitted, onRuntimeStarted }: Pick<ExecuteForWakeConfig, 'onAdmitted' | 'onRuntimeStarted'>,
	): Promise<void> {
		this.activeWakes.add(threadId);

		try {
			// The final marker is only a UI hint. A failed lookup must not block delivery.
			let isFinal = false;
			try {
				isFinal = await this.isFinalBatch(threadId, jobs);
			} catch (error) {
				this.logger.warn('Failed to check whether background results are final', {
					threadId,
					error,
				});
			}

			await this.orchestrator.executeForWake({
				agentId: agent.id,
				projectId: agent.projectId,
				message: formatWakeMessage(jobs),
				pauseReport: Boolean(jobs[0]?.pauseRequestId),
				backgroundJobSignal: backgroundJobSignalOf(jobs, isFinal),
				memory: { threadId, resourceId },
				identity,
				abortSignal: signal,
				onAdmitted,
				onRuntimeStarted,
			});
		} finally {
			this.activeWakes.delete(threadId);
		}
	}
}

function settledJobCueId(job: Pick<AgentBackgroundJob, 'id' | 'status'>): string {
	return `background-updates:job:${job.id}:${job.status}`;
}

function isStartedRecordingFailure(error: unknown): boolean {
	return error instanceof AgentExecutionRecordingError && error.executionStarted;
}
