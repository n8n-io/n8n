import {
	AGENT_CHAT_ERROR_CODES,
	type AgentIntegrationConfig,
	type AgentSseEvent,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { UserRepository, type OperationContext, type User } from '@n8n/db';
import {
	HIGHEST_SHUTDOWN_PRIORITY,
	OnPubSubEvent,
	OnShutdown,
	type PubSubCommandMap,
} from '@n8n/decorators';
import { Service } from '@n8n/di';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import { userHasScopes } from '@/permissions.ee/check-access';

import { AgentsCredentialProvider } from './adapters/agents-credential-provider';
import { AgentChatExecutionService } from './agent-chat-execution.service';
import { AgentClusterService } from './agent-cluster.service';
import { isAgentExecutionInterrupted } from './agent-execution-interrupted.error';
import { AgentExecutionOrchestratorService } from './agent-execution-orchestrator.service';
import { AgentExecutionService } from './agent-execution.service';
import { AgentMessageQueueService, type ClaimedAgentMessage } from './agent-message-queue.service';
import { AgentQueuedTestStreamService } from './agent-queued-test-stream.service';
import { emitChunkEvents, toChatErrorEvent } from './agent-sse-stream';
import { AgentTestRunService } from './agent-test-run.service';
import type { AgentExecutionThread } from './entities/agent-execution-thread.entity';
import type { AgentChatBridge } from './integrations/agent-chat-bridge';
import { ChatIntegrationService } from './integrations/chat-integration.service';
import { type AgentTurnClaim, AgentTurnGate, TURN_PRIORITY } from './queue/agent-turn-gate.service';
import { AgentTurnPlacement } from './queue/agent-turn-placement.service';
import { AgentTurnQueue } from './queue/agent-turn-queue.service';
import { AgentMessageQueueRepository } from './repositories/agent-message-queue.repository';
import { canUseSystemAgent } from './system-agents/system-agent-access';
import { SystemAgentExecutionService } from './system-agents/system-agent-execution.service';
import { SystemAgentRegistry } from './system-agents/system-agent-registry';
import { chatSurfaceForKind, type AgentChatSurface } from './utils/agent-thread-access';
import { createRunOperationContext } from './utils/run-operation-context';

/**
 * A drain job runs the queued messages of one thread: chat messages, chat
 * platform messages and stop reports. Most of them have a person who waits.
 */
const DRAIN_PRIORITY = TURN_PRIORITY.chat;

@Service()
export class AgentMessageQueueConsumer {
	private readonly activeThreads = new Set<string>();
	private timer?: NodeJS.Timeout;
	private stopped = true;
	private scanning = false;

	constructor(
		private readonly queue: AgentMessageQueueService,
		private readonly repository: AgentMessageQueueRepository,
		private readonly executionService: AgentExecutionService,
		private readonly previewStreams: AgentQueuedTestStreamService,
		private readonly testRunService: AgentTestRunService,
		private readonly userRepository: UserRepository,
		private readonly credentialsService: CredentialsService,
		private readonly chatExecutionService: AgentChatExecutionService,
		private readonly integrations: ChatIntegrationService,
		private readonly orchestrator: AgentExecutionOrchestratorService,
		private readonly logger: Logger,
		private readonly systemAgents: SystemAgentRegistry,
		private readonly systemAgentExecution: SystemAgentExecutionService,
		private readonly placement: AgentTurnPlacement,
		private readonly turnQueue: AgentTurnQueue,
		private readonly cluster: AgentClusterService,
		private readonly gate: AgentTurnGate,
	) {}

	/** Start on a main: scan the queue, claim local work, and send worker turns to workers. */
	start(): void {
		this.stopped = false;
		this.queue.onAvailable = (threadId) => this.kick(threadId, { dispatch: true });
		this.timer = setInterval(() => {
			void this.scan();
		}, 5_000);
		this.timer.unref();
		void this.scan();
	}

	/**
	 * Start on a worker. Workers do not scan: they only drain the threads that
	 * drain jobs name. Messages accepted on a worker, for example a stop
	 * report, are announced to mains, which dispatch them.
	 */
	startOnWorker(): void {
		this.stopped = false;
		// Work accepted here, for example a steer or a stop report, goes back on the agent queue.
		this.queue.onAvailable = (threadId) => {
			this.turnQueue.enqueueDrain(threadId, DRAIN_PRIORITY).catch((error: unknown) => {
				this.logger.warn('Failed to send an agent turn to the agent queue', { threadId, error });
			});
		};
	}

	/** Run a drain job: claim and run the messages of one thread that this worker may run. */
	async drainForJob(threadId: string): Promise<void> {
		if (this.stopped || this.activeThreads.has(threadId)) return;
		this.activeThreads.add(threadId);
		try {
			await this.drain(threadId);
		} finally {
			this.activeThreads.delete(threadId);
		}
	}

	/** Stop claiming at once, while running turns drain. See `AgentShutdownDrain`. */
	@OnShutdown(HIGHEST_SHUTDOWN_PRIORITY)
	stop(): void {
		this.stopped = true;
		clearInterval(this.timer);
		this.queue.onAvailable = undefined;
	}

	/** Another process accepted work. Try to claim it here at once, not on the next scan. */
	@OnPubSubEvent('agent-queue-available', { instanceType: 'main' })
	handleQueueAvailable({ threadId }: PubSubCommandMap['agent-queue-available']): void {
		// The process that accepted the work sends the drain job. Only claim local work here.
		this.kick(threadId, { dispatch: false });
	}

	/** Find queued sessions after a missed notification, a restart, or acceptance on another main. */
	private async scan(): Promise<void> {
		if (this.stopped || this.scanning) return;
		this.scanning = true;
		try {
			for (const threadId of await this.repository.findThreadIds()) {
				this.kick(threadId, { dispatch: false });
			}
			// One main sends drain jobs for missed notifications, so mains do not race to send them.
			if (this.placement.dispatchEnabled && this.cluster.isLeader) {
				for (const threadId of await this.repository.findDispatchableThreadIds()) {
					await this.dispatch(threadId);
				}
			}
			await this.previewStreams.closeSettledStreams();
		} catch (error) {
			this.logger.warn('Failed to scan queued agent messages', { error });
		} finally {
			this.scanning = false;
		}
	}

	/**
	 * Send a drain job when an agent worker is registered and the thread's next
	 * message is one that workers run. Without a worker, mains run the turn. A
	 * job for a main-only message would only wait in the queue and count toward
	 * its limit, so do nothing in both cases.
	 */
	private async dispatch(threadId: string): Promise<void> {
		if (!this.placement.dispatchEnabled || !(await this.placement.workersAvailable())) return;
		try {
			const next = await this.repository.findNextPending(threadId);
			if (!next) return;
			// Chat platform messages go to workers only for the platforms that placement allows.
			// Preview test chats stay on mains, because workers do not share the simulation world.
			const workerKind =
				next.kind === 'preview'
					? this.placement.isWorkerKind(next.kind, next.platform, {
							mode: next.mode,
							testChat: next.testChat,
						})
					: this.placement.isWorkerKind(next.kind, next.platform);
			if (!workerKind) return;
			await this.turnQueue.enqueueDrain(threadId, DRAIN_PRIORITY);
		} catch (error) {
			// The leader scan sends it again, and after the fallback wait a main runs it.
			this.logger.warn('Failed to send an agent turn to a worker', { threadId, error });
		}
	}

	/**
	 * Start a local drain attempt, and send a drain job when asked. Database
	 * claims coordinate ownership across processes.
	 */
	private kick(threadId: string, { dispatch }: { dispatch: boolean }): void {
		if (this.stopped) return;
		if (dispatch) void this.dispatch(threadId);
		if (this.activeThreads.has(threadId)) return;
		this.activeThreads.add(threadId);
		void this.drain(threadId)
			.catch((error: unknown) => {
				this.logger.warn('Failed to consume queued agent messages', { threadId, error });
			})
			.finally(() => this.activeThreads.delete(threadId));
	}

	/** Run messages in queue order until the session is empty, blocked, or unavailable on this main. */
	private async drain(threadId: string): Promise<void> {
		while (!this.stopped) {
			// An enqueue inside an agent turn can start this drain. Its turns take claims of their own.
			if (!(await this.gate.outsideClaims(async () => await this.consumeNext(threadId)))) return;
			// A turn ended here, so a turn that this main held may have room now. Workers do not scan.
			if (this.timer && this.gate.hasHeldTurns) void this.scan();
		}
	}

	/** Claim and process one message. A bridge lease prevents teardown until the attempt finishes. */
	private async consumeNext(threadId: string): Promise<boolean> {
		let lease: ReturnType<ChatIntegrationService['acquireQueueBridge']>;
		/** The connection of a head message that found no ready bridge. */
		let cold:
			| { agentId: string; projectId: string; connection: AgentIntegrationConfig }
			| undefined;
		let turnClaim: AgentTurnClaim | undefined;
		const controller = new AbortController();
		try {
			const claim = await this.chatExecutionService.withTurnLock(threadId, async (signal) => {
				signal.throwIfAborted();

				const claimed = await this.queue.claimNext(threadId, async (item, thread, ctx) => {
					cold = undefined;
					if (this.stopped) return false;
					// An integration message stores its chat platform as the origin source.
					const platform =
						item.payload.kind === 'integration'
							? (item.message.origin?.source ?? undefined)
							: undefined;
					const simulation =
						item.payload.kind === 'preview'
							? { mode: item.payload.mode, testChat: thread.testChat }
							: undefined;
					// The last check: a place counts as taken until the execution starts, so take it
					// only when every other check passed. Placement also leaves worker turns to workers,
					// and keeps the platforms that need the connection of a main off workers.
					const takePlace = async () => {
						turnClaim?.release();
						turnClaim = simulation
							? await this.placement.claimQueued(
									item.payload.kind,
									item.createdAt,
									platform,
									simulation,
								)
							: await this.placement.claimQueued(item.payload.kind, item.createdAt, platform);
						return turnClaim !== undefined;
					};
					if (item.payload.kind !== 'integration') return await takePlace();
					// A worker's claim holds no place, so check it first: a worker never looks up or
					// builds a connection for a platform that stays on mains.
					if (this.cluster.isWorker && !(await takePlace())) return false;

					const source = item.message.origin?.source;
					if (!source) throw new UnexpectedError('Queued integration input has no source');

					const connection = await this.repository.findPublishedConnection(
						thread.agentId,
						thread.projectId,
						source,
						item.payload.credentialId,
						ctx,
					);

					if (this.stopped) return false;

					// Removed connections fail the item. A missing or closing bridge leaves it pending.
					if (!connection) return await takePlace();

					lease = this.integrations.leaseBridge(thread.agentId, connection);
					if (!lease) cold = { agentId: thread.agentId, projectId: thread.projectId, connection };

					return lease !== undefined && (await takePlace());
				});
				// The claim started the execution, so the running execution counts from now on.
				turnClaim?.release();

				if (!claimed) return null;

				if (signal.aborted) {
					// Finalize the claimed execution without starting it after the lock expires.
					controller.abort(new OperationalError('Agent execution startup lock was lost'));
				} else if (claimed.payload.kind !== 'integration' && claimed.thread.ownerId) {
					this.chatExecutionService.register(
						{
							projectId: claimed.thread.projectId,
							agentId: claimed.thread.agentId,
							threadId,
							userId: claimed.thread.ownerId,
							executionId: claimed.admission.executionId,
							surface: chatSurfaceForKind(claimed.payload.kind),
						},
						controller,
					);
				}
				return claimed;
			});

			if (!claim) {
				// Building a worker's send-only connection calls the chat platform and
				// reads the credential. That happens here, not in the claim transaction,
				// which holds the thread lock and one pool connection. Then claim again.
				if (!cold || this.stopped) return false;
				const { agentId, projectId, connection } = cold;
				return await this.integrations.warmBridge(agentId, projectId, connection);
			}

			await this.chatExecutionService.settle(
				claim.admission.executionId,
				async () => await this.consume(claim, controller, lease?.bridge),
			);

			return true;
		} finally {
			turnClaim?.release();
			lease?.release();
		}
	}

	/** Execute a claimed message, deliver its output, and settle its queue item. */
	private async consume(
		claim: ClaimedAgentMessage,
		controller: AbortController,
		bridge?: AgentChatBridge,
	): Promise<void> {
		const { item, thread, admission, payload } = claim;
		const signal = AbortSignal.any([
			controller.signal,
			this.executionService.getAbortSignal(admission.executionId),
		]);
		const surface = payload.kind === 'integration' ? undefined : chatSurfaceForKind(payload.kind);
		const sender = surface && this.previewStreams.createSender(item.id);

		try {
			if (surface && sender) {
				const user = await this.getThreadOwner(thread, surface);
				// One `ctx` for the whole run. Later changes put the identity of the run in `security`.
				const ctx = createRunOperationContext(user);
				sender.send({
					type: 'execution-started',
					...(payload.kind !== 'integration' && payload.stopReportId ? { stopReport: true } : {}),
					executionId: admission.executionId,
					sessionId: thread.id,
					inputMessageIds: admission.inputMessageIds,
					...(payload.kind !== 'integration' && payload.hidden ? {} : { message: payload.message }),
				});
				signal.throwIfAborted();

				if (payload.kind === 'system') {
					await this.systemAgentExecution.consume(claim, user, signal, sender.send);
				} else if (payload.kind === 'n8n_chat') {
					await this.consumeN8nChat(claim, user, signal, sender.send, ctx);
				} else {
					await this.consumePreview(claim, user, signal, sender.send, ctx);
				}
			} else {
				signal.throwIfAborted();
				await this.consumeIntegration(claim, signal, bridge);
			}
		} catch (error) {
			const { isAbortError } = await import('@n8n/agents');
			const requestedStop =
				controller.signal.aborted && isAbortError(controller.signal.reason) && isAbortError(error);
			await this.queue.recordFailure(claim, error, requestedStop ? controller.signal : undefined);

			if (requestedStop) {
				sender?.send({ type: 'done', sessionId: thread.id, executionId: admission.executionId });
				return;
			}

			// The runtime may throw a plain abort error. The signal holds why this process stopped the turn.
			const reported = isAgentExecutionInterrupted(signal.reason) ? signal.reason : error;
			sender?.send(toChatErrorEvent(reported, 'Chat failed'));
			this.logger.warn('Queued agent message failed', {
				queueId: item.id,
				executionId: admission.executionId,
				error,
			});
		} finally {
			await sender?.close();
			await this.queue.settle(thread.id, admission.executionId);
		}
	}

	/**
	 * Load the thread owner and check that they can still run the agent. A
	 * system agent uses the runtime floor and its provider checks instead of
	 * the project `agent:execute` scope.
	 */
	private async getThreadOwner(
		thread: AgentExecutionThread,
		surface: AgentChatSurface,
	): Promise<User> {
		if (!thread.ownerId) throw new UserError('You can no longer execute this agent');
		const user = await this.userRepository.findByIdWithRole(thread.ownerId);
		if (!user || user.disabled || !(await this.canExecute(user, thread, surface))) {
			throw new UserError('You can no longer execute this agent');
		}
		return user;
	}

	private async canExecute(
		user: User,
		thread: AgentExecutionThread,
		surface: AgentChatSurface,
	): Promise<boolean> {
		if (surface !== 'system') {
			return await userHasScopes(user, ['agent:execute'], false, { projectId: thread.projectId });
		}
		const provider = this.systemAgents.get(thread.agentId);
		return provider !== undefined && (await canUseSystemAgent(provider, user, thread.projectId));
	}

	private async consumePreview(
		claim: ClaimedAgentMessage,
		user: User,
		signal: AbortSignal,
		send: (event: AgentSseEvent) => void,
		ctx: OperationContext,
	): Promise<void> {
		const { thread, admission, payload } = claim;
		if (payload.kind !== 'preview') return;
		signal.throwIfAborted();

		const prepared = await this.testRunService.prepareDraftRun({
			agentId: thread.agentId,
			projectId: thread.projectId,
			user,
			sessionId: thread.id,
			previewChat: true,
			newSession: false,
			credentialProvider: new AgentsCredentialProvider(
				this.credentialsService,
				thread.projectId,
				user,
				thread.agentId,
				ctx,
			),
		});

		if (prepared.status !== 'ready') {
			const message =
				prepared.status === 'agent_misconfigured'
					? 'This agent is not ready to run yet.'
					: 'Session not found';
			await this.queue.recordFailure(claim, new UserError(message), signal);
			send({
				type: 'error',
				message,
				...(prepared.status === 'agent_misconfigured'
					? { errorCode: AGENT_CHAT_ERROR_CODES.agentMisconfigured, missing: prepared.missing }
					: {}),
			});
			return;
		}

		const result = await this.testRunService.executePreparedDraftRun({
			ctx,
			agentId: thread.agentId,
			projectId: thread.projectId,
			user,
			message: payload.message,
			pauseReport: Boolean(payload.stopReportId),
			hideUserMessageFromTranscript: payload.hidden,
			attachments: payload.attachments,
			sessionId: thread.id,
			sessionMode: 'existing',
			previewChat: true,
			source: claim.recording.source,
			admittedExecution: admission,
			abortSignal: signal,
			errorMode: 'forward',
			onChunk: (chunk) => emitChunkEvents(chunk, send),
			onBudgetNotice: (notice) => send({ type: 'budget-notice', ...notice }),
			onGuardrailNotice: (notice) =>
				send({ type: 'guardrail-notice', outcome: 'approval-failed', ...notice }),
			...(payload.mode ? { chatMode: payload.mode } : {}),
		});

		if (result.status === 'completed')
			send({ type: 'done', sessionId: thread.id, executionId: admission.executionId });
	}

	private async consumeN8nChat(
		claim: ClaimedAgentMessage,
		user: User,
		signal: AbortSignal,
		send: (event: AgentSseEvent) => void,
		ctx: OperationContext,
	): Promise<void> {
		const { thread, admission, payload } = claim;
		if (payload.kind !== 'n8n_chat') return;
		const stream = this.orchestrator.executeForN8nChatPublished({
			ctx,
			agentId: thread.agentId,
			projectId: thread.projectId,
			user,
			message: payload.message,
			memory: { threadId: thread.id, resourceId: payload.resourceId },
			attachments: payload.attachments,
			pauseReport: Boolean(payload.stopReportId),
			hideUserMessageFromTranscript: payload.hidden,
			sessionMode: 'existing',
			admittedExecution: admission,
			abortSignal: signal,
		});
		let completed = true;
		for await (const chunk of stream) {
			emitChunkEvents(chunk, send);
			if (chunk.type === 'tool-call-suspended' || chunk.type === 'error') completed = false;
		}
		if (completed) send({ type: 'done', sessionId: thread.id, executionId: admission.executionId });
	}

	private async consumeIntegration(
		claim: ClaimedAgentMessage,
		signal: AbortSignal,
		bridge?: AgentChatBridge,
	): Promise<void> {
		const { thread, payload } = claim;
		if (payload.kind !== 'integration') return;
		const connection = await this.repository.findPublishedConnection(
			thread.agentId,
			thread.projectId,
			payload.messageContext.platform,
			payload.credentialId,
		);
		if (!connection) throw new UserError('The message integration is no longer configured');
		if (!bridge) throw new OperationalError('The message integration is unavailable');
		await bridge.consumeQueuedMessage(payload, thread.id, claim.admission, signal, connection);
	}
}
