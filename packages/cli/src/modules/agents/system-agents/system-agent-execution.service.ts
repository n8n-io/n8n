import type { JSONObject, SerializableAgentState } from '@n8n/agents';
import {
	cloudBrowserApprovalSchema,
	resolveModelCapabilities,
	type AgentBackgroundJobSignal,
	type AgentExecutionUsage,
	type AgentExecutionUsageEntry,
	type AgentSseEvent,
	type AgentThreadUsageResponse,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TransactionRunner, type OperationContext, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, NotFoundError, UserError } from '@n8n/errors';
import { retry } from '@n8n/utils/retry';
import { FileNotFoundError } from 'n8n-core';
import type { IBinaryData } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';
import { buffer as streamToBuffer } from 'node:stream/consumers';

import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { CredentialsService } from '@/credentials/credentials.service';

import { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import { AgentChatExecutionService } from '../agent-chat-execution.service';
import { AgentConversationStateService } from '../agent-conversation-state.service';
import { AgentExecutionService, type StartExecutionParams } from '../agent-execution.service';
import { AgentFormattedTurnError } from '../agent-formatted-turn.error';
import { AgentRunTracingService, modelIdFromSnapshot } from '../agent-run-tracing.service';
import { CloudBrowserAvailabilityService } from '../cloud-browser/cloud-browser-availability.service';
import {
	type CloudBrowserJobState,
	CloudBrowserSessionManager,
} from '../cloud-browser/cloud-browser-session-manager';
import type { ClaimedAgentMessage } from '../agent-message-queue.service';
import { AgentMessageQueueService } from '../agent-message-queue.service';
import { AgentFileBridge, attachmentToBinaryData } from '../agent-file-bridge.service';
import { AgentSandboxFilesService } from '../agent-sandbox-files.service';
import { hashAgentSandboxPrincipal } from '../agent-sandbox-principal';
import { chatErrorCode, emitChunkEvents } from '../agent-sse-stream';
import { AgentTurnExecutionService, type AgentTurnRequest } from '../agent-turn-execution.service';
import {
	AgentBackgroundJobService,
	type BackgroundJobWithSuspension,
} from '../background/agent-background-job.service';
import {
	type BackgroundSubAgentRunContext,
	SubAgentBackgroundRunner,
} from '../background/sub-agent-background-runner';
import type { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import type { AgentChatAttachment } from '../entities/agent-chat-attachment.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import { N8nMemory } from '../integrations/n8n-memory';
import {
	AgentExecutionRepository,
	type AgentExecutionUsageRow,
} from '../repositories/agent-execution.repository';
import {
	AgentExecutionThreadRepository,
	type AgentExecutionThreadKeyset,
	type AgentExecutionThreadKeysetPage,
} from '../repositories/agent-execution-thread.repository';
import { AgentThreadGrantRepository } from '../repositories/agent-thread-grant.repository';
import type { StoredAttachmentRef } from '../types/agent-chat-attachment';
import type { AgentExecutionAdmission } from '../types/agent-queued-message';
import type { FormattedTurnError } from '../types/agent-turn-outcome';
import { createAgentCredentialProvider } from '../utils/agent-credential-provider';
import { systemChatMemoryResourceId } from '../utils/agent-memory-scope';
import { buildInboundUserMessage } from '../utils/inbound-attachments';
import {
	SANDBOX_FILE_SOURCE,
	SYSTEM_CHAT_SOURCE,
	systemChatFileScope,
	TOOL_FILE_SOURCE,
} from '../utils/agent-thread-access';
import { canUseSystemAgent } from './system-agent-access';
import { SystemAgentHostEventChannel } from './system-agent-host-events';
import { SystemAgentRegistrationService } from './system-agent-registration.service';
import { SystemAgentRegistry } from './system-agent-registry';
import type {
	SystemAgentAfterThreadDeletion,
	SystemAgentFile,
	SystemAgentListedFile,
	SystemAgentProvider,
	SystemAgentSkippedFile,
	SystemAgentStartTurn,
	SystemAgentStoredWorkflowFile,
	SystemAgentTurnHandle,
	SystemAgentTurnOptions,
	SystemAgentTurnOutcome,
	SystemAgentUserStopScope,
	SystemAgentWorkflowFileSource,
	SystemAgentWorkspaceScope,
	SuspendedToolCall,
} from './system-agent.types';

export type SystemAgentThreadStatus = 'running' | 'suspended' | 'idle';

type SystemQueueInput = Parameters<AgentMessageQueueService['enqueue']>[0];

interface SystemMessageInput {
	message: string;
	attachments?: StoredAttachmentRef[];
	options?: SystemAgentTurnOptions;
	messageId?: string;
	/** A machine turn: it stays out of the transcript. */
	hidden?: boolean;
	/** The ended jobs that a hidden turn reports. The chat shows them as a step. */
	backgroundJobSignal?: AgentBackgroundJobSignal;
}

interface ResumeParams {
	agentId: string;
	user: User;
	threadId: string;
	resumeData: unknown;
	runId?: string;
	toolCallId?: string;
	send?: (event: AgentSseEvent) => void;
	/** Called when the runtime admits the turn, with the execution id a client needs to stop it. */
	onExecutionStarted?: ExecutionStartedCallback;
}

type ExecutionStartedCallback = (
	executionId: string,
	threadId: string,
	inputMessageIds: string[],
) => void;

interface ResumeHandle {
	runId: string;
	toolCallId: string;
	done: Promise<void>;
}

/** The workspace lease of one turn, bound to the source that gave it. */
/** The execution of a turn. `id` is not set until the runtime starts the turn. */
interface TurnExecution {
	id?: string;
}

interface TurnWorkspace {
	lease: unknown;
	/** Report the turn outcome to the source. It never throws. */
	release(outcome: SystemAgentTurnOutcome): Promise<void>;
}

/**
 * The SDK run options of a handle, without its abort signal. `runTurn` links
 * that signal. Adds the handle's side-call usage callback.
 */
function runOptionsOf(handle: SystemAgentTurnHandle) {
	const { abortSignal: _abortSignal, ...runOptions } = handle.runOptions ?? {};
	return {
		...runOptions,
		...(handle.onSideCallUsage ? { onSideCallUsage: handle.onSideCallUsage } : {}),
	};
}

type SessionRef = Pick<AgentExecutionThread, 'id' | 'agentId' | 'projectId'>;

export type DelegatedSessionRef = SessionRef & { parentThreadId: string };

/**
 * Runs code-defined instance agents on the Agents runtime. A conversation is
 * a private session (`accessScope = 'user'`). Its `projectId` is the working
 * project. The queue, steering, checkpoints, cancel and recording are shared
 * with project-agent chats, but the conversation has its own `system` chat
 * surface: its own memory resource scope, transcript source and access rule.
 *
 * Every entry point that starts or continues a turn checks the runtime floor:
 * the user owns the thread, can read its working project, and passes the
 * provider's own checks.
 */
@Service()
export class SystemAgentExecutionService {
	constructor(
		private readonly logger: Logger,
		private readonly registry: SystemAgentRegistry,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly executionService: AgentExecutionService,
		private readonly turnExecutionService: AgentTurnExecutionService,
		private readonly messageQueue: AgentMessageQueueService,
		private readonly chatExecutionService: AgentChatExecutionService,
		private readonly checkpointStorage: N8NCheckpointStorage,
		private readonly txRunner: TransactionRunner,
		private readonly attachmentService: AgentChatAttachmentService,
		private readonly conversationState: AgentConversationStateService,
		private readonly n8nMemory: N8nMemory,
		private readonly threadGrants: AgentThreadGrantRepository,
		private readonly sandboxFiles: AgentSandboxFilesService,
		private readonly fileBridge: AgentFileBridge,
		private readonly binaryDataAccess: BinaryDataAccessService,
		private readonly backgroundRunner: SubAgentBackgroundRunner,
		private readonly agentRegistrationService: SystemAgentRegistrationService,
		private readonly credentialsService: CredentialsService,
		private readonly agentRunTracing: AgentRunTracingService,
		private readonly cloudBrowserAvailability: CloudBrowserAvailabilityService,
		private readonly backgroundJobService: AgentBackgroundJobService,
		private readonly cloudBrowserSessions: CloudBrowserSessionManager,
	) {}

	resourceIdFor(user: Pick<User, 'id'>): string {
		return systemChatMemoryResourceId(user.id);
	}

	getProvider(agentId: string): SystemAgentProvider {
		const provider = this.registry.get(agentId);
		if (!provider) throw new NotFoundError(`Agent "${agentId}" not found`);
		return provider;
	}

	/**
	 * The OTel telemetry of a turn, as for a project-agent run. The SDK prefers
	 * telemetry that the agent sets itself, such as the LangSmith trace of the
	 * Assistant, so a turn reports to one backend only. Tracing is best effort.
	 */
	private async tracingOptionsOf(
		provider: SystemAgentProvider,
		thread: AgentExecutionThread,
		user: User,
		handle: SystemAgentTurnHandle,
		source: string | undefined,
	) {
		try {
			const telemetry = await this.agentRunTracing.build({
				agentId: thread.agentId,
				projectId: thread.projectId,
				threadId: thread.id,
				userId: user.id,
				source: source ?? SYSTEM_CHAT_SOURCE,
				modelId: modelIdFromSnapshot(handle.agent.snapshot.model),
				recordContent: provider.recordsTraceContent?.() ?? false,
			});
			return telemetry ? { telemetry } : {};
		} catch (error) {
			this.logger.warn('Failed to set up tracing for a system agent turn', {
				threadId: thread.id,
				error,
			});
			return {};
		}
	}

	isUserFacing(agentId: string): boolean {
		return this.registry.get(agentId)?.visibility === 'user';
	}

	/** Throws NotFoundError when no provider is registered for the id. */
	assertRegistered(agentId: string): void {
		this.getProvider(agentId);
	}

	/** The runtime floor plus the provider checks, for a working project. */
	async assertCanUse(agentId: string, user: User, projectId: string): Promise<SystemAgentProvider> {
		const provider = this.getProvider(agentId);
		// Refuse with "not found", so a user without access learns nothing about the agent.
		if (!(await canUseSystemAgent(provider, user, projectId))) {
			throw new NotFoundError(`Agent "${agentId}" not found`);
		}
		return provider;
	}

	/** Load a thread the user owns and can still use: thread ownership, the floor and the provider. */
	async getUsableThread(
		agentId: string,
		user: User,
		threadId: string,
	): Promise<AgentExecutionThread> {
		const thread = await this.findUsableThread(agentId, user, threadId);
		if (!thread) throw new NotFoundError('Session not found');
		return thread;
	}

	/**
	 * Like `getUsableThread`, but `null` when the user has no thread with this id,
	 * for example a new session before its first message.
	 */
	async findUsableThread(
		agentId: string,
		user: User,
		threadId: string,
	): Promise<AgentExecutionThread | null> {
		const thread = await this.findOwnedThread(agentId, user, threadId);
		if (!thread) return null;
		await this.assertCanUse(agentId, user, thread.projectId);
		return thread;
	}

	private async findOwnedThread(
		agentId: string,
		user: User,
		threadId: string,
	): Promise<AgentExecutionThread | null> {
		this.assertRegistered(agentId);
		return await this.threadRepository.findOwnedById(agentId, user.id, threadId);
	}

	// ── Threads ──────────────────────────────────────────────────────────────

	async createThread(params: {
		agentId: string;
		user: User;
		projectId: string;
		threadId?: string;
		title?: string;
	}): Promise<AgentExecutionThread> {
		return (await this.resolveSession(params)).thread;
	}

	/**
	 * The session of a message or a new thread: an owned top-level session, or a
	 * new one in the working project. The access floor runs once, on the project
	 * of the session.
	 */
	private async resolveSession(params: {
		agentId: string;
		user: User;
		/** The working project of a new session. An existing session keeps its own. */
		projectId?: string;
		threadId?: string;
		title?: string;
	}): Promise<{ provider: SystemAgentProvider; thread: AgentExecutionThread }> {
		this.assertRegistered(params.agentId);
		const owned = params.threadId
			? await this.threadRepository.findOwnedById(params.agentId, params.user.id, params.threadId)
			: null;
		// The access check runs for one project, so an existing session must be in the requested one.
		if (owned && params.projectId && owned.projectId !== params.projectId) {
			throw new NotFoundError('Session not found');
		}
		const projectId = owned?.projectId ?? params.projectId;
		if (!projectId) throw new UserError('A new session needs a working project');
		const provider = await this.assertCanUse(params.agentId, params.user, projectId);
		if (owned) return { provider, thread: owned };
		let isNew = false;
		const thread = await this.txRunner.run({}, async (ctx) => {
			let created: AgentExecutionThread;
			try {
				({ thread: created, created: isNew } = await this.threadRepository.findOrCreate(
					params.threadId ?? randomUUID(),
					provider.agentId,
					provider.name,
					projectId,
					{ accessScope: 'user', ownerId: params.user.id },
					ctx,
				));
			} catch (error) {
				// The id belongs to a thread of another user, agent or project.
				if (error instanceof UserError) throw new NotFoundError('Session not found');
				throw error;
			}
			// `findOrCreate` also matches a child thread of the user. A session is top-level.
			if (created.parentThreadId !== null) throw new NotFoundError('Session not found');
			if (params.title) {
				await this.threadRepository.renameOwned(
					provider.agentId,
					params.user.id,
					created.id,
					params.title,
					ctx,
				);
				created.title = params.title;
			}
			return created;
		});
		if (isNew) await this.reportThreadEvent(provider, 'onThreadCreated', params.user, thread);
		return { provider, thread };
	}

	/** Tell the provider that a user created or deleted a thread. A failure is logged. */
	private async reportThreadEvent(
		provider: SystemAgentProvider | undefined,
		hook: 'onThreadCreated' | 'onThreadDeleted',
		user: User,
		thread: AgentExecutionThread,
	): Promise<void> {
		try {
			await provider?.[hook]?.({ user, thread });
		} catch (error) {
			this.logger.warn('System agent thread callback failed', {
				agentId: thread.agentId,
				threadId: thread.id,
				hook,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * One page of the user's own sessions with the agent, newest first. `search`
	 * matches the title, and `before` is the last session of the previous page.
	 * The provider's user checks run, but the project checks do not: the list
	 * spans projects, and opening a thread runs them.
	 */
	async listThreads(
		agentId: string,
		user: User,
		options: { limit: number; search?: string; before?: AgentExecutionThreadKeyset },
	): Promise<AgentExecutionThreadKeysetPage> {
		const provider = this.getProvider(agentId);
		// Refuse with "not found", like `assertCanUse`.
		if (!(await provider.authorizeUser(user))) {
			throw new NotFoundError(`Agent "${agentId}" not found`);
		}
		return await this.threadRepository.findOwnedHistoryPage(
			agentId,
			user.id,
			options.limit,
			options.search,
			options.before,
		);
	}

	/** Load a thread the user owns. It checks ownership only, not the floor. */
	async getThread(agentId: string, user: User, threadId: string): Promise<AgentExecutionThread> {
		const thread = await this.findOwnedThread(agentId, user, threadId);
		if (!thread) throw new NotFoundError('Session not found');
		return thread;
	}

	/**
	 * Rename a thread, move it to another project, or both. The user must be able to
	 * use the thread, and to use the target project of a move.
	 */
	async updateThread(
		agentId: string,
		user: User,
		threadId: string,
		changes: { title?: string; projectId?: string },
	): Promise<AgentExecutionThread> {
		const thread = await this.getUsableThread(agentId, user, threadId);
		const { title, projectId } = changes;
		const moving = projectId !== undefined && projectId !== thread.projectId;
		if (moving) await this.assertCanUse(agentId, user, projectId);
		await this.txRunner.run({}, async (ctx) => {
			if (moving) {
				// Enqueue, claim and resume admission lock the thread too, so no turn
				// can start between this check and the move.
				const locked = await this.threadRepository.lockById(threadId, ctx);
				if (!locked) throw new NotFoundError('Session not found');
				if ((await this.resolveStatus(locked, ctx)).status !== 'idle') {
					throw new UserError('Wait for the current turn to finish before you change the project');
				}
			}
			const renamed =
				title === undefined ||
				(await this.threadRepository.renameOwned(agentId, user.id, threadId, title, ctx));
			const moved =
				projectId === undefined ||
				(await this.threadRepository.moveOwned(agentId, user.id, threadId, projectId, ctx));
			if (!renamed || !moved) throw new NotFoundError('Session not found');
		});
		if (changes.title !== undefined) thread.title = changes.title;
		if (changes.projectId !== undefined) thread.projectId = changes.projectId;
		return thread;
	}

	/** Delete a thread with its executions, memory and stored files. */
	async deleteThread(agentId: string, user: User, threadId: string): Promise<void> {
		const thread = await this.getThread(agentId, user, threadId);
		await this.deleteOwnedThread(thread, user.id);
		await this.reportThreadEvent(this.registry.get(agentId), 'onThreadDeleted', user, thread);
	}

	/**
	 * The thread of a suspended run that the user owns, from its checkpoint.
	 * Read it before the cancel, which clears the checkpoint state.
	 */
	async findThreadIdOfRun(agentId: string, user: User, runId: string): Promise<string | undefined> {
		const status = await this.checkpointStorage.getStatus(runId, agentId);
		const persistence = status.status === 'not-found' ? undefined : status.checkpoint?.persistence;
		if (persistence?.resourceId !== this.resourceIdFor(user)) return undefined;
		return persistence.threadId;
	}

	/**
	 * The host metadata of the run that a thread holds suspended while no turn
	 * runs. Read it before the cancel, which clears the checkpoint state. Best
	 * effort: only the stop callback of the provider reads it.
	 */
	async findSuspendedHostMetadata(
		agentId: string,
		threadId: string,
	): Promise<JSONObject | undefined> {
		try {
			const { running, suspendedCheckpoint } = await this.conversationState.inspect(
				agentId,
				threadId,
				{},
			);
			return running ? undefined : suspendedCheckpoint?.persistence?.hostMetadata;
		} catch (error) {
			this.logger.warn('Failed to read the suspended run of a system agent thread', {
				agentId,
				threadId,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	/** Tell the provider that the user stopped a turn. A failure is logged. */
	async reportUserStoppedTurn(scope: SystemAgentUserStopScope): Promise<void> {
		const provider = this.registry.get(scope.agentId);
		if (!provider?.onUserStoppedTurn) return;
		try {
			await provider.onUserStoppedTurn(scope);
		} catch (error) {
			this.logger.warn('System agent stop callback failed', {
				...scope,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Stop running system-agent turns and discard queued turns before account cleanup. */
	async stopThreadsOfUser(userId: string): Promise<void> {
		let sessions: SessionRef[];
		try {
			sessions = await this.threadRepository.findOwnedSystemAgentSessions(userId);
		} catch (error) {
			this.logger.warn('Failed to find the system agent sessions of a deleted user', {
				userId,
				error: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		for (const session of sessions) {
			try {
				const descendants = await this.findDescendantSessions(session);
				await this.stopRunningTurn(session, [session, ...descendants], userId);
			} catch (error) {
				this.logger.warn('Failed to stop a system agent session on account deletion', {
					userId,
					threadId: session.id,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	/** Remove private system-agent chats after their turns have been stopped. */
	async deleteThreadsOfUser(userId: string): Promise<void> {
		const sessions = await this.threadRepository.findPrivateSystemAgentSessionsForDeletion(userId);
		for (const session of sessions) {
			const deleted = await retry(
				async () => {
					try {
						await this.deleteOwnedThread(session, userId);
						return true;
					} catch (error) {
						if (error instanceof ConflictError) return false;
						if (
							error instanceof NotFoundError &&
							!(await this.executionService.findThreadById(session.id))
						) {
							await this.destroyThreadWorkspace(session.agentId, session.id, userId);
							return true;
						}
						throw error;
					}
				},
				1_000,
				5,
				null,
			);
			if (!deleted) {
				throw new ConflictError(
					'Stop the running assistant session before you delete the account.',
				);
			}
		}
	}

	/** The child sessions of the delegated runs under a thread that the user can use, parents first. */
	async getDelegatedSessions(
		agentId: string,
		user: User,
		threadId: string,
	): Promise<DelegatedSessionRef[]> {
		return await this.findDescendantSessions(await this.getUsableThread(agentId, user, threadId));
	}

	/** Child sessions of delegated runs, level by level. A child stays in the project of its parent. */
	private async findDescendantSessions(root: SessionRef): Promise<DelegatedSessionRef[]> {
		const descendants: DelegatedSessionRef[] = [];
		const visited = new Set([root.id]);
		let level = [root];
		while (level.length > 0) {
			const next: DelegatedSessionRef[] = [];
			for (const parent of level) {
				for (const child of await this.threadRepository.findByParentThreadId(
					parent.id,
					parent.projectId,
				)) {
					if (visited.has(child.id)) continue;
					visited.add(child.id);
					next.push({
						id: child.id,
						agentId: child.agentId,
						projectId: child.projectId,
						parentThreadId: parent.id,
					});
				}
			}
			descendants.push(...next);
			level = next;
		}
		return descendants;
	}

	/**
	 * Cancel the latest turn of the root session when any session of the tree
	 * runs. The cancel also stops the background jobs of the root session,
	 * which run the child sessions.
	 */
	private async stopRunningTurn(
		session: SessionRef,
		tree: SessionRef[],
		userId: string,
	): Promise<void> {
		let running = false;
		for (const thread of tree) {
			try {
				const stop = await this.messageQueue.prepareSessionStop(thread.id, { preserveInput: true });
				if (stop.executionIds.length > 0) running = true;
			} catch (error) {
				if (!(error instanceof NotFoundError)) throw error;
			}
		}
		if (!running) return;
		const latest = await this.executionRepository.findLatestByThreadId(session.id);
		if (!latest) return;
		await this.chatExecutionService.requestCancel({
			projectId: session.projectId,
			agentId: session.agentId,
			threadId: session.id,
			executionId: latest.id,
			userId,
			surface: 'system',
		});
	}

	/** Delete a session with its sandbox. The caller checks ownership. */
	private async deleteOwnedThread(thread: SessionRef, userId: string): Promise<void> {
		const afterDeletion = await this.prepareThreadDeletion(thread, userId);
		const deleted = await this.executionService.deleteThread(
			thread.projectId,
			thread.agentId,
			thread.id,
			userId,
		);
		if (!deleted) throw new NotFoundError('Session not found');
		await this.destroyThreadWorkspace(thread.agentId, thread.id, userId);
		if (!afterDeletion) return;
		try {
			await afterDeletion();
		} catch (error) {
			this.logger.warn('System agent cleanup after thread deletion failed', {
				agentId: thread.agentId,
				threadId: thread.id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Let the provider read the thread state that the deletion removes. A failure is logged. */
	private async prepareThreadDeletion(
		thread: SessionRef,
		userId: string,
	): Promise<SystemAgentAfterThreadDeletion | undefined> {
		const provider = this.registry.get(thread.agentId);
		if (!provider?.onBeforeThreadDeletion) return undefined;
		try {
			return await provider.onBeforeThreadDeletion({
				agentId: thread.agentId,
				threadId: thread.id,
				projectId: thread.projectId,
				userId,
				memory: this.n8nMemory.getImplementation(thread.agentId),
			});
		} catch (error) {
			this.logger.warn('System agent preparation for thread deletion failed', {
				agentId: thread.agentId,
				threadId: thread.id,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	/**
	 * Delete the sandbox of a deleted thread through the workspace source of
	 * the provider. A host that deletes threads on its own path calls this too.
	 * A failure is logged: the thread is already gone.
	 */
	async destroyThreadWorkspace(agentId: string, threadId: string, userId?: string): Promise<void> {
		const source = this.registry.get(agentId)?.workspace;
		if (!source?.destroy) return;
		try {
			await source.destroy({ agentId, threadId, ...(userId ? { userId } : {}) });
		} catch (error) {
			this.logger.warn('System agent workspace destroy failed', { agentId, threadId, error });
		}
	}

	async getStatus(thread: AgentExecutionThread): Promise<{
		status: SystemAgentThreadStatus;
		latestExecutionId: string | null;
		checkpoint: SerializableAgentState | null;
	}> {
		const { status, checkpoint } = await this.resolveStatus(thread);
		const latest = await this.executionRepository.findLatestByThreadId(thread.id);
		return { status, latestExecutionId: latest?.id ?? null, checkpoint };
	}

	/**
	 * A queued message (for example a hidden follow-up turn) counts as running,
	 * so the thread is not idle between a turn and its follow-up. An open
	 * suspension still wins: the queue waits for the user to answer it.
	 */
	private async resolveStatus(
		thread: AgentExecutionThread,
		ctx: OperationContext = {},
	): Promise<{
		status: SystemAgentThreadStatus;
		checkpoint: SerializableAgentState | null;
	}> {
		const { running, suspendedCheckpoint } = await this.conversationState.inspect(
			thread.agentId,
			thread.id,
			ctx,
		);
		if (running) return { status: 'running', checkpoint: null };
		if (suspendedCheckpoint) return { status: 'suspended', checkpoint: suspendedCheckpoint };
		const queued = await this.messageQueue.hasQueuedMessages(thread.id, ctx);
		return { status: queued ? 'running' : 'idle', checkpoint: null };
	}

	/**
	 * Token usage of every turn in the thread, for usage and cost readers. Each
	 * turn lists its delegated runs (they record their own executions in child
	 * threads) and the sum of its own and their usage.
	 */
	async getUsage(thread: AgentExecutionThread): Promise<AgentThreadUsageResponse> {
		const turns = await this.executionRepository.findUsageByThreadId(thread.id);
		const children = await this.executionRepository.findChildUsageByParentIds(
			turns.map((turn) => turn.id),
		);
		const childrenByParent = new Map<string, AgentExecutionUsageEntry[]>();
		for (const row of children) {
			if (row.parentExecutionId === null) continue;
			const entries = childrenByParent.get(row.parentExecutionId) ?? [];
			entries.push(toUsageEntry(row));
			childrenByParent.set(row.parentExecutionId, entries);
		}
		const executions = turns.map((turn) => {
			const own = toUsageEntry(turn);
			const children = childrenByParent.get(turn.id) ?? [];
			return { ...own, descendants: children, total: sumUsage([own, ...children]) };
		});
		return { executions, total: sumUsage(executions.map((turn) => turn.total)) };
	}

	// ── Messages ─────────────────────────────────────────────────────────────

	/**
	 * Queue a message. The queue starts it when the conversation is idle.
	 * While a turn runs, the caller can steer the queued message into it.
	 * A `hidden` message is a machine turn: it stays out of the transcript.
	 */
	async sendMessage(
		params: SystemMessageInput & { agentId: string; user: User; threadId: string },
	) {
		const thread = await this.getUsableThread(params.agentId, params.user, params.threadId);
		return await this.messageQueue.enqueue(this.queueInput(thread, params.user, params));
	}

	/**
	 * Steer a queued message into the running turn. Returns false when no turn
	 * accepts steering; the message then waits in the queue.
	 */
	async steerIntoRunningTurn(
		thread: AgentExecutionThread,
		user: User,
		queueId: string,
	): Promise<boolean> {
		const execution = await this.executionRepository.findSteerable(thread.id);
		if (!execution) return false;
		try {
			await this.messageQueue.steer({
				projectId: thread.projectId,
				agentId: thread.agentId,
				threadId: thread.id,
				userId: user.id,
				queueId,
				executionId: execution.id,
				kind: 'system',
			});
			return true;
		} catch (error) {
			this.logger.debug('Could not steer system agent message', { threadId: thread.id, error });
			return false;
		}
	}

	/**
	 * Run a claimed system-agent message. The queue consumer calls this after
	 * it checked the runtime floor for the thread owner.
	 */
	async consume(
		claim: ClaimedAgentMessage,
		user: User,
		signal: AbortSignal,
		send: (event: AgentSseEvent) => void,
	): Promise<void> {
		const { thread, admission, payload } = claim;
		if (payload.kind !== 'system') return;
		const provider = this.getProvider(thread.agentId);
		signal.throwIfAborted();
		const { resourceId } = payload;
		const attachments = payload.attachments ?? [];
		const hostEvents = this.createHostEventChannel(thread, send);
		const workspace = await this.acquireWorkspace(provider, thread, user);
		const turnExecution: TurnExecution = { id: admission.executionId };
		const controller = new AbortController();
		// Until the runtime takes the turn, the claim signal (Stop, lost ownership) stops provider setup.
		// The runtime then links the claim signal itself, so the link ends with setup.
		const stopSetup = () => controller.abort(signal.reason);
		signal.addEventListener('abort', stopSetup, { once: true });
		// A Stop while the workspace was acquired fired before the listener existed.
		if (signal.aborted) stopSetup();
		let handle: SystemAgentTurnHandle;
		try {
			handle = await this.prepareOrRelease(
				workspace,
				hostEvents,
				controller.signal,
				thread,
				{ provider, user },
				async () => {
					return await provider.prepareTurn({
						type: 'start',
						user,
						thread,
						resourceId,
						abortSignal: controller.signal,
						...(workspace ? { workspace: workspace.lease } : {}),
						...this.turnStateOf(thread),
						emitHostEvent: hostEvents.emit,
						emitTransientHostEvent: hostEvents.emitTransient,
						...this.threadFilesOf(thread, resourceId),
						...(await this.sandboxFilesOf(provider, thread, resourceId)),
						cloudBrowserSupported: this.cloudBrowserSupportedFor(provider),
						...this.backgroundJobsOf(provider, thread, user, resourceId, turnExecution),
						executionId: admission.executionId,
						message: payload.message,
						attachments,
						readAttachment: async (ref) =>
							await this.readTurnAttachment(thread, resourceId, attachments, ref),
						options: payload.options ?? {},
					});
				},
			);
		} finally {
			signal.removeEventListener('abort', stopSetup);
		}
		const text = handle.input ?? payload.message;
		const input =
			attachments.length > 0 && typeof text === 'string'
				? buildInboundUserMessage(text, attachments)
				: text;
		await this.runTurn({
			thread,
			resourceId,
			handle,
			workspace,
			hostEvents,
			send,
			controller,
			admission,
			backgroundJobSignal: payload.backgroundJobSignal,
			prepare: async () => ({
				type: 'start',
				input,
				options: {
					...(await this.tracingOptionsOf(provider, thread, user, handle, claim.recording.source)),
					...runOptionsOf(handle),
					persistence: { threadId: thread.id, resourceId, hostMetadata: handle.hostMetadata },
					// The claim signal stops the turn only until the runtime admits it.
					abortSignal: signal,
				},
				recording: claim.recording,
			}),
		});
	}

	/**
	 * Resume a suspended tool call. Runs the continuation in the background:
	 * `done` settles when the turn ends and logs a failure instead of rejecting.
	 */
	async resume(params: ResumeParams): Promise<ResumeHandle> {
		const resumed = await this.startResume(params);
		const done = resumed.done.catch((error: unknown) => {
			this.logger.warn('System agent resume failed', { threadId: params.threadId, error });
		});
		return { ...resumed, done };
	}

	/** Start a resume. `done` rejects when the turn fails. */
	private async startResume(params: ResumeParams): Promise<ResumeHandle> {
		const thread = await this.getUsableThread(params.agentId, params.user, params.threadId);
		const provider = this.getProvider(params.agentId);
		const checkpoint = await this.checkpointStorage.findSuspendedForThread(
			thread.agentId,
			thread.id,
		);
		const openToolCalls = Object.values(checkpoint?.pendingToolCalls ?? {}).filter(
			(toolCall): toolCall is SuspendedToolCall => toolCall.suspended,
		);
		const pending = openToolCalls.find(
			(toolCall) => params.toolCallId === undefined || toolCall.toolCallId === params.toolCallId,
		);
		// A client run id must name the open suspension, not an earlier run.
		if (!checkpoint || !pending || (params.runId !== undefined && params.runId !== pending.runId)) {
			throw new UserError('This action is no longer waiting for input');
		}
		const { runId } = pending;
		const resourceId = this.resourceIdFor(params.user);
		if (checkpoint.persistence?.resourceId !== resourceId) {
			throw new NotFoundError('Session not found');
		}
		const checkpointHostMetadata = checkpoint.persistence.hostMetadata ?? {};
		const controller = new AbortController();
		const send = params.send ?? (() => {});
		const hostEvents = this.createHostEventChannel(thread, send);
		const workspace = await this.acquireWorkspace(provider, thread, params.user);
		// A resume turn gets its execution when the runtime starts it.
		const turnExecution: TurnExecution = {};
		const handle = await this.prepareOrRelease(
			workspace,
			hostEvents,
			controller.signal,
			thread,
			{ provider, user: params.user },
			async () =>
				await provider.prepareTurn({
					type: 'resume',
					user: params.user,
					thread,
					resourceId,
					abortSignal: controller.signal,
					...(workspace ? { workspace: workspace.lease } : {}),
					...this.turnStateOf(thread),
					emitHostEvent: hostEvents.emit,
					emitTransientHostEvent: hostEvents.emitTransient,
					...this.threadFilesOf(thread, resourceId),
					...(await this.sandboxFilesOf(provider, thread, resourceId)),
					cloudBrowserSupported: this.cloudBrowserSupportedFor(provider),
					...this.backgroundJobsOf(provider, thread, params.user, resourceId, turnExecution),
					runId,
					toolCallId: pending.toolCallId,
					checkpointHostMetadata,
					openSuspensions: openToolCalls.map(({ toolCallId, toolName, suspendPayload }) => ({
						toolCallId,
						toolName,
						suspendPayload,
					})),
					resumeData: params.resumeData,
				}),
		);
		const recording: StartExecutionParams = {
			threadId: thread.id,
			agentId: thread.agentId,
			agentName: thread.agentName,
			projectId: thread.projectId,
			resourceId,
			access: { accessScope: 'user', ownerId: params.user.id },
			userMessage: null,
			sessionMode: 'existing',
			source: SYSTEM_CHAT_SOURCE,
		};
		const done = this.runTurn({
			thread,
			resourceId,
			handle,
			workspace,
			hostEvents,
			send,
			controller,
			onExecutionStarted: (id, threadId, inputMessageIds) => {
				turnExecution.id = id;
				params.onExecutionStarted?.(id, threadId, inputMessageIds);
			},
			prepare: async () => ({
				type: 'resume',
				resumeData: params.resumeData,
				options: {
					...(await this.tracingOptionsOf(provider, thread, params.user, handle, recording.source)),
					...runOptionsOf(handle),
					runId,
					toolCallId: pending.toolCallId,
					hostMetadata: handle.hostMetadata,
				},
				recording,
			}),
		});
		return { runId, toolCallId: pending.toolCallId, done };
	}

	/**
	 * Build the queue input for a message sent through the system-agent chat
	 * route. Creates the session when the client starts a new one.
	 */
	async prepareChatMessage(params: {
		agentId: string;
		user: User;
		/** The working project of a new session. An existing session keeps its own. */
		projectId?: string;
		sessionId?: string;
		message: string;
		messageId?: string;
		clientContext?: Record<string, unknown>;
		storeAttachments?: (
			threadId: string,
			projectId: string,
		) => Promise<StoredAttachmentRef[] | undefined>;
	}): Promise<SystemQueueInput> {
		const { provider, thread } = await this.resolveSession({
			agentId: params.agentId,
			user: params.user,
			projectId: params.projectId,
			threadId: params.sessionId,
		});
		const options =
			(await provider.chatTurnOptions?.(params.user, thread, params.clientContext)) ?? {};
		const attachments = await params.storeAttachments?.(thread.id, thread.projectId);
		return this.queueInput(thread, params.user, {
			message: params.message,
			messageId: params.messageId,
			attachments,
			options,
		});
	}

	/** The queue input of a system message in an existing thread. */
	private queueInput(
		thread: AgentExecutionThread,
		user: User,
		input: SystemMessageInput,
	): SystemQueueInput {
		return {
			agentId: thread.agentId,
			projectId: thread.projectId,
			threadId: thread.id,
			sessionMode: 'existing',
			source: SYSTEM_CHAT_SOURCE,
			payload: {
				kind: 'system',
				userId: user.id,
				message: input.message,
				resourceId: this.resourceIdFor(user),
				...(input.attachments?.length ? { attachments: input.attachments } : {}),
				...(input.messageId ? { messageId: input.messageId } : {}),
				...(input.options ? { options: input.options } : {}),
				...(input.hidden ? { hidden: true } : {}),
				...(input.backgroundJobSignal ? { backgroundJobSignal: input.backgroundJobSignal } : {}),
			},
		};
	}

	/** Resume by run id, for the system-agent chat resume route. Streams to `send`. */
	async resumeRun(params: {
		agentId: string;
		user: User;
		runId: string;
		toolCallId: string;
		resumeData: unknown;
		send: (event: AgentSseEvent) => void;
		onExecutionStarted?: ExecutionStartedCallback;
	}): Promise<void> {
		const provider = this.getProvider(params.agentId);
		const state = await this.checkpointStorage.load(params.runId, params.agentId);
		const threadId = state?.persistence?.threadId;
		if (!threadId) throw new UserError('This action is no longer waiting for input');
		// A failure rejects, so the route can send an error event.
		const { done } = await this.startResume({
			agentId: params.agentId,
			user: params.user,
			threadId,
			runId: params.runId,
			toolCallId: params.toolCallId,
			resumeData: provider.normalizeResumeData
				? provider.normalizeResumeData(params.resumeData)
				: params.resumeData,
			send: params.send,
			onExecutionStarted: params.onExecutionStarted,
		});
		await done;
	}

	/**
	 * Stop the running turn, or cancel the suspended one. It checks thread
	 * ownership only, not the floor: a user who lost access can still stop a turn.
	 */
	async cancel(agentId: string, user: User, threadId: string): Promise<boolean> {
		const thread = await this.getThread(agentId, user, threadId);
		const latest = await this.executionRepository.findLatestByThreadId(thread.id);
		if (!latest) return false;
		return await this.chatExecutionService.requestCancel({
			projectId: thread.projectId,
			agentId,
			threadId: thread.id,
			executionId: latest.id,
			userId: user.id,
			surface: 'system',
			// Background jobs of the thread keep running. The user stops them on their own.
			scope: 'foreground',
		});
	}

	/**
	 * Answers the approval or the user action that a background job of the thread waits for. The job runs on
	 * as the parent turn started it.
	 */
	async resumeBackgroundJob({
		user,
		thread,
		job,
		toolCallId,
		resumeData,
	}: {
		user: User;
		thread: AgentExecutionThread;
		job: AgentBackgroundJob;
		toolCallId: string;
		resumeData: unknown;
	}): Promise<void> {
		if (!job.subAgentId) throw new UserError('This background approval is no longer available');
		const provider = this.getProvider(thread.agentId);
		const answer = provider.normalizeResumeData
			? provider.normalizeResumeData(resumeData)
			: resumeData;
		const card = await this.backgroundRunner.resume(
			job,
			{ token: toolCallId, resumeData: answer },
			this.backgroundRunContextOf(thread, user, job.subAgentId),
		);
		// Only an answer that the job accepted is recorded, as an answer in the chat is.
		try {
			provider.onBackgroundJobCardAnswered?.({ user, thread, card, resumeData: answer });
		} catch (error) {
			this.logger.warn('Failed to record the answer to a background job card', {
				jobId: job.id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** The Agents state of the thread that the provider builds the turn with. */
	private turnStateOf(
		thread: AgentExecutionThread,
	): Pick<SystemAgentStartTurn, 'memory' | 'checkpointStore' | 'sessionGrants'> {
		return {
			memory: this.n8nMemory.getImplementation(thread.agentId),
			checkpointStore: this.checkpointStorage.getStorage(thread.agentId),
			sessionGrants: {
				load: async () => await this.threadGrants.findKeys(thread.id, {}),
				grant: async (key) => await this.threadGrants.grant(thread.id, key, {}),
				revoke: async (key) => await this.threadGrants.revoke(thread.id, key, {}),
			},
		};
	}

	/**
	 * Starts background jobs of the turn with the runner that project agents use.
	 * Only a sub-agent that the provider declares can start.
	 */
	private backgroundJobsOf(
		provider: SystemAgentProvider,
		thread: AgentExecutionThread,
		user: User,
		resourceId: string,
		turnExecution: TurnExecution,
	): Pick<
		SystemAgentStartTurn,
		'startBackgroundJob' | 'listRunningBackgroundJobs' | 'cancelBackgroundJob'
	> {
		return {
			cancelBackgroundJob: async (jobId) => {
				const outcome = await this.backgroundJobService.cancel(thread.id, jobId);
				if (outcome !== 'cancelled') return { outcome };

				try {
					const job = await this.backgroundJobService.findJobOfThread(
						thread.agentId,
						thread.id,
						jobId,
					);
					if (!job?.childThreadId) return { outcome };

					// The end of the run releases the browser and nothing waits for it. Wait here, so the
					// provider has the login results when the caller gets the outcome.
					await this.cloudBrowserSessions.release(job.childThreadId);
					return { outcome, jobThreadId: job.childThreadId };
				} catch (error) {
					// The job is already cancelled, so the cancel does not fail.
					this.logger.warn('Failed to release the browser of a cancelled background job', {
						agentId: thread.agentId,
						threadId: thread.id,
						error: error instanceof Error ? error.message : String(error),
					});
					return { outcome };
				}
			},
			listRunningBackgroundJobs: async () => {
				try {
					const jobs = await this.backgroundJobService.listCurrentGroupForThread(
						thread.agentId,
						thread.id,
						{ includePaused: true },
					);
					return jobs
						.filter(({ status }) => ['running', 'suspended', 'paused'].includes(status))
						.map((job) => ({
							id: job.id,
							title: job.title,
							cloudBrowserState: this.cloudBrowserStateOf(job),
						}));
				} catch (error) {
					// The list only informs the agent, so the turn continues without it.
					this.logger.warn('Failed to list the running background jobs of a system agent thread', {
						agentId: thread.agentId,
						threadId: thread.id,
						error: error instanceof Error ? error.message : String(error),
					});
					return [];
				}
			},
			startBackgroundJob: async ({
				subAgentId,
				title,
				goal,
				context,
				cloudBrowserAllowedCredentials,
			}) => {
				const subAgent = provider.subAgents?.find(({ id }) => id === subAgentId);
				if (!subAgent) {
					throw new NotFoundError(`"${subAgentId}" is not a sub-agent of this agent`);
				}

				// The first job makes the row, so instances that never start a job have none.
				await this.agentRegistrationService.ensureInstanceAgent(
					subAgent.id,
					subAgent.name,
					subAgent.config,
					'first-use',
				);

				const receipt = await this.backgroundRunner.spawn(
					{
						subAgentId,
						source: { agentId: subAgentId },
						taskName: title,
						goal,
						...(context !== undefined ? { context } : {}),
						parentThreadId: thread.id,
						parentResourceId: resourceId,
						// A sandbox of the sub-agent belongs to this thread only.
						parentSandboxPrincipalHash: hashAgentSandboxPrincipal({
							type: 'project-session',
							projectId: thread.projectId,
							sessionId: thread.id,
						}),
						...(turnExecution.id !== undefined
							? { sourceExecutionId: turnExecution.id, parentExecutionId: turnExecution.id }
							: {}),
					},
					this.backgroundRunContextOf(thread, user, subAgentId),
				);
				// The job needs many steps before it creates a credential, so the list is here in time.
				if (receipt.status === 'started' && cloudBrowserAllowedCredentials) {
					this.cloudBrowserSessions.setAllowedCredentials(
						receipt.childThreadId,
						cloudBrowserAllowedCredentials,
					);
				}
				return receipt;
			},
		};
	}

	/**
	 * What a job with an open cloud browser, or with an open approval for one, does now. Nothing for
	 * any other job. The job status is not enough: a suspended job waits for an approval or for the
	 * user, and a job still runs when the user takes over the browser.
	 */
	private cloudBrowserStateOf({
		updatedAt,
		childThreadId,
		approval,
	}: BackgroundJobWithSuspension): CloudBrowserJobState | undefined {
		if (!childThreadId) return undefined;

		const controlState = this.cloudBrowserSessions.getControlState(childThreadId);
		const browserApproval = cloudBrowserApprovalSchema.safeParse(approval?.suspendPayload).data;

		// The first site approval comes before the browser opens, so there is no control state yet.
		const isBrowserJob = controlState !== undefined || browserApproval !== undefined;
		if (!isBrowserJob) return undefined;

		if (!approval) {
			// An approval does not change who has control, so a job that resumed after one started to
			// work when it resumed. The resume updates the job.
			if (controlState?.status === 'working' && updatedAt > controlState.statusChangedAt) {
				return { ...controlState, statusChangedAt: updatedAt };
			}
			return controlState;
		}

		return {
			status: 'waitingForApproval',
			statusChangedAt: updatedAt,
			hostname: browserApproval?.hostname ?? controlState?.hostname,
		};
	}

	/** How a background job of the thread runs, when it starts and when it resumes. */
	private backgroundRunContextOf(
		thread: AgentExecutionThread,
		user: User,
		subAgentId: string,
	): { projectId: string; parentAgentId: string } & BackgroundSubAgentRunContext {
		return {
			projectId: thread.projectId,
			parentAgentId: thread.agentId,
			credentialProvider: createAgentCredentialProvider(
				this.credentialsService,
				thread.projectId,
				user,
				subAgentId,
			),
			runType: 'production',
			user,
		};
	}

	/** The sandbox files of project agents, with the same caps. Set only when the provider uses them. */
	private async sandboxFilesOf(
		provider: SystemAgentProvider,
		thread: AgentExecutionThread,
		resourceId: string,
	): Promise<Pick<SystemAgentStartTurn, 'sandboxFiles'>> {
		if (!(await provider.usesSandboxFiles?.())) return {};
		return {
			sandboxFiles: {
				maxImportBytes: this.sandboxFiles.maxImportBytes,
				importFiles: async (workspace, files, abortSignal) =>
					await this.sandboxFiles
						.importFilesFrom(
							workspace,
							files,
							async (fileId) => await this.findThreadAttachment(thread, resourceId, fileId),
							abortSignal,
						)
						.catch((error: unknown) => {
							// A check error is for the model. A raw storage or sandbox error is not.
							if (error instanceof UserError || abortSignal?.aborted) throw error;
							this.logger.warn('Failed to import files into the sandbox of a system agent', {
								threadId: thread.id,
								error: error instanceof Error ? error.message : String(error),
							});
							throw new UserError('The files could not be copied to inputs/', { cause: error });
						}),
				storeOutput: async (workspace, path, abortSignal) => {
					const file = await this.sandboxFiles
						.store(
							workspace,
							path,
							{
								agentId: thread.agentId,
								projectId: thread.projectId,
								threadId: thread.id,
								// The reads and the downloads of the system chat find its files by resource.
								resourceId,
							},
							abortSignal,
						)
						.catch((error: unknown) => {
							// A cap or path error is for the model. A raw sandbox error, such as a missing file, is not.
							if (error instanceof UserError || abortSignal?.aborted) throw error;
							this.logger.warn('Failed to store a sandbox file of a system agent', {
								threadId: thread.id,
								path,
								error: error instanceof Error ? error.message : String(error),
							});
							throw new UserError(`"${path}" could not be read from outputs/`, { cause: error });
						});
					return {
						fileId: file.id,
						fileName: file.fileName,
						mimeType: file.mimeType,
						sizeBytes: file.fileSizeBytes,
					};
				},
				listFiles: async () => await this.listThreadFiles(thread, resourceId),
			},
		};
	}

	/** A file of the thread, from the system chat of the thread's owner. `null` for a file of another thread. */
	private async findThreadAttachment(
		thread: AgentExecutionThread,
		resourceId: string,
		fileId: string,
	): Promise<AgentChatAttachment | null> {
		const attachment = await this.attachmentService.getForSystemAgent(
			fileId,
			systemChatFileScope(thread.agentId, resourceId),
		);
		return attachment?.threadId === thread.id ? attachment : null;
	}

	/** Read an attachment of the turn, from the system chat of the thread's owner. */
	private async readTurnAttachment(
		thread: AgentExecutionThread,
		resourceId: string,
		attachments: StoredAttachmentRef[],
		ref: StoredAttachmentRef,
	): Promise<Buffer | undefined> {
		if (!attachments.some((attachment) => attachment.id === ref.id)) return undefined;
		return await (await this.readThreadFile(thread, resourceId, ref.id))?.readContent();
	}

	/** The files of the thread, in the scope that `readThreadFile` reads them. */
	private async listThreadFiles(
		thread: AgentExecutionThread,
		resourceId: string,
	): Promise<SystemAgentListedFile[]> {
		const files = await this.attachmentService.listForSystemAgentThread(
			thread.id,
			systemChatFileScope(thread.agentId, resourceId),
		);
		return files.map((file) => ({
			fileId: file.fileId,
			fileName: file.fileName,
			mimeType: file.mimeType,
			sizeBytes: file.sizeBytes,
			origin:
				file.source === SANDBOX_FILE_SOURCE
					? 'sandbox'
					: file.source === TOOL_FILE_SOURCE
						? 'workflow'
						: 'upload',
			createdAt: file.createdAt,
		}));
	}

	/** Whether the instance can run a cloud browser. Checked only for a provider that can turn it on. */
	private cloudBrowserSupportedFor(provider: Pick<SystemAgentProvider, 'isCloudBrowserEnabled'>) {
		return (
			provider.isCloudBrowserEnabled !== undefined &&
			this.cloudBrowserAvailability.isSupportedOnInstance()
		);
	}

	/** The file reads and writes of a turn, in the system chat of the thread's owner. */
	private threadFilesOf(
		thread: AgentExecutionThread,
		resourceId: string,
	): Pick<SystemAgentStartTurn, 'readFile' | 'readFileBinary' | 'storeWorkflowFile'> {
		return {
			readFile: async (fileId) => await this.readThreadFile(thread, resourceId, fileId),
			readFileBinary: async (fileId) => await this.readThreadFileBinary(thread, resourceId, fileId),
			storeWorkflowFile: async (binary, source, options) =>
				await this.storeWorkflowFile(thread, resourceId, binary, source, options),
		};
	}

	private async readThreadFileBinary(
		thread: AgentExecutionThread,
		resourceId: string,
		fileId: string,
	): Promise<IBinaryData | undefined> {
		const attachment = await this.findThreadAttachment(thread, resourceId, fileId);
		// Storage can prune the bytes while the attachment row stays.
		if (!attachment || !(await this.attachmentService.hasStoredData(attachment))) {
			return undefined;
		}
		return attachmentToBinaryData(attachment);
	}

	/**
	 * Store a binary that a workflow run returned as a file of the thread. A file
	 * of the thread that the run passed on unchanged gives that file, without a copy.
	 * Gives a skipped file when storage fails: the run already happened, so an error
	 * here must not fail the tool call and make the model run it again.
	 */
	private async storeWorkflowFile(
		thread: AgentExecutionThread,
		resourceId: string,
		binary: IBinaryData,
		source: SystemAgentWorkflowFileSource,
		options: { passedOnOnly?: boolean } = {},
	): Promise<SystemAgentStoredWorkflowFile | SystemAgentSkippedFile | undefined> {
		try {
			return await this.storeWorkflowFileOrThrow(thread, resourceId, binary, source, options);
		} catch (error) {
			this.logger.warn('Failed to store a workflow file in the system chat', {
				threadId: thread.id,
				error,
			});
			return { fileName: binary.fileName ?? 'file', reason: 'the file could not be stored' };
		}
	}

	private async storeWorkflowFileOrThrow(
		thread: AgentExecutionThread,
		resourceId: string,
		binary: IBinaryData,
		source: SystemAgentWorkflowFileSource,
		{ passedOnOnly = false }: { passedOnOnly?: boolean },
	): Promise<SystemAgentStoredWorkflowFile | SystemAgentSkippedFile | undefined> {
		// A file of this thread proves access to its bytes.
		const threadFile = binary.id
			? await this.attachmentService.findSystemAgentThreadFileByBinary(
					thread.id,
					binary.id,
					systemChatFileScope(thread.agentId, resourceId),
				)
			: null;
		if (threadFile) {
			// Retention can remove the bytes while the attachment row stays.
			if (!(await this.attachmentService.hasStoredData(threadFile))) {
				return {
					fileName: binary.fileName ?? threadFile.fileName,
					reason: 'the file is no longer stored',
				};
			}
			// A run that renames or retypes the file gets a new file with the new name and type.
			if (binary.fileName === threadFile.fileName && binary.mimeType === threadFile.mimeType) {
				return {
					fileId: threadFile.id,
					fileName: threadFile.fileName,
					mimeType: threadFile.mimeType,
					sizeBytes: threadFile.fileSizeBytes,
					passedOn: true,
				};
			}
		}
		if (passedOnOnly) return undefined;
		if (!threadFile && binary.id) {
			// Execution data can name any stored binary, for example in a Code node, so the
			// id alone does not prove access. Accept only a binary of the workflow that ran,
			// or one granted to the run, as the workflow tools of project agents do.
			try {
				await this.binaryDataAccess.assertIsAllowed(
					binary.id,
					source.workflowId,
					source.grantedBinaryIds,
				);
			} catch {
				this.logger.warn('Refused to store a workflow file of another workflow', {
					threadId: thread.id,
				});
				return {
					fileName: binary.fileName ?? 'file',
					reason: 'the file does not belong to this workflow',
				};
			}
		}
		const stored = await this.fileBridge.adoptBinary(
			binary,
			{
				agentId: thread.agentId,
				projectId: thread.projectId,
				threadId: thread.id,
				// The reads and the downloads of the system chat find its files by resource.
				resourceId,
			},
			undefined,
			// The Assistant can read the same node output many times, so store its files one time.
			{ reuseSameFile: true },
		);
		// The bridge logs a storage error and gives `undefined`.
		return (
			stored ?? { fileName: binary.fileName ?? 'file', reason: 'the file could not be stored' }
		);
	}

	private async readThreadFile(
		thread: AgentExecutionThread,
		resourceId: string,
		fileId: string,
	): Promise<SystemAgentFile | undefined> {
		const attachment = await this.findThreadAttachment(thread, resourceId, fileId);
		if (!attachment) return undefined;
		// The bytes load only on request, so a caller can check the size first.
		return {
			fileName: attachment.fileName,
			mimeType: attachment.mimeType,
			sizeBytes: attachment.fileSizeBytes,
			hasContent: async () => await this.attachmentService.hasStoredData(attachment),
			readContent: async () => {
				try {
					return await streamToBuffer(await this.attachmentService.getStream(attachment));
				} catch (error) {
					// Storage can prune the bytes while the attachment row stays.
					if (error instanceof FileNotFoundError) return undefined;
					throw error;
				}
			},
		};
	}

	/**
	 * Attach the attachment store on every turn. Memory keeps file references,
	 * and without the store a later turn cannot load the files of earlier turns.
	 */
	private attachFileStore(handle: SystemAgentTurnHandle, thread: AgentExecutionThread): void {
		const { provider, name } = handle.agent.snapshot.model;
		const modelId = provider && name ? `${provider}/${name}` : (provider ?? undefined);
		handle.agent.fileStore(
			this.attachmentService.getFileStore(
				{ agentId: thread.agentId, projectId: thread.projectId },
				resolveModelCapabilities(modelId).attachments,
			),
		);
	}

	/**
	 * Get the workspace lease for one turn from the source of the provider.
	 * Returns `undefined` when the provider has no source or the source gives
	 * no lease. A failed acquisition fails the turn before it is prepared.
	 */
	private async acquireWorkspace(
		provider: SystemAgentProvider,
		thread: AgentExecutionThread,
		user: User,
	): Promise<TurnWorkspace | undefined> {
		const source = provider.workspace;
		if (!source) return undefined;
		const scope: SystemAgentWorkspaceScope = {
			agentId: thread.agentId,
			threadId: thread.id,
			projectId: thread.projectId,
			user,
		};
		const lease = await source.acquire(scope);
		if (lease === undefined) return undefined;
		return {
			lease,
			release: async (outcome) => {
				if (!source.release) return;
				try {
					await source.release(scope, lease, outcome);
				} catch (error) {
					this.logger.warn('System agent workspace release failed', {
						threadId: thread.id,
						error,
					});
				}
			},
		};
	}

	/**
	 * Prepare a turn and attach its file store. When this fails, release the
	 * lease before the error goes up, so that the source does not keep a lease
	 * for a turn that never ran. The error goes up in the form that the
	 * provider's `formatSetupError` gives.
	 */
	private async prepareOrRelease(
		workspace: TurnWorkspace | undefined,
		hostEvents: SystemAgentHostEventChannel,
		signal: AbortSignal,
		thread: AgentExecutionThread,
		setup: { provider: SystemAgentProvider; user: User },
		prepare: () => Promise<SystemAgentTurnHandle>,
	): Promise<SystemAgentTurnHandle> {
		try {
			const handle = await prepare();
			this.attachFileStore(handle, thread);
			return handle;
		} catch (error) {
			hostEvents.close();
			await workspace?.release({ status: signal.aborted ? 'cancelled' : 'errored', error });
			if (signal.aborted) throw error;
			const formatted = await this.formatSetupError(setup.provider, setup.user, thread, error);
			throw formatted ? new AgentFormattedTurnError(formatted, error) : error;
		}
	}

	/**
	 * The user-facing form of an error that `prepareTurn` threw, from the
	 * provider hook. Follows the same rules as `formatTurnError`.
	 */
	private async formatSetupError(
		provider: SystemAgentProvider,
		user: User,
		thread: AgentExecutionThread,
		error: unknown,
	): Promise<FormattedTurnError | undefined> {
		if (!provider.formatSetupError || chatErrorCode(error) !== undefined) return undefined;
		try {
			const formatted = await provider.formatSetupError(user, error);
			return formatted?.message ? formatted : undefined;
		} catch (formatError) {
			this.logger.warn('System agent setup error formatter failed', {
				threadId: thread.id,
				error: formatError,
			});
			return undefined;
		}
	}

	/**
	 * The host event channel of one turn. It sends to the same stream as the
	 * turn, and the turn recorder records its events.
	 */
	private createHostEventChannel(
		thread: AgentExecutionThread,
		send: (event: AgentSseEvent) => void,
	): SystemAgentHostEventChannel {
		return new SystemAgentHostEventChannel(send, (name) => {
			this.logger.debug('System agent host event after the turn settled was dropped', {
				threadId: thread.id,
				name,
			});
		});
	}

	/**
	 * Run a prepared turn under `controller`, the controller the provider got
	 * the signal of. A cancel aborts it, and the abort signal in the run
	 * options of the handle stops the turn at any time.
	 */
	private async runTurn({
		thread,
		resourceId,
		handle,
		workspace,
		hostEvents,
		send,
		controller,
		admission,
		backgroundJobSignal,
		onExecutionStarted,
		prepare,
	}: {
		thread: AgentExecutionThread;
		/** The system chat memory resource of the thread owner. */
		resourceId: string;
		handle: SystemAgentTurnHandle;
		workspace?: TurnWorkspace;
		hostEvents: SystemAgentHostEventChannel;
		send: (event: AgentSseEvent) => void;
		controller: AbortController;
		/** Set when the queue admitted the turn. A resume admits its own turn. */
		admission?: AgentExecutionAdmission;
		/** Only a hidden turn that reports ended jobs has one. */
		backgroundJobSignal?: AgentBackgroundJobSignal;
		onExecutionStarted?: ExecutionStartedCallback;
		prepare: () => Promise<AgentTurnRequest>;
	}): Promise<void> {
		let executionId = admission?.executionId;
		let failure: unknown;
		const formatError = this.turnErrorFormatter(handle, thread);
		/** Holds the outcome once the turn settled. */
		const settled: { outcome?: SystemAgentTurnOutcome } = {};
		const settle = async (outcome: SystemAgentTurnOutcome) => {
			settled.outcome = outcome;
			try {
				await handle.onSettled?.(outcome);
			} catch (settleError) {
				this.logger.warn('System agent turn settle hook failed', {
					threadId: thread.id,
					error: settleError,
				});
			}
		};
		const providerSignal = handle.runOptions?.abortSignal;
		const stopTurn = () => controller.abort(providerSignal?.reason);
		if (providerSignal?.aborted) stopTurn();
		else providerSignal?.addEventListener('abort', stopTurn, { once: true });
		const consume = async () => {
			const stream = this.turnExecutionService.execute({
				admittedExecution: admission,
				agentInstance: handle.agent,
				toolRegistry: handle.toolRegistry ?? new Map(),
				mcpServerAttributions: new Map(),
				context: { projectId: thread.projectId, agentId: thread.agentId, threadId: thread.id },
				// The reads of the system chat find the sandbox files of the turn by this resource.
				fileResourceId: resourceId,
				...(backgroundJobSignal ? { backgroundJobSignal } : {}),
				chatSurface: 'system',
				chatController: controller,
				...(handle.onCompletingBoundary
					? { onCompletingBoundary: handle.onCompletingBoundary }
					: {}),
				...(handle.modelCallContext ? { modelCallContext: handle.modelCallContext } : {}),
				onExecutionStarted: (id, threadId, inputMessageIds) => {
					executionId = id;
					try {
						handle.onExecutionStarted?.(id);
					} catch (error) {
						this.logger.warn('System agent execution-started hook failed', {
							threadId: thread.id,
							error,
						});
					}
					onExecutionStarted?.(id, threadId, inputMessageIds);
				},
				onRecorderCreated: (recorder) => hostEvents.attach(recorder),
				// The settle hook runs before the record is final, so that the
				// events it emits are stored with the turn.
				onBeforeFinalize: async (outcome) => {
					await settle(outcome);
					hostEvents.close();
				},
				prepare,
				formatError,
			});
			for await (const chunk of stream) {
				// The turn service stores the formatted error but yields the raw chunk.
				const formatted = chunk.type === 'error' ? await formatError(chunk.error) : undefined;
				if (formatted) {
					send({
						type: 'error',
						message: formatted.message,
						...(formatted.code ? { errorCode: formatted.code } : {}),
					});
				} else {
					emitChunkEvents(chunk, send);
				}
				handle.onChunk?.(chunk);
			}
		};
		try {
			if (handle.withTurnContext) await handle.withTurnContext(consume);
			else await consume();
		} catch (caught) {
			failure = caught;
			const formatted = await formatError(caught);
			// The queue consumer and the resume relay send the thrown error to the client.
			// Carry the formatted text and code, so that the live view matches the stored error.
			if (formatted) throw new AgentFormattedTurnError(formatted, caught);
			throw caught;
		} finally {
			providerSignal?.removeEventListener('abort', stopTurn);
			// The turn record is final here. A later event cannot be stored.
			hostEvents.close();
			// The runtime settles every turn that has an execution record. A turn
			// that failed or stopped before it had one settles here.
			if (!settled.outcome) {
				await settle({
					status: controller.signal.aborted ? 'cancelled' : 'errored',
					executionId,
					...(failure !== undefined ? { error: failure } : {}),
				});
			}
			if (settled.outcome) await workspace?.release(settled.outcome);
			// Like Preview, only a completed turn sends `done`. An error has its own event.
			if (settled.outcome?.status === 'completed') {
				send({ type: 'done', sessionId: thread.id, executionId: executionId ?? '' });
			}
		}
	}

	/**
	 * The error formatter of one turn. It calls the provider hook once per
	 * error: the turn service stores the result, and the live event reuses it.
	 */
	private turnErrorFormatter(
		handle: SystemAgentTurnHandle,
		thread: AgentExecutionThread,
	): (error: unknown) => Promise<FormattedTurnError | undefined> {
		const results = new Map<unknown, Promise<FormattedTurnError | undefined>>();
		return async (error) => {
			let result = results.get(error);
			if (!result) {
				result = this.formatTurnError(handle, thread, error);
				results.set(error, result);
			}
			return await result;
		};
	}

	/**
	 * The user-facing form of a turn error from the provider hook. Returns
	 * `undefined` to keep the raw error: when there is no hook, when the hook
	 * gives no text, when the hook throws, or when the error already has a
	 * client error code.
	 */
	private async formatTurnError(
		handle: SystemAgentTurnHandle,
		thread: AgentExecutionThread,
		error: unknown,
	): Promise<FormattedTurnError | undefined> {
		if (!handle.formatError || chatErrorCode(error) !== undefined) return undefined;
		try {
			const formatted = await handle.formatError(error);
			return formatted?.message ? formatted : undefined;
		} catch (formatError) {
			this.logger.warn('System agent error formatter failed', {
				threadId: thread.id,
				error: formatError,
			});
			return undefined;
		}
	}
}

function toUsageEntry(row: AgentExecutionUsageRow): AgentExecutionUsageEntry {
	return {
		executionId: row.id,
		threadId: row.threadId,
		parentExecutionId: row.parentExecutionId,
		status: row.status,
		model: row.model,
		startedAt: row.startedAt?.toISOString() ?? null,
		stoppedAt: row.stoppedAt?.toISOString() ?? null,
		duration: row.duration,
		promptTokens: row.promptTokens,
		completionTokens: row.completionTokens,
		totalTokens: row.totalTokens,
		cacheReadTokens: row.cacheReadTokens,
		cacheWriteTokens: row.cacheWriteTokens,
		cost: row.cost,
	};
}

const USAGE_FIELDS = [
	'promptTokens',
	'completionTokens',
	'totalTokens',
	'cacheReadTokens',
	'cacheWriteTokens',
	'cost',
] as const satisfies ReadonlyArray<keyof AgentExecutionUsage>;

/** Sums each field. A field stays null when no entry reported it, so zero and missing differ. */
function sumUsage(entries: AgentExecutionUsage[]): AgentExecutionUsage {
	const total: AgentExecutionUsage = {
		promptTokens: null,
		completionTokens: null,
		totalTokens: null,
		cacheReadTokens: null,
		cacheWriteTokens: null,
		cost: null,
	};
	for (const entry of entries) {
		for (const field of USAGE_FIELDS) {
			const value = entry[field];
			if (value !== null) total[field] = (total[field] ?? 0) + value;
		}
	}
	return total;
}
