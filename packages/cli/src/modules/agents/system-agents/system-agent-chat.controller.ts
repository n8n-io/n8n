import {
	type AgentBackgroundJobsResponse,
	AgentChatCancelDto,
	type CloudBrowserLiveView,
	type CloudBrowserLoginToSave,
	type CloudBrowserReturnControlResponse,
	SystemAgentChatMessageDto,
	type AgentChatMessagesResponse,
	AgentChatQueueReorderDto,
	type AgentChatQueueResponse,
	type AgentSessionFilesResponse,
	AgentChatQueueSteerDto,
	SystemAgentChatQueueUpdateDto,
	AgentChatResumeDto,
	CloudBrowserReturnControlDto,
	type AgentThreadUsageResponse,
	ListSystemAgentThreadsQueryDto,
	AgentChatMessagesQueryDto,
	RenameSystemAgentThreadDto,
	SystemAgentChatQueryDto,
	type SystemAgentThreadSummary,
	type SystemAgentThreadsResponse,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Middleware,
	Param,
	Patch,
	Post,
	Query,
	RestController,
} from '@n8n/decorators';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type { NextFunction, Response } from 'express';

import { sendErrorResponse } from '@/response-helper';

import { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import { AgentChatExecutionService } from '../agent-chat-execution.service';
import { AgentChatRelayService } from '../agent-chat-relay.service';
import { AgentExecutionOrchestratorService } from '../agent-execution-orchestrator.service';
import { AgentExecutionService } from '../agent-execution.service';
import { AgentMemoryTraceService } from '../agent-memory-trace.service';
import { AgentMessageQueueService } from '../agent-message-queue.service';
import type { FlushableResponse } from '../agent-sse-stream';
import { AgentBackgroundJobService } from '../background/agent-background-job.service';
import { toBackgroundJobsResponse } from '../background/background-jobs-response';
import { BACKGROUND_APPROVAL_RUN_PREFIX } from '../background/sub-agent-background-state';
import { CloudBrowserSessionManager } from '../cloud-browser/cloud-browser-session-manager';
import type { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentExecutionThreadKeyset } from '../repositories/agent-execution-thread.repository';
import { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import { N8nMemory } from '../integrations/n8n-memory';
import { SYSTEM_CHAT_SOURCE, systemChatFileScope } from '../utils/agent-thread-access';
import { isOlderChatHistoryPage, parseChatHistoryPage } from '../utils/chat-history-page';
import { ownCheckpoint, threadMessagesResponse } from '../utils/messages-envelope';
import { parseThreadListLimit } from '../utils/parse-thread-list-limit';
import { toThreadDetailResponse } from '../utils/thread-detail-response';
import {
	AgentWakeupTimerService,
	toAgentWakeupTimerDto,
} from '../scheduling/agent-wakeup-timer.service';
import { SystemAgentExecutionService } from './system-agent-execution.service';

const ACTIVE_JOB_STATUSES: ReadonlySet<AgentBackgroundJob['status']> = new Set([
	'running',
	'suspended',
	'paused',
]);

/**
 * Chat routes of code-defined system agents. They are not project routes: the
 * working project comes from the thread, or from the `projectId` query for a
 * new session. So the routes take no `@ProjectScope` decorator, and the
 * project-agent routes keep their `agent:execute` guards unchanged.
 *
 * `SystemAgentExecutionService` checks access on every route: thread
 * ownership, and for routes that read or continue a conversation also the
 * runtime floor (`project:read` on the working project) and the provider's
 * own checks. Listing threads also runs the provider's user checks, but not
 * the project checks. Stopping a turn and deleting a thread need thread
 * ownership only.
 */
@RestController('/agents/system')
export class SystemAgentChatController {
	constructor(
		private readonly systemAgents: SystemAgentExecutionService,
		private readonly chatRelay: AgentChatRelayService,
		private readonly messageQueue: AgentMessageQueueService,
		private readonly chatExecutionService: AgentChatExecutionService,
		private readonly orchestrator: AgentExecutionOrchestratorService,
		private readonly checkpointStorage: N8NCheckpointStorage,
		private readonly attachments: AgentChatAttachmentService,
		private readonly memory: N8nMemory,
		private readonly executionService: AgentExecutionService,
		private readonly memoryTrace: AgentMemoryTraceService,
		private readonly backgroundJobService: AgentBackgroundJobService,
		private readonly cloudBrowserSessions: CloudBrowserSessionManager,
		private readonly wakeupTimerService?: AgentWakeupTimerService,
	) {}

	/** Stop and delete check only ownership, so check visibility before every chat route. */
	@Middleware()
	checkVisibility(
		req: AuthenticatedRequest<{ agentId: string }>,
		res: Response,
		next: NextFunction,
	) {
		const { agentId } = req.params;
		if (!this.systemAgents.isUserFacing(agentId)) {
			sendErrorResponse(res, new NotFoundError(`Agent "${agentId}" not found`));
			return;
		}
		next();
	}

	private async listPendingWakeupDtos(threadId: string) {
		if (!this.wakeupTimerService) return undefined;
		try {
			const timers = await this.wakeupTimerService.listPendingForThread(threadId);
			return timers.length > 0 ? timers.map(toAgentWakeupTimerDto) : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * Queue a message. An existing session keeps its working project. A new
	 * session needs `projectId` in the query.
	 */
	@Post('/:agentId/chat', { usesTemplates: true })
	async chat(
		req: AuthenticatedRequest,
		res: FlushableResponse,
		@Param('agentId') agentId: string,
		@Body payload: SystemAgentChatMessageDto,
		@Query { projectId }: SystemAgentChatQueryDto,
	) {
		const { message, sessionId, messageId, attachments, clientContext } = payload;
		await this.chatRelay.relayQueuedMessage(
			res,
			async () =>
				await this.systemAgents.prepareChatMessage({
					agentId,
					user: req.user,
					projectId,
					// Keep a client session ID for a new session, so a retry stays a duplicate.
					sessionId,
					message,
					messageId,
					clientContext,
					storeAttachments: async (threadId, projectId) =>
						await this.chatRelay.storeChatAttachments({
							attachments,
							agentId,
							projectId,
							threadId,
							resourceId: this.systemAgents.resourceIdFor(req.user),
							source: SYSTEM_CHAT_SOURCE,
						}),
				}),
		);
	}

	/**
	 * One page of the user's own threads with the agent, newest first. `search`
	 * matches the title, and `cursor` is the `nextCursor` of the previous page.
	 * It runs the provider's user checks but not the project checks: the list
	 * shows a thread in a project that the user can no longer read, but opening
	 * it runs the floor.
	 * The list shows the title and the first message of the thread. The user
	 * wrote that message, and the title is generated from it.
	 */
	@Get('/:agentId/threads')
	async listThreads(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('agentId') agentId: string,
		@Query { limit, cursor, search }: ListSystemAgentThreadsQueryDto,
	): Promise<SystemAgentThreadsResponse> {
		const page = await this.systemAgents.listThreads(agentId, req.user, {
			limit: parseThreadListLimit(limit),
			...(search ? { search } : {}),
			...(cursor ? { before: decodeThreadCursor(cursor) } : {}),
		});
		const last = page.threads.at(-1);
		const [metadata, previews] = await Promise.all([
			this.memory.getThreadsMetadata(page.threads.map(({ id }) => id)),
			this.executionService.findFirstMessagePreviews(page.threads),
		]);
		return {
			data: page.threads.map((thread) =>
				toThreadSummary(thread, metadata.get(thread.id), previews.get(thread.id)),
			),
			nextCursor: page.hasMore && last ? encodeThreadCursor(last) : null,
		};
	}

	/** One of the user's own threads with the agent. Opening it runs the access floor. */
	@Get('/:agentId/threads/:threadId')
	async getThread(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
	): Promise<SystemAgentThreadSummary> {
		const { agentId, threadId } = req.params;
		const thread = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const [metadata, previews] = await Promise.all([
			this.memory.getThreadsMetadata([thread.id]),
			this.executionService.findFirstMessagePreviews([thread]),
		]);
		return toThreadSummary(thread, metadata.get(thread.id), previews.get(thread.id));
	}

	/**
	 * The session timeline of one of the user's own threads with the agent:
	 * the thread, its executions and its memory trace. Opening it runs the
	 * access floor. The project route of the timeline loads project agents only.
	 */
	@Get('/:agentId/threads/:threadId/detail')
	async getThreadDetail(req: AuthenticatedRequest<{ agentId: string; threadId: string }>) {
		const { agentId, threadId } = req.params;
		const { projectId } = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const detail = await this.executionService.getThreadDetail(
			threadId,
			projectId,
			agentId,
			req.user.id,
		);
		if (!detail) throw new NotFoundError('Session not found');
		const memory = await this.memoryTrace.getThreadMemory({
			agentId,
			projectId,
			userId: req.user.id,
			threadId,
			executions: detail.executions,
		});
		return toThreadDetailResponse(detail, { userId: req.user.id, isSystemAgent: true, memory });
	}

	/** Rename one of the user's own threads with the agent. Renaming runs the access floor. */
	@Patch('/:agentId/threads/:threadId')
	async renameThread(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('threadId') threadId: string,
		@Body payload: RenameSystemAgentThreadDto,
	) {
		await this.systemAgents.updateThread(agentId, req.user, threadId, { title: payload.title });
		return { success: true };
	}

	@Post('/:agentId/chat/resume', { usesTemplates: true })
	async chatResume(
		req: AuthenticatedRequest,
		res: FlushableResponse,
		@Param('agentId') agentId: string,
		@Body payload: AgentChatResumeDto,
	) {
		await this.chatRelay.relayResume(
			res,
			async ({ send, onExecutionStarted }) =>
				await this.systemAgents.resumeRun({
					agentId,
					user: req.user,
					runId: payload.runId,
					toolCallId: payload.toolCallId,
					resumeData: payload.resumeData,
					send,
					onExecutionStarted,
				}),
		);
	}

	/** Stop a running turn. Only the thread owner can stop it. */
	@Delete('/:agentId/chat/:threadId/executions/:executionId')
	async cancelChatExecution(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('threadId') threadId: string,
		@Param('executionId') executionId: string,
		@Query payload: AgentChatCancelDto = {},
	) {
		const thread = await this.systemAgents.getThread(agentId, req.user, threadId);
		const suspendedHostMetadata = await this.systemAgents.findSuspendedHostMetadata(
			agentId,
			thread.id,
		);
		const cancelRequested = await this.chatExecutionService.requestCancel({
			projectId: thread.projectId,
			agentId,
			threadId: thread.id,
			executionId,
			userId: req.user.id,
			surface: 'system',
			...(payload.scope ? { scope: payload.scope } : {}),
		});
		if (cancelRequested) {
			await this.systemAgents.reportUserStoppedTurn({
				agentId,
				threadId: thread.id,
				userId: req.user.id,
				...(suspendedHostMetadata ? { suspendedHostMetadata } : {}),
			});
		}
		return { cancelRequested };
	}

	/** Cancel a suspended run of the user. */
	@Delete('/:agentId/chat/runs/:runId')
	async cancelChatRun(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('runId') runId: string,
		@Query payload: AgentChatCancelDto = {},
	) {
		this.systemAgents.assertRegistered(agentId);
		const threadId = await this.systemAgents.findThreadIdOfRun(agentId, req.user, runId);
		const suspendedHostMetadata = threadId
			? await this.systemAgents.findSuspendedHostMetadata(agentId, threadId)
			: undefined;
		const cancelled = await this.orchestrator.cancelChatRun({
			agentId,
			runId,
			resourceId: this.systemAgents.resourceIdFor(req.user),
			...(payload.scope === 'foreground' ? { cancelBackgroundJobs: false } : {}),
		});
		if (cancelled && threadId) {
			await this.systemAgents.reportUserStoppedTurn({
				agentId,
				threadId,
				userId: req.user.id,
				...(suspendedHostMetadata ? { suspendedHostMetadata } : {}),
			});
		}
		return { cancelled };
	}

	/**
	 * Delete a thread with its executions, memory and stored files. Like a stop,
	 * it needs thread ownership only: a user who lost access can still delete
	 * their own conversation.
	 */
	@Delete('/:agentId/chat/:threadId')
	async deleteChatThread(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('agentId') agentId: string,
		@Param('threadId') threadId: string,
	) {
		await this.systemAgents.deleteThread(agentId, req.user, threadId);
		return { success: true };
	}

	@Get('/:agentId/chat/:threadId/messages')
	async getChatMessages(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
		_res: Response,
		@Query query: AgentChatMessagesQueryDto = {},
	): Promise<AgentChatMessagesResponse> {
		const { agentId, threadId } = req.params;
		const page = parseChatHistoryPage(query);
		const thread = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const history = await this.orchestrator.getConversationHistory({
			threadId: thread.id,
			projectId: thread.projectId,
			agentId,
			userId: req.user.id,
			page,
		});
		if (isOlderChatHistoryPage(page)) return threadMessagesResponse(history, null);
		const checkpoint = await this.checkpointStorage.findSuspendedForThread(agentId, thread.id);
		return threadMessagesResponse(
			history,
			ownCheckpoint(checkpoint, this.systemAgents.resourceIdFor(req.user)),
		);
	}

	@Get('/:agentId/chat/attachments/:attachmentId')
	async getChatAttachment(
		req: AuthenticatedRequest<{ agentId: string; attachmentId: string }>,
		res: Response,
	) {
		const { agentId, attachmentId } = req.params;
		this.systemAgents.assertRegistered(agentId);
		const attachment = await this.attachments.getForSystemAgent(
			attachmentId,
			systemChatFileScope(agentId, this.systemAgents.resourceIdFor(req.user)),
		);
		if (!attachment) {
			throw new NotFoundError(`Attachment "${attachmentId}" not found`);
		}
		await this.systemAgents.getUsableThread(agentId, req.user, attachment.threadId);
		await this.chatRelay.streamAttachment(attachment, res);
	}

	/**
	 * The files of one of the user's own threads, for the session files list:
	 * uploads and files from the sandbox. A new session has no thread before its
	 * first message, so it has no files. The list uses the scope of the download
	 * route, so each listed file can be downloaded.
	 */
	@Get('/:agentId/chat/:threadId/files')
	async getSessionFiles(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
	): Promise<AgentSessionFilesResponse> {
		const { agentId, threadId } = req.params;
		const thread = await this.systemAgents.findUsableThread(agentId, req.user, threadId);
		if (!thread) return { files: [] };
		const files = await this.attachments.listForSystemAgentThread(
			thread.id,
			systemChatFileScope(agentId, this.systemAgents.resourceIdFor(req.user)),
		);
		return { files };
	}

	/** The background jobs of a session. A new session has no thread before its first message. */
	@Get('/:agentId/chat/:threadId/background-tasks')
	async getBackgroundJobs(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
	): Promise<AgentBackgroundJobsResponse> {
		const { agentId, threadId } = req.params;
		const thread = await this.systemAgents.findUsableThread(agentId, req.user, threadId);
		if (!thread) return { tasks: [] };
		const [jobs, pendingWakeups] = await Promise.all([
			this.backgroundJobService.listCurrentGroupForThread(agentId, thread.id),
			this.listPendingWakeupDtos(thread.id),
		]);
		return toBackgroundJobsResponse(jobs, pendingWakeups);
	}

	/** Cancel all pending wakeup timers for a system agent session. */
	@Post('/:agentId/chat/:threadId/wakeups/cancel')
	async cancelWakeups(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
	): Promise<AgentBackgroundJobsResponse> {
		const { agentId, threadId } = req.params;
		const thread = await this.systemAgents.getThread(agentId, req.user, threadId);
		await this.wakeupTimerService?.cancelAllForThread(thread.id, {
			projectId: thread.projectId,
			agentId,
		});
		const [jobs, pendingWakeups] = await Promise.all([
			this.backgroundJobService.listCurrentGroupForThread(agentId, thread.id),
			this.listPendingWakeupDtos(thread.id),
		]);
		return toBackgroundJobsResponse(jobs, pendingWakeups);
	}

	/**
	 * Cancel one background job. Like a stop, it needs thread ownership only: a
	 * user who lost access can still cancel their own job.
	 */
	@Post('/:agentId/chat/:threadId/background-tasks/:jobId/cancel')
	async cancelBackgroundJob(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; jobId: string }>,
	): Promise<AgentBackgroundJobsResponse> {
		const { agentId, threadId, jobId } = req.params;
		const thread = await this.systemAgents.getThread(agentId, req.user, threadId);
		const outcome = await this.backgroundJobService.cancelForUser(agentId, thread.id, jobId);
		if (outcome === 'not-found') throw new NotFoundError('Background job not found');
		const [jobs, pendingWakeups] = await Promise.all([
			this.backgroundJobService.listCurrentGroupForThread(agentId, thread.id),
			this.listPendingWakeupDtos(thread.id),
		]);
		return toBackgroundJobsResponse(jobs, pendingWakeups);
	}

	/**
	 * Cancel every running background job of the session. A system agent cannot continue a
	 * paused job, so the stop cancels the jobs, and the agent is told, like a Stop on one job.
	 */
	@Post('/:agentId/chat/:threadId/background-tasks/stop')
	async stopBackgroundJobs(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
	): Promise<AgentBackgroundJobsResponse> {
		const { agentId, threadId } = req.params;
		const thread = await this.systemAgents.getThread(agentId, req.user, threadId);
		await this.backgroundJobService.cancelForSession(agentId, thread.id, { wakeParent: true });
		const [jobs, pendingWakeups] = await Promise.all([
			this.backgroundJobService.listCurrentGroupForThread(agentId, thread.id),
			this.listPendingWakeupDtos(thread.id),
		]);
		return toBackgroundJobsResponse(jobs, pendingWakeups);
	}

	/** Answer the approval or the user action that a background job of the session waits for. */
	@Post('/:agentId/chat/:threadId/background-tasks/resume')
	async resumeBackgroundJob(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
		_res: Response,
		@Body payload: AgentChatResumeDto,
	) {
		const { agentId, threadId } = req.params;
		const thread = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const job = payload.runId.startsWith(BACKGROUND_APPROVAL_RUN_PREFIX)
			? await this.backgroundJobService.findJobOfThread(
					agentId,
					thread.id,
					payload.runId.slice(BACKGROUND_APPROVAL_RUN_PREFIX.length),
				)
			: undefined;
		if (!job) throw new BadRequestError('This background approval is no longer available');
		await this.systemAgents.resumeBackgroundJob({
			user: req.user,
			thread,
			job,
			toolCallId: payload.toolCallId,
			resumeData: payload.resumeData,
		});
		return { resumed: true };
	}

	/**
	 * The live view of the cloud browser of a background job. The job runs on its own
	 * thread, so the session is the one of that thread. Only the owner of the chat gets it.
	 * A job that never opened a browser gives `no-session`.
	 */
	@Get('/:agentId/chat/:threadId/background-tasks/:jobId/cloud-browser-live-view')
	async getBackgroundJobCloudBrowserLiveView(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; jobId: string }>,
	): Promise<CloudBrowserLiveView> {
		const { agentId, threadId, jobId } = req.params;
		const thread = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const job = await this.backgroundJobService.findJobOfThread(agentId, thread.id, jobId);
		if (!job) throw new NotFoundError('Background job not found');
		if (!job.childThreadId) return { status: 'no-session' };
		return await this.cloudBrowserSessions.getLiveView(job.childThreadId, req.user.id);
	}

	/**
	 * Give the user control of the cloud browser of a background job, for example to sign in.
	 * While the user has control, the agent cannot use the browser.
	 */
	@Post('/:agentId/chat/:threadId/background-tasks/:jobId/cloud-browser/take-control')
	async takeBackgroundJobCloudBrowserControl(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; jobId: string }>,
	) {
		const { agentId, threadId, jobId } = req.params;
		const thread = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const job = await this.backgroundJobService.findJobOfThread(agentId, thread.id, jobId);
		if (!job) throw new NotFoundError('Background job not found');
		if (!job.childThreadId) throw new NotFoundError('This background task has no open browser');
		const gaveControl = this.cloudBrowserSessions.giveControlToUser(job.childThreadId, req.user.id);
		if (!gaveControl) throw new NotFoundError('This background task has no open browser');
		return { userInControl: true };
	}

	/**
	 * The login that the user can save in the cloud browser of a background job, before they give
	 * control back. It is empty when they cannot save one. Only the user who opened the browser
	 * gets it.
	 */
	@Get('/:agentId/chat/:threadId/background-tasks/:jobId/cloud-browser/login-to-save')
	async getBackgroundJobCloudBrowserLoginToSave(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; jobId: string }>,
	): Promise<CloudBrowserLoginToSave> {
		const { agentId, threadId, jobId } = req.params;
		const thread = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const job = await this.backgroundJobService.findJobOfThread(agentId, thread.id, jobId);
		if (!job) throw new NotFoundError('Background job not found');
		if (!job.childThreadId) return {};
		const loginToSave = await this.cloudBrowserSessions.getLoginToSave(
			job.childThreadId,
			req.user.id,
		);
		if (!loginToSave) return {};
		return {
			domain: loginToSave.domain,
			...(loginToSave.replacesSavedLoginFrom && {
				replacesSavedLoginFrom: loginToSave.replacesSavedLoginFrom.toISOString(),
			}),
		};
	}

	/**
	 * Give control of the cloud browser of a background job back to the agent. When the job
	 * waits for the user, this answers it, so the agent continues. The page can show the job
	 * as running while it already waits, so the server decides.
	 */
	@Post('/:agentId/chat/:threadId/background-tasks/:jobId/cloud-browser/return-control')
	async returnBackgroundJobCloudBrowserControl(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; jobId: string }>,
		_res: Response,
		@Body payload: CloudBrowserReturnControlDto,
	): Promise<CloudBrowserReturnControlResponse> {
		const { agentId, threadId, jobId } = req.params;
		const thread = await this.systemAgents.getUsableThread(agentId, req.user, threadId);
		const job = await this.backgroundJobService.findJobOfThread(agentId, thread.id, jobId);
		if (!job) throw new NotFoundError('Background job not found');
		const userAction = await this.findOpenUserAction(job);
		// A call of the agent waits for the user, but its job is not saved as suspended yet. If
		// control went back now, nothing would answer the job after it. The user tries again.
		if (
			!userAction &&
			job.status === 'running' &&
			job.childThreadId &&
			this.cloudBrowserSessions.isAgentWaitingForUser(job.childThreadId)
		) {
			throw new ConflictError('The agent is busy. Try again in a moment.');
		}
		// Marked while the user still has control. The login is saved when the session ends.
		const loginWillBeSaved =
			payload.shouldSaveLogin === true && job.childThreadId
				? await this.cloudBrowserSessions.markLoginToSave(job.childThreadId, req.user.id)
				: false;
		if (payload.shouldSaveLogin === false && job.childThreadId) {
			await this.cloudBrowserSessions.reportLoginSaveDeclined(job.childThreadId, req.user.id);
		}
		if (userAction) {
			await this.systemAgents.resumeBackgroundJob({
				user: req.user,
				thread,
				job,
				toolCallId: userAction.token,
				resumeData: { returned: true, ...(payload.note && { note: payload.note }) },
			});
			// The resumed call gives control back later. Until then the live view must not say "user".
			if (job.childThreadId) this.cloudBrowserSessions.returnControlToAgent(job.childThreadId);
		} else if (job.childThreadId && ACTIVE_JOB_STATUSES.has(job.status)) {
			// A job that ended has no agent that can read a note.
			this.cloudBrowserSessions.returnControlToAgent(job.childThreadId, payload.note);
		}
		return { userInControl: false, loginWillBeSaved };
	}

	/** A job that a stop paused does not wait on a user action. */
	private async findOpenUserAction(job: AgentBackgroundJob) {
		if (job.status !== 'suspended' || job.pauseRequestId) return undefined;
		const openSuspension = await this.backgroundJobService.getOpenSuspension(job);
		return openSuspension?.kind === 'userAction' ? openSuspension : undefined;
	}

	@Get('/:agentId/chat/:threadId/usage')
	async getUsage(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
	): Promise<AgentThreadUsageResponse> {
		const thread = await this.systemAgents.getUsableThread(
			req.params.agentId,
			req.user,
			req.params.threadId,
		);
		return await this.systemAgents.getUsage(thread);
	}

	// ── Queue ────────────────────────────────────────────────────────────────

	/** The queue of a session. A new session has no thread before its first message, so its queue is empty. */
	@Get('/:agentId/chat/:threadId/queue')
	async getQueuedMessages(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
	): Promise<AgentChatQueueResponse> {
		const thread = await this.systemAgents.findUsableThread(
			req.params.agentId,
			req.user,
			req.params.threadId,
		);
		if (!thread) return { items: [], steerableExecutionId: null };
		return await this.messageQueue.listPending({
			...this.queueScope(req, thread.projectId),
			kind: 'system',
		});
	}

	@Patch('/:agentId/chat/:threadId/queue/:queueId')
	async updateQueuedMessage(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; queueId: string }>,
		_res: Response,
		@Body payload: SystemAgentChatQueueUpdateDto,
	): Promise<void> {
		const thread = await this.usableQueueThread(req);
		await this.messageQueue.updatePending({
			...this.queueScope(req, thread.projectId),
			queueId: req.params.queueId,
			message: payload.message,
			kind: 'system',
		});
	}

	@Post('/:agentId/chat/:threadId/queue/:queueId/reorder')
	async reorderQueuedMessage(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; queueId: string }>,
		_res: Response,
		@Body payload: AgentChatQueueReorderDto,
	): Promise<void> {
		const thread = await this.usableQueueThread(req);
		await this.messageQueue.reorderPending({
			...this.queueScope(req, thread.projectId),
			queueId: req.params.queueId,
			targetQueueId: payload.targetQueueId,
			expectedQueueIds: payload.expectedQueueIds,
			kind: 'system',
		});
	}

	@Delete('/:agentId/chat/:threadId/queue/:queueId')
	async removeQueuedMessage(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; queueId: string }>,
	) {
		const thread = await this.usableQueueThread(req);
		await this.messageQueue.removePending({
			...this.queueScope(req, thread.projectId),
			queueId: req.params.queueId,
			kind: 'system',
		});
		return { removed: true };
	}

	@Post('/:agentId/chat/:threadId/queue/:queueId/steer')
	async steerQueuedMessage(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; queueId: string }>,
		_res: Response,
		@Body payload: AgentChatQueueSteerDto,
	): Promise<void> {
		const thread = await this.usableQueueThread(req);
		await this.messageQueue.steer({
			...this.queueScope(req, thread.projectId),
			queueId: req.params.queueId,
			executionId: payload.executionId,
			kind: 'system',
		});
	}

	private async usableQueueThread(
		req: AuthenticatedRequest<{ agentId: string; threadId: string; queueId: string }>,
	) {
		if (!/^[1-9]\d*$/.test(req.params.queueId)) throw new BadRequestError('Invalid queue ID');
		return await this.systemAgents.getUsableThread(
			req.params.agentId,
			req.user,
			req.params.threadId,
		);
	}

	private queueScope(
		req: AuthenticatedRequest<{ agentId: string; threadId: string }>,
		projectId: string,
	) {
		return {
			projectId,
			agentId: req.params.agentId,
			threadId: req.params.threadId,
			userId: req.user.id,
		};
	}
}

function toThreadSummary(
	thread: AgentExecutionThread,
	metadata: Record<string, unknown> | undefined,
	firstMessage: string | undefined,
): SystemAgentThreadSummary {
	return {
		id: thread.id,
		title: thread.title,
		firstMessage: firstMessage ?? null,
		updatedAt: thread.updatedAt.toISOString(),
		projectId: thread.projectId,
		...(metadata ? { metadata } : {}),
	};
}

/** The position of the last thread on a page, as an opaque cursor. */
function encodeThreadCursor({ updatedAt, id }: AgentExecutionThread): string {
	return Buffer.from(JSON.stringify({ updatedAt: updatedAt.toISOString(), id })).toString(
		'base64url',
	);
}

function decodeThreadCursor(cursor: string): AgentExecutionThreadKeyset {
	try {
		const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
		if (isRecord(parsed) && typeof parsed.updatedAt === 'string' && typeof parsed.id === 'string') {
			const updatedAt = new Date(parsed.updatedAt);
			if (!Number.isNaN(updatedAt.getTime())) return { updatedAt, id: parsed.id };
		}
	} catch {
		// Reported below as an invalid cursor.
	}
	throw new BadRequestError('Invalid cursor');
}
