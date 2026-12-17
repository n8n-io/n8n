import type { ListSystemAgentThreadsQueryDto } from '@n8n/api-types';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { AgentChatAttachmentService } from '../../agent-chat-attachment.service';
import type { AgentChatExecutionService } from '../../agent-chat-execution.service';
import { AgentChatRelayService } from '../../agent-chat-relay.service';
import type { AgentExecutionOrchestratorService } from '../../agent-execution-orchestrator.service';
import type { AgentExecutionService } from '../../agent-execution.service';
import type { AgentMemoryTraceService } from '../../agent-memory-trace.service';
import type { AgentMessageQueueService } from '../../agent-message-queue.service';
import type { FlushableResponse } from '../../agent-sse-stream';
import type { AgentBackgroundJobService } from '../../background/agent-background-job.service';
import type { CloudBrowserSessionManager } from '../../cloud-browser/cloud-browser-session-manager';
import type { AgentBackgroundJob } from '../../entities/agent-background-job.entity';
import { AgentTurnAlreadyRunningError } from '../../agent-turn-already-running.error';
import type { AgentChatAttachment } from '../../entities/agent-chat-attachment.entity';
import type { AgentExecutionThread } from '../../entities/agent-execution-thread.entity';
import type { AgentExecution } from '../../entities/agent-execution.entity';
import type { N8NCheckpointStorage } from '../../integrations/n8n-checkpoint-storage';
import type { N8nMemory } from '../../integrations/n8n-memory';
import { SYSTEM_CHAT_SOURCE } from '../../utils/agent-thread-access';
import { SystemAgentChatController } from '../system-agent-chat.controller';
import type { SystemAgentExecutionService } from '../system-agent-execution.service';

const AGENT_ID = 'test-system-agent';
const user = mock<User>({ id: 'user-1' });
const thread = { id: 'thread-1', projectId: 'project-1' } as AgentExecutionThread;

function setup() {
	const systemAgents = mock<SystemAgentExecutionService>();
	const chatRelay = mock<AgentChatRelayService>();
	// The real resume relay, around the stream that each test mocks.
	chatRelay.relayResume.mockImplementation(
		AgentChatRelayService.prototype.relayResume.bind(chatRelay),
	);
	const messageQueue = mock<AgentMessageQueueService>();
	const chatExecutionService = mock<AgentChatExecutionService>();
	const orchestrator = mock<AgentExecutionOrchestratorService>();
	const attachments = mock<AgentChatAttachmentService>();
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const memory = mock<N8nMemory>();
	memory.getThreadsMetadata.mockResolvedValue(new Map());
	const executionService = mock<AgentExecutionService>();
	executionService.findFirstMessagePreviews.mockResolvedValue(new Map());
	const memoryTrace = mock<AgentMemoryTraceService>();
	const backgroundJobService = mock<AgentBackgroundJobService>();
	const cloudBrowserSessions = mock<CloudBrowserSessionManager>();
	systemAgents.getUsableThread.mockResolvedValue(thread);
	systemAgents.findUsableThread.mockResolvedValue(thread);
	systemAgents.resourceIdFor.mockImplementation(({ id }) => `system-chat:${id}`);
	systemAgents.getThread.mockResolvedValue(thread);
	const controller = new SystemAgentChatController(
		systemAgents,
		chatRelay,
		messageQueue,
		chatExecutionService,
		orchestrator,
		checkpointStorage,
		attachments,
		memory,
		executionService,
		memoryTrace,
		backgroundJobService,
		cloudBrowserSessions,
	);
	return {
		controller,
		systemAgents,
		chatRelay,
		messageQueue,
		chatExecutionService,
		orchestrator,
		checkpointStorage,
		attachments,
		memory,
		executionService,
		memoryTrace,
		backgroundJobService,
		cloudBrowserSessions,
	};
}

function request<P extends object>(params: P, query: Record<string, string> = {}) {
	return { user, params, query } as unknown as AuthenticatedRequest<P>;
}

async function listThreads(
	controller: SystemAgentChatController,
	agentId: string,
	query: ListSystemAgentThreadsQueryDto = {},
) {
	return await controller.listThreads(request({ agentId }), mock<Response>(), agentId, query);
}

describe('SystemAgentChatController', () => {
	it('prepares a chat message with the working project from the query', async () => {
		const { controller, systemAgents, chatRelay } = setup();
		chatRelay.relayQueuedMessage.mockImplementation(async (_res, accept) => {
			await accept(vi.fn(), new AbortController().signal);
		});

		await controller.chat(
			request({}),
			mock<FlushableResponse>(),
			AGENT_ID,
			{ message: 'hi', sessionId: 'thread-1' } as never,
			{ projectId: 'project-1' },
		);

		expect(systemAgents.prepareChatMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId: AGENT_ID,
				user,
				projectId: 'project-1',
				sessionId: 'thread-1',
			}),
		);
	});

	it('passes the client session id when the client starts a new session', async () => {
		const { controller, systemAgents, chatRelay } = setup();
		chatRelay.relayQueuedMessage.mockImplementation(async (_res, accept) => {
			await accept(vi.fn(), new AbortController().signal);
		});

		await controller.chat(
			request({}),
			mock<FlushableResponse>(),
			AGENT_ID,
			{ message: 'hi', sessionId: 'thread-new', newSession: true } as never,
			{ projectId: 'project-1' },
		);

		expect(systemAgents.prepareChatMessage).toHaveBeenCalledWith(
			expect.objectContaining({ sessionId: 'thread-new' }),
		);
	});

	it('stores chat attachments with the system chat source', async () => {
		const { controller, systemAgents, chatRelay } = setup();
		chatRelay.relayQueuedMessage.mockImplementation(async (_res, accept) => {
			await accept(vi.fn(), new AbortController().signal);
		});
		systemAgents.prepareChatMessage.mockImplementation(async ({ storeAttachments }) => {
			await storeAttachments?.('thread-1', 'project-1');
			return {} as never;
		});

		await controller.chat(
			request({}),
			mock<FlushableResponse>(),
			AGENT_ID,
			{ message: 'hi', sessionId: 'thread-1' } as never,
			{ projectId: 'project-1' },
		);

		expect(chatRelay.storeChatAttachments).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-1',
				projectId: 'project-1',
				resourceId: 'system-chat:user-1',
				source: 'system_chat',
			}),
		);
	});

	it('lists the queue of a usable thread as system messages', async () => {
		const { controller, systemAgents, messageQueue } = setup();

		await controller.getQueuedMessages(request({ agentId: AGENT_ID, threadId: 'thread-1' }));

		expect(systemAgents.findUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
		expect(messageQueue.listPending).toHaveBeenCalledWith({
			projectId: 'project-1',
			agentId: AGENT_ID,
			threadId: 'thread-1',
			userId: 'user-1',
			kind: 'system',
		});
	});

	it('lists an empty queue for a new session that has no thread yet', async () => {
		const { controller, systemAgents, messageQueue } = setup();
		systemAgents.findUsableThread.mockResolvedValue(null);

		await expect(
			controller.getQueuedMessages(request({ agentId: AGENT_ID, threadId: 'new-thread' })),
		).resolves.toEqual({ items: [], steerableExecutionId: null });
		expect(messageQueue.listPending).not.toHaveBeenCalled();
	});

	it('steers a queued system message after the floor check', async () => {
		const { controller, systemAgents, messageQueue } = setup();

		await controller.steerQueuedMessage(
			request({ agentId: AGENT_ID, threadId: 'thread-1', queueId: '7' }),
			mock<Response>(),
			{ executionId: 'exec-1' } as never,
		);

		expect(systemAgents.getUsableThread).toHaveBeenCalled();
		expect(messageQueue.steer).toHaveBeenCalledWith(
			expect.objectContaining({ queueId: '7', executionId: 'exec-1', kind: 'system' }),
		);
	});

	it('rejects an invalid queue id before it loads the thread', async () => {
		const { controller, systemAgents } = setup();

		await expect(
			controller.removeQueuedMessage(
				request({ agentId: AGENT_ID, threadId: 'thread-1', queueId: 'x' }),
			),
		).rejects.toThrow(BadRequestError);
		expect(systemAgents.getUsableThread).not.toHaveBeenCalled();
	});

	it('lets the owner stop a turn with the thread working project', async () => {
		const { controller, systemAgents, chatExecutionService } = setup();

		await controller.cancelChatExecution(
			request({}),
			mock<Response>(),
			AGENT_ID,
			'thread-1',
			'exec-1',
		);

		expect(systemAgents.getThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
		expect(chatExecutionService.requestCancel).toHaveBeenCalledWith({
			projectId: 'project-1',
			agentId: AGENT_ID,
			threadId: 'thread-1',
			executionId: 'exec-1',
			userId: 'user-1',
			surface: 'system',
		});
	});

	it('passes a foreground Stop scope to the cancel request', async () => {
		const { controller, systemAgents, chatExecutionService } = setup();
		systemAgents.getThread.mockResolvedValue(thread);
		chatExecutionService.requestCancel.mockResolvedValue(true);

		await controller.cancelChatExecution(
			request({}),
			mock<Response>(),
			AGENT_ID,
			'thread-1',
			'exec-1',
			{ scope: 'foreground' },
		);

		expect(chatExecutionService.requestCancel).toHaveBeenCalledWith(
			expect.objectContaining({ surface: 'system', scope: 'foreground' }),
		);
	});

	it('reports a stop of a running turn to the provider', async () => {
		const { controller, systemAgents, chatExecutionService } = setup();
		chatExecutionService.requestCancel.mockResolvedValue(true);

		await controller.cancelChatExecution(
			request({}),
			mock<Response>(),
			AGENT_ID,
			'thread-1',
			'exec-1',
		);

		expect(systemAgents.reportUserStoppedTurn).toHaveBeenCalledWith({
			agentId: AGENT_ID,
			threadId: 'thread-1',
			userId: 'user-1',
		});
	});

	it('does not report a stop when no turn was running', async () => {
		const { controller, systemAgents, chatExecutionService } = setup();
		chatExecutionService.requestCancel.mockResolvedValue(false);

		await controller.cancelChatExecution(
			request({}),
			mock<Response>(),
			AGENT_ID,
			'thread-1',
			'exec-1',
		);

		expect(systemAgents.reportUserStoppedTurn).not.toHaveBeenCalled();
	});

	describe('listThreads', () => {
		const listed = (id: string, updatedAt: string) =>
			({
				...thread,
				id,
				title: `Chat ${id}`,
				updatedAt: new Date(updatedAt),
			}) as AgentExecutionThread;

		it('lists a page of the threads of the user with the agent as summaries', async () => {
			const { controller, systemAgents, memory, executionService } = setup();
			systemAgents.listThreads.mockResolvedValue({
				threads: [
					listed('thread-1', '2026-10-19T10:00:00.000Z'),
					listed('thread-2', '2026-10-19T09:00:00.000Z'),
				],
				hasMore: false,
			});
			memory.getThreadsMetadata.mockResolvedValue(new Map([['thread-1', { emoji: '🤖' }]]));
			executionService.findFirstMessagePreviews.mockResolvedValue(
				new Map([['thread-2', 'Build a rain alert']]),
			);

			const result = await listThreads(controller, AGENT_ID, { limit: '5' });

			expect(systemAgents.listThreads).toHaveBeenCalledWith(AGENT_ID, user, { limit: 5 });
			expect(memory.getThreadsMetadata).toHaveBeenCalledWith(['thread-1', 'thread-2']);
			expect(result).toEqual({
				data: [
					{
						id: 'thread-1',
						title: 'Chat thread-1',
						firstMessage: null,
						updatedAt: '2026-10-19T10:00:00.000Z',
						projectId: 'project-1',
						metadata: { emoji: '🤖' },
					},
					{
						id: 'thread-2',
						title: 'Chat thread-2',
						firstMessage: 'Build a rain alert',
						updatedAt: '2026-10-19T09:00:00.000Z',
						projectId: 'project-1',
					},
				],
				nextCursor: null,
			});
		});

		it('reads the next page from the cursor of the previous page, with the search', async () => {
			const { controller, systemAgents } = setup();
			systemAgents.listThreads.mockResolvedValueOnce({
				threads: [listed('thread-2', '2026-10-19T10:00:00.000Z')],
				hasMore: true,
			});
			const first = await listThreads(controller, AGENT_ID, { limit: '1', search: 'chat' });
			expect(first.nextCursor).toEqual(expect.any(String));

			systemAgents.listThreads.mockResolvedValueOnce({ threads: [], hasMore: false });
			await listThreads(controller, AGENT_ID, {
				limit: '1',
				search: 'chat',
				cursor: first.nextCursor!,
			});

			expect(systemAgents.listThreads).toHaveBeenLastCalledWith(AGENT_ID, user, {
				limit: 1,
				search: 'chat',
				before: { updatedAt: new Date('2026-10-19T10:00:00.000Z'), id: 'thread-2' },
			});
		});

		it('uses the default page size without a limit', async () => {
			const { controller, systemAgents } = setup();
			systemAgents.listThreads.mockResolvedValue({ threads: [], hasMore: false });

			await listThreads(controller, AGENT_ID);

			expect(systemAgents.listThreads).toHaveBeenCalledWith(AGENT_ID, user, { limit: 20 });
		});

		it('refuses a cursor that it did not issue', async () => {
			const { controller, systemAgents } = setup();

			await expect(listThreads(controller, AGENT_ID, { cursor: 'not-a-cursor' })).rejects.toThrow(
				BadRequestError,
			);
			expect(systemAgents.listThreads).not.toHaveBeenCalled();
		});

		it('refuses an agent id without a registered provider', async () => {
			const { controller, systemAgents } = setup();
			systemAgents.listThreads.mockRejectedValue(new NotFoundError('Agent not found'));

			await expect(listThreads(controller, 'unknown')).rejects.toThrow(NotFoundError);
		});
	});

	describe('getThread', () => {
		it('returns a usable thread of the user as a summary', async () => {
			const { controller, systemAgents, memory } = setup();
			memory.getThreadsMetadata.mockResolvedValue(new Map([['thread-1', { emoji: '🤖' }]]));
			systemAgents.getUsableThread.mockResolvedValue({
				...thread,
				title: 'First chat',
				updatedAt: new Date('2026-10-19T10:00:00.000Z'),
			} as AgentExecutionThread);

			const result = await controller.getThread(
				request({ agentId: AGENT_ID, threadId: 'thread-1' }),
			);

			expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
			expect(result).toEqual({
				id: 'thread-1',
				title: 'First chat',
				firstMessage: null,
				updatedAt: '2026-10-19T10:00:00.000Z',
				projectId: 'project-1',
				metadata: { emoji: '🤖' },
			});
		});

		it('refuses a thread that the user cannot use', async () => {
			const { controller, systemAgents } = setup();
			systemAgents.getUsableThread.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(
				controller.getThread(request({ agentId: AGENT_ID, threadId: 'other' })),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('getThreadDetail', () => {
		const ownedThread = {
			...thread,
			agentId: AGENT_ID,
			ownerId: 'user-1',
			accessScope: 'user',
			owner: null,
		} as unknown as AgentExecutionThread;
		const executions = [
			{ id: 'execution-1', source: null },
			{ id: 'execution-2', source: SYSTEM_CHAT_SOURCE },
		] as AgentExecution[];
		const threadMemory = { recalls: {}, flags: {} };

		it('returns the timeline of a usable thread in its working project', async () => {
			const { controller, systemAgents, executionService, memoryTrace } = setup();
			systemAgents.getUsableThread.mockResolvedValue(ownedThread);
			executionService.getThreadDetail.mockResolvedValue({ thread: ownedThread, executions });
			memoryTrace.getThreadMemory.mockResolvedValue(threadMemory);

			const result = await controller.getThreadDetail(
				request({ agentId: AGENT_ID, threadId: 'thread-1' }),
			);

			expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
			expect(executionService.getThreadDetail).toHaveBeenCalledWith(
				'thread-1',
				'project-1',
				AGENT_ID,
				'user-1',
			);
			expect(memoryTrace.getThreadMemory).toHaveBeenCalledWith({
				agentId: AGENT_ID,
				projectId: 'project-1',
				userId: 'user-1',
				threadId: 'thread-1',
				executions,
			});
			expect(result).toEqual({
				thread: {
					id: 'thread-1',
					projectId: 'project-1',
					agentId: AGENT_ID,
					source: SYSTEM_CHAT_SOURCE,
					canContinueInPreview: false,
				},
				executions,
				memory: threadMemory,
			});
		});

		it('refuses a thread that the user cannot use', async () => {
			const { controller, systemAgents, executionService } = setup();
			systemAgents.getUsableThread.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(
				controller.getThreadDetail(request({ agentId: AGENT_ID, threadId: 'other' })),
			).rejects.toThrow(NotFoundError);
			expect(executionService.getThreadDetail).not.toHaveBeenCalled();
		});

		it('refuses a thread without detail', async () => {
			const { controller, systemAgents, executionService } = setup();
			systemAgents.getUsableThread.mockResolvedValue(ownedThread);
			executionService.getThreadDetail.mockResolvedValue(null);

			await expect(
				controller.getThreadDetail(request({ agentId: AGENT_ID, threadId: 'thread-1' })),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('renameThread', () => {
		it('renames an owned thread through the execution service', async () => {
			const { controller, systemAgents } = setup();

			const result = await controller.renameThread(
				request({}),
				mock<Response>(),
				AGENT_ID,
				'thread-1',
				{ title: 'Weekly digest' },
			);

			expect(systemAgents.updateThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1', {
				title: 'Weekly digest',
			});
			expect(result).toEqual({ success: true });
		});

		it('refuses to rename a thread the user does not own', async () => {
			const { controller, systemAgents } = setup();
			systemAgents.updateThread.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(
				controller.renameThread(request({}), mock<Response>(), AGENT_ID, 'thread-2', {
					title: 'Weekly digest',
				}),
			).rejects.toThrow(NotFoundError);
		});
	});

	it('deletes an owned thread through the execution service', async () => {
		const { controller, systemAgents } = setup();

		const result = await controller.deleteChatThread(
			request({}),
			mock<Response>(),
			AGENT_ID,
			'thread-1',
		);

		expect(systemAgents.deleteThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
		expect(result).toEqual({ success: true });
	});

	it('refuses to delete a thread the user does not own', async () => {
		const { controller, systemAgents } = setup();
		systemAgents.deleteThread.mockRejectedValue(new NotFoundError('Session not found'));

		await expect(
			controller.deleteChatThread(request({}), mock<Response>(), AGENT_ID, 'thread-2'),
		).rejects.toThrow(NotFoundError);
	});

	describe('attachments', () => {
		it('looks up the file in the memory resource of the user, from the system chat sources', async () => {
			const { controller, attachments } = setup();
			attachments.getForSystemAgent.mockResolvedValue(mock<AgentChatAttachment>());

			await controller.getChatAttachment(
				request({ agentId: AGENT_ID, attachmentId: 'att-1' }),
				mock<Response>(),
			);

			expect(attachments.getForSystemAgent).toHaveBeenCalledWith('att-1', {
				agentId: AGENT_ID,
				resourceId: 'system-chat:user-1',
				// Uploads, and the files that the sandbox stored for the chat.
				sources: ['system_chat', 'sandbox', 'tool'],
			});
		});

		it('refuses an attachment outside that scope before it loads the thread', async () => {
			const { controller, attachments, chatRelay, systemAgents } = setup();
			attachments.getForSystemAgent.mockResolvedValue(null);

			await expect(
				controller.getChatAttachment(
					request({ agentId: AGENT_ID, attachmentId: 'att-1' }),
					mock<Response>(),
				),
			).rejects.toThrow(NotFoundError);
			expect(systemAgents.getUsableThread).not.toHaveBeenCalled();
			expect(chatRelay.streamAttachment).not.toHaveBeenCalled();
		});

		it('streams an attachment of a usable thread of the user', async () => {
			const { controller, attachments, chatRelay, systemAgents } = setup();
			const attachment = mock<AgentChatAttachment>({
				threadId: 'thread-1',
				resourceId: 'system-chat:user-1',
				source: 'system_chat',
			});
			attachments.getForSystemAgent.mockResolvedValue(attachment);

			await controller.getChatAttachment(
				request({ agentId: AGENT_ID, attachmentId: 'att-1' }),
				mock<Response>(),
			);

			expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
			expect(chatRelay.streamAttachment).toHaveBeenCalledWith(attachment, expect.anything());
		});
	});

	describe('background jobs', () => {
		const params = { agentId: AGENT_ID, threadId: 'thread-1' };

		it('lists the background jobs of the thread', async () => {
			const { controller, systemAgents, backgroundJobService } = setup();
			const createdAt = new Date('2026-12-08T10:00:00.000Z');
			backgroundJobService.listCurrentGroupForThread.mockResolvedValue([
				{ id: 'job-1', title: 'Find the price', kind: 'subagent', status: 'running', createdAt },
			] as Awaited<ReturnType<AgentBackgroundJobService['listCurrentGroupForThread']>>);

			await expect(controller.getBackgroundJobs(request(params))).resolves.toEqual({
				pendingTaskIds: [],
				tasks: [
					{
						id: 'job-1',
						title: 'Find the price',
						kind: 'subagent',
						status: 'running',
						startedAt: createdAt.toISOString(),
					},
				],
			});
			expect(systemAgents.findUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
			expect(backgroundJobService.listCurrentGroupForThread).toHaveBeenCalledWith(
				AGENT_ID,
				'thread-1',
			);
		});

		it('cancels one job and returns the jobs of the thread', async () => {
			const { controller, systemAgents, backgroundJobService } = setup();
			backgroundJobService.cancelForUser.mockResolvedValue('cancelled');
			backgroundJobService.listCurrentGroupForThread.mockResolvedValue([]);

			await expect(
				controller.cancelBackgroundJob(request({ ...params, jobId: 'job-1' })),
			).resolves.toEqual({ pendingTaskIds: [], tasks: [] });
			expect(systemAgents.getThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
			expect(backgroundJobService.cancelForUser).toHaveBeenCalledWith(
				AGENT_ID,
				'thread-1',
				'job-1',
			);
		});

		it('refuses a job that is not a job of the thread', async () => {
			const { controller, backgroundJobService } = setup();
			backgroundJobService.cancelForUser.mockResolvedValue('not-found');

			const call = controller.cancelBackgroundJob(request({ ...params, jobId: 'job-1' }));

			await expect(call).rejects.toThrow(NotFoundError);
			await expect(call).rejects.toThrow('Background job not found');
		});

		it('cancels the jobs of the thread for the user on stop', async () => {
			const { controller, systemAgents, backgroundJobService } = setup();
			backgroundJobService.listCurrentGroupForThread.mockResolvedValue([]);

			await expect(controller.stopBackgroundJobs(request(params))).resolves.toEqual({
				pendingTaskIds: [],
				tasks: [],
			});
			expect(systemAgents.getThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
			expect(backgroundJobService.cancelForSession).toHaveBeenCalledWith(AGENT_ID, 'thread-1', {
				wakeParent: true,
			});
		});

		describe('approval of a job', () => {
			const answer = {
				runId: 'background-job-job-1',
				toolCallId: 'token-1',
				resumeData: { approved: true },
			};
			const job = mock<AgentBackgroundJob>({ id: 'job-1' });

			it('answers the approval that a job of the thread waits for', async () => {
				const { controller, systemAgents, backgroundJobService } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(job);

				await expect(
					controller.resumeBackgroundJob(request(params), mock<Response>(), answer),
				).resolves.toEqual({ resumed: true });
				// Answering continues the work, so the user must still be able to use the thread.
				expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
				expect(backgroundJobService.findJobOfThread).toHaveBeenCalledWith(
					AGENT_ID,
					'thread-1',
					'job-1',
				);
				expect(systemAgents.resumeBackgroundJob).toHaveBeenCalledWith({
					user,
					thread,
					job,
					toolCallId: 'token-1',
					resumeData: { approved: true },
				});
			});

			it.each([
				['a job that is not a job of the thread', 'background-job-job-1', undefined],
				// Even when a job happens to have the id that follows the prefix.
				['a run that is not a background job', 'run-1', job],
			])('refuses %s', async (_, runId, jobOfThread) => {
				const { controller, systemAgents, backgroundJobService } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobOfThread);

				await expect(
					controller.resumeBackgroundJob(request(params), mock<Response>(), { ...answer, runId }),
				).rejects.toThrow('This background approval is no longer available');
				expect(systemAgents.resumeBackgroundJob).not.toHaveBeenCalled();
			});
		});

		describe('cloud browser live view of a job', () => {
			const jobParams = { ...params, jobId: 'job-1' };

			it("gives the owner the live view of the browser of the job's own thread", async () => {
				const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(
					mock<AgentBackgroundJob>({ childThreadId: 'child-thread-1' }),
				);
				cloudBrowserSessions.getLiveView.mockResolvedValue({
					status: 'live',
					liveViewUrl: 'https://live.example/view',
					userInControl: false,
					sessionId: 'sess-1',
					windowId: 'page-1',
				});

				await expect(
					controller.getBackgroundJobCloudBrowserLiveView(request(jobParams)),
				).resolves.toEqual({
					status: 'live',
					liveViewUrl: 'https://live.example/view',
					userInControl: false,
					sessionId: 'sess-1',
					windowId: 'page-1',
				});
				expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
				expect(backgroundJobService.findJobOfThread).toHaveBeenCalledWith(
					AGENT_ID,
					'thread-1',
					'job-1',
				);
				expect(cloudBrowserSessions.getLiveView).toHaveBeenCalledWith('child-thread-1', 'user-1');
			});

			it('refuses a job that is not a job of the thread', async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(undefined);

				const call = controller.getBackgroundJobCloudBrowserLiveView(request(jobParams));

				await expect(call).rejects.toThrow(NotFoundError);
				await expect(call).rejects.toThrow('Background job not found');
				expect(cloudBrowserSessions.getLiveView).not.toHaveBeenCalled();
			});

			it('gives no session for a job that has no thread yet', async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(
					mock<AgentBackgroundJob>({ childThreadId: null }),
				);

				await expect(
					controller.getBackgroundJobCloudBrowserLiveView(request(jobParams)),
				).resolves.toEqual({
					status: 'no-session',
				});
				expect(cloudBrowserSessions.getLiveView).not.toHaveBeenCalled();
			});
		});

		describe('cloud browser control of a job', () => {
			const jobParams = { ...params, jobId: 'job-1' };
			const jobWith = (fields: Partial<AgentBackgroundJob>) =>
				mock<AgentBackgroundJob>({
					status: 'running',
					pauseRequestId: null,
					childThreadId: 'child-thread-1',
					...fields,
				});
			const openSuspension = (kind: 'approval' | 'userAction') =>
				({ kind, token: 'token-1' }) as Awaited<
					ReturnType<AgentBackgroundJobService['getOpenSuspension']>
				>;

			it("gives the owner control of the browser of the job's own thread", async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({}));
				cloudBrowserSessions.giveControlToUser.mockReturnValue(true);

				await expect(
					controller.takeBackgroundJobCloudBrowserControl(request(jobParams)),
				).resolves.toEqual({ userInControl: true });
				expect(backgroundJobService.findJobOfThread).toHaveBeenCalledWith(
					AGENT_ID,
					'thread-1',
					'job-1',
				);
				expect(cloudBrowserSessions.giveControlToUser).toHaveBeenCalledWith(
					'child-thread-1',
					'user-1',
				);
			});

			it.each([
				['a browser of another user, or no browser', 'child-thread-1', false],
				['no thread yet', null, true],
			])('gives no control of a job with %s', async (_, childThreadId, sessionAnswer) => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({ childThreadId }));
				cloudBrowserSessions.giveControlToUser.mockReturnValue(sessionAnswer);

				const call = controller.takeBackgroundJobCloudBrowserControl(request(jobParams));

				await expect(call).rejects.toThrow(NotFoundError);
				await expect(call).rejects.toThrow('This background task has no open browser');
			});

			it.each([
				[
					'take',
					async (controller: SystemAgentChatController) =>
						await controller.takeBackgroundJobCloudBrowserControl(request(jobParams)),
				],
				[
					'return',
					async (controller: SystemAgentChatController) =>
						await controller.returnBackgroundJobCloudBrowserControl(
							request(jobParams),
							mock<Response>(),
							{ note: 'Done.' },
						),
				],
			])('refuses to %s control of a job that is not a job of the thread', async (_, call) => {
				const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(undefined);

				await expect(call(controller)).rejects.toThrow('Background job not found');
				expect(cloudBrowserSessions.giveControlToUser).not.toHaveBeenCalled();
				expect(cloudBrowserSessions.returnControlToAgent).not.toHaveBeenCalled();
				expect(systemAgents.resumeBackgroundJob).not.toHaveBeenCalled();
			});

			it('answers the job with the note when it already waits for the user', async () => {
				const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
				const job = jobWith({ status: 'suspended' });
				backgroundJobService.findJobOfThread.mockResolvedValue(job);
				backgroundJobService.getOpenSuspension.mockResolvedValue(openSuspension('userAction'));

				await expect(
					controller.returnBackgroundJobCloudBrowserControl(request(jobParams), mock<Response>(), {
						note: 'Use the work account.',
					}),
				).resolves.toEqual({ userInControl: false, loginWillBeSaved: false });
				expect(systemAgents.resumeBackgroundJob).toHaveBeenCalledWith({
					user,
					thread,
					job,
					toolCallId: 'token-1',
					resumeData: { returned: true, note: 'Use the work account.' },
				});
				// The resumed tool call keeps the note.
				expect(cloudBrowserSessions.returnControlToAgent).toHaveBeenCalledExactlyOnceWith(
					'child-thread-1',
				);
				// The user did not ask to save the login.
				expect(cloudBrowserSessions.markLoginToSave).not.toHaveBeenCalled();
				// The user was not asked, so they also did not decline.
				expect(cloudBrowserSessions.markLoginSaveDeclined).not.toHaveBeenCalled();
			});

			it.each([
				['saves the login', true],
				['tells the user that the login is not saved when the session cannot save it', false],
			])(
				'%s when the user asks for it, marked before the job continues',
				async (_, sessionCanSave) => {
					const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
					backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({ status: 'suspended' }));
					backgroundJobService.getOpenSuspension.mockResolvedValue(openSuspension('userAction'));
					cloudBrowserSessions.markLoginToSave.mockResolvedValue(sessionCanSave);

					await expect(
						controller.returnBackgroundJobCloudBrowserControl(
							request(jobParams),
							mock<Response>(),
							{
								shouldSaveLogin: true,
							},
						),
					).resolves.toEqual({ userInControl: false, loginWillBeSaved: sessionCanSave });
					expect(cloudBrowserSessions.markLoginToSave).toHaveBeenCalledWith(
						'child-thread-1',
						'user-1',
					);
					// The session can save the login only while the user has control.
					expect(cloudBrowserSessions.markLoginToSave.mock.invocationCallOrder[0]).toBeLessThan(
						systemAgents.resumeBackgroundJob.mock.invocationCallOrder[0],
					);
					expect(cloudBrowserSessions.markLoginSaveDeclined).not.toHaveBeenCalled();
				},
			);

			it('records that the user chose not to save the login, before it answers a job that waits', async () => {
				const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({ status: 'suspended' }));
				backgroundJobService.getOpenSuspension.mockResolvedValue(openSuspension('userAction'));

				await expect(
					controller.returnBackgroundJobCloudBrowserControl(request(jobParams), mock<Response>(), {
						shouldSaveLogin: false,
					}),
				).resolves.toEqual({ userInControl: false, loginWillBeSaved: false });

				expect(cloudBrowserSessions.markLoginSaveDeclined).toHaveBeenCalledExactlyOnceWith(
					'child-thread-1',
					'user-1',
				);
				expect(cloudBrowserSessions.markLoginToSave).not.toHaveBeenCalled();
				// The session can end as soon as the agent continues, so the choice must be there first.
				expect(cloudBrowserSessions.markLoginSaveDeclined.mock.invocationCallOrder[0]).toBeLessThan(
					systemAgents.resumeBackgroundJob.mock.invocationCallOrder[0],
				);
			});

			it('records that the user chose not to save the login, before it gives control back to a job that runs', async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({}));

				await expect(
					controller.returnBackgroundJobCloudBrowserControl(request(jobParams), mock<Response>(), {
						shouldSaveLogin: false,
					}),
				).resolves.toEqual({ userInControl: false, loginWillBeSaved: false });

				expect(cloudBrowserSessions.markLoginSaveDeclined).toHaveBeenCalledExactlyOnceWith(
					'child-thread-1',
					'user-1',
				);
				expect(cloudBrowserSessions.markLoginSaveDeclined.mock.invocationCallOrder[0]).toBeLessThan(
					cloudBrowserSessions.returnControlToAgent.mock.invocationCallOrder[0],
				);
			});

			it('records no declined save for a job that has no thread yet', async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({ childThreadId: null }));

				await expect(
					controller.returnBackgroundJobCloudBrowserControl(request(jobParams), mock<Response>(), {
						shouldSaveLogin: false,
					}),
				).resolves.toEqual({ userInControl: false, loginWillBeSaved: false });

				expect(cloudBrowserSessions.markLoginSaveDeclined).not.toHaveBeenCalled();
			});

			it('saves no login for a job that has no thread yet', async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({ childThreadId: null }));

				await expect(
					controller.returnBackgroundJobCloudBrowserControl(request(jobParams), mock<Response>(), {
						shouldSaveLogin: true,
					}),
				).resolves.toEqual({ userInControl: false, loginWillBeSaved: false });
				expect(cloudBrowserSessions.markLoginToSave).not.toHaveBeenCalled();
			});

			it.each([
				['runs', jobWith({}), undefined],
				['waits for an approval', jobWith({ status: 'suspended' }), openSuspension('approval')],
				// A stopped job is continued from the job list, not here.
				[
					'was stopped',
					jobWith({ status: 'suspended', pauseRequestId: 'pause-1' }),
					openSuspension('userAction'),
				],
			])('gives control back without answering a job that %s', async (_, job, pending) => {
				const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(job);
				backgroundJobService.getOpenSuspension.mockResolvedValue(pending);

				await expect(
					controller.returnBackgroundJobCloudBrowserControl(request(jobParams), mock<Response>(), {
						note: 'Done.',
					}),
				).resolves.toEqual({ userInControl: false, loginWillBeSaved: false });
				expect(cloudBrowserSessions.returnControlToAgent).toHaveBeenCalledWith(
					'child-thread-1',
					'Done.',
				);
				expect(systemAgents.resumeBackgroundJob).not.toHaveBeenCalled();
			});

			// Control that went back now would leave the job waiting with nothing to answer it.
			it('refuses to give control back while a call of the agent starts to wait for the user', async () => {
				const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({}));
				cloudBrowserSessions.isAgentWaitingForUser.mockReturnValue(true);

				const call = controller.returnBackgroundJobCloudBrowserControl(
					request(jobParams),
					mock<Response>(),
					{ note: 'Done.', shouldSaveLogin: true },
				);

				await expect(call).rejects.toThrow(ConflictError);
				await expect(call).rejects.toThrow('The agent is busy. Try again in a moment.');
				expect(cloudBrowserSessions.isAgentWaitingForUser).toHaveBeenCalledWith('child-thread-1');
				expect(cloudBrowserSessions.returnControlToAgent).not.toHaveBeenCalled();
				expect(systemAgents.resumeBackgroundJob).not.toHaveBeenCalled();
				// The refused request changes nothing, so no login is saved without the user knowing.
				expect(cloudBrowserSessions.markLoginToSave).not.toHaveBeenCalled();
			});

			it.each(['completed', 'failed', 'cancelled'] as const)(
				'keeps the note of the user out of a job that is %s',
				async (status) => {
					const { controller, systemAgents, backgroundJobService, cloudBrowserSessions } = setup();
					backgroundJobService.findJobOfThread.mockResolvedValue(jobWith({ status }));

					await expect(
						controller.returnBackgroundJobCloudBrowserControl(
							request(jobParams),
							mock<Response>(),
							{ note: 'Done.' },
						),
					).resolves.toEqual({ userInControl: false, loginWillBeSaved: false });
					expect(cloudBrowserSessions.returnControlToAgent).not.toHaveBeenCalled();
					expect(systemAgents.resumeBackgroundJob).not.toHaveBeenCalled();
				},
			);
		});

		describe('cloud browser login to save of a job', () => {
			const jobParams = { ...params, jobId: 'job-1' };

			it("gives the owner the login that they can save in the browser of the job's own thread", async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(
					mock<AgentBackgroundJob>({ childThreadId: 'child-thread-1' }),
				);
				cloudBrowserSessions.getLoginToSave.mockResolvedValue({
					domain: 'github.com',
					replacesSavedLoginFrom: new Date('2026-12-01T10:00:00.000Z'),
				});

				await expect(
					controller.getBackgroundJobCloudBrowserLoginToSave(request(jobParams)),
				).resolves.toEqual({
					domain: 'github.com',
					replacesSavedLoginFrom: '2026-12-01T10:00:00.000Z',
				});
				expect(cloudBrowserSessions.getLoginToSave).toHaveBeenCalledWith(
					'child-thread-1',
					'user-1',
				);
			});

			it('gives a login without a date when the user has no saved login for the site', async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(
					mock<AgentBackgroundJob>({ childThreadId: 'child-thread-1' }),
				);
				cloudBrowserSessions.getLoginToSave.mockResolvedValue({ domain: 'github.com' });

				await expect(
					controller.getBackgroundJobCloudBrowserLoginToSave(request(jobParams)),
				).resolves.toEqual({ domain: 'github.com' });
			});

			it.each([
				['the session cannot save one', 'child-thread-1'],
				['the job has no thread yet', null],
			])('gives no login to save when %s', async (_, childThreadId) => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(
					mock<AgentBackgroundJob>({ childThreadId }),
				);
				cloudBrowserSessions.getLoginToSave.mockResolvedValue(undefined);

				await expect(
					controller.getBackgroundJobCloudBrowserLoginToSave(request(jobParams)),
				).resolves.toEqual({});
			});

			it('refuses a job that is not a job of the thread', async () => {
				const { controller, backgroundJobService, cloudBrowserSessions } = setup();
				backgroundJobService.findJobOfThread.mockResolvedValue(undefined);

				await expect(
					controller.getBackgroundJobCloudBrowserLoginToSave(request(jobParams)),
				).rejects.toThrow('Background job not found');
				expect(cloudBrowserSessions.getLoginToSave).not.toHaveBeenCalled();
			});
		});

		it('lists no jobs for a session that has no thread', async () => {
			const { controller, systemAgents, backgroundJobService } = setup();
			systemAgents.findUsableThread.mockResolvedValue(null);

			await expect(controller.getBackgroundJobs(request(params))).resolves.toEqual({ tasks: [] });
			expect(backgroundJobService.listCurrentGroupForThread).not.toHaveBeenCalled();
		});
	});

	describe('session files', () => {
		it('lists the files of a usable thread in the scope of the download route', async () => {
			const { controller, attachments, systemAgents } = setup();
			const files = [
				{
					fileId: 'file-1',
					fileName: 'report.csv',
					mimeType: 'text/csv',
					sizeBytes: 3,
					source: 'sandbox',
					createdAt: '2026-11-18T10:00:00.000Z',
				},
			];
			attachments.listForSystemAgentThread.mockResolvedValue(files);

			const result = await controller.getSessionFiles(
				request({ agentId: AGENT_ID, threadId: 'thread-1' }),
			);

			expect(result).toEqual({ files });
			expect(systemAgents.findUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
			expect(attachments.listForSystemAgentThread).toHaveBeenCalledWith('thread-1', {
				agentId: AGENT_ID,
				resourceId: 'system-chat:user-1',
				sources: ['system_chat', 'sandbox', 'tool'],
			});
		});

		it('gives no files for a new session that has no thread yet', async () => {
			const { controller, attachments, systemAgents } = setup();
			systemAgents.findUsableThread.mockResolvedValue(null);

			const result = await controller.getSessionFiles(
				request({ agentId: AGENT_ID, threadId: 'new-thread' }),
			);

			expect(result).toEqual({ files: [] });
			expect(attachments.listForSystemAgentThread).not.toHaveBeenCalled();
		});

		it('refuses a thread that the user cannot use', async () => {
			const { controller, attachments, systemAgents } = setup();
			systemAgents.findUsableThread.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(
				controller.getSessionFiles(request({ agentId: AGENT_ID, threadId: 'thread-1' })),
			).rejects.toThrow(NotFoundError);
			expect(attachments.listForSystemAgentThread).not.toHaveBeenCalled();
		});
	});
	it('resumes a run through the execution service and closes the stream', async () => {
		const { controller, systemAgents, chatRelay } = setup();
		const execution = {
			send: vi.fn(),
			onExecutionStarted: vi.fn(),
			onChunk: vi.fn(),
			close: vi.fn(),
		};
		chatRelay.createChatStream.mockReturnValue(execution);

		await controller.chatResume(request({}), mock<FlushableResponse>(), AGENT_ID, {
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: { approved: true },
		} as never);

		expect(systemAgents.resumeRun).toHaveBeenCalledWith({
			agentId: AGENT_ID,
			user,
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: { approved: true },
			send: execution.send,
			onExecutionStarted: execution.onExecutionStarted,
		});
		expect(execution.close).toHaveBeenCalled();
	});

	it('sends a refused resume as an error event', async () => {
		const { controller, systemAgents, chatRelay } = setup();
		const execution = {
			send: vi.fn(),
			onExecutionStarted: vi.fn(),
			onChunk: vi.fn(),
			close: vi.fn(),
		};
		chatRelay.createChatStream.mockReturnValue(execution);
		systemAgents.resumeRun.mockRejectedValue(new NotFoundError('Session not found'));

		await controller.chatResume(request({}), mock<FlushableResponse>(), AGENT_ID, {
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: {},
		} as never);

		expect(execution.send).toHaveBeenCalledWith({ type: 'error', message: 'Session not found' });
		expect(execution.close).toHaveBeenCalled();
	});

	it('sends a resume during a running turn with its error code', async () => {
		const { controller, systemAgents, chatRelay } = setup();
		const execution = {
			send: vi.fn(),
			onExecutionStarted: vi.fn(),
			onChunk: vi.fn(),
			close: vi.fn(),
		};
		chatRelay.createChatStream.mockReturnValue(execution);
		systemAgents.resumeRun.mockRejectedValue(new AgentTurnAlreadyRunningError());

		await controller.chatResume(request({}), mock<FlushableResponse>(), AGENT_ID, {
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: {},
		} as never);

		expect(execution.send).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'error', errorCode: 'turn_already_running' }),
		);
	});

	it('reads the history of a usable thread only', async () => {
		const { controller, systemAgents, orchestrator } = setup();
		systemAgents.getUsableThread.mockRejectedValue(new NotFoundError('Session not found'));

		await expect(
			controller.getChatMessages(
				request({ agentId: AGENT_ID, threadId: 'thread-1' }),
				mock<Response>(),
			),
		).rejects.toThrow(NotFoundError);
		expect(orchestrator.getConversationHistory).not.toHaveBeenCalled();
	});

	it('reads one page of older turns without the open suspensions', async () => {
		const { controller, orchestrator, checkpointStorage } = setup();
		orchestrator.getConversationHistory.mockResolvedValue({
			messages: [],
			activeExecutionId: null,
			nextCursor: null,
		});
		checkpointStorage.findSuspendedForThread.mockResolvedValue({
			persistence: { threadId: thread.id, resourceId: 'system-chat:user-1' },
			pendingToolCalls: { 'tc-1': { toolCallId: 'tc-1', runId: 'run-1', suspended: true } },
			messageList: { messages: [] },
		} as never);

		const result = await controller.getChatMessages(
			request({ agentId: AGENT_ID, threadId: 'thread-1' }),
			mock<Response>(),
			{ limit: 20, cursor: '2026-05-07T10:00:00.000Z|execution-1' },
		);

		expect(orchestrator.getConversationHistory).toHaveBeenCalledWith(
			expect.objectContaining({
				page: {
					limit: 20,
					before: { createdAt: new Date('2026-05-07T10:00:00.000Z'), id: 'execution-1' },
				},
			}),
		);
		expect(checkpointStorage.findSuspendedForThread).not.toHaveBeenCalled();
		expect(result).toEqual({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
			nextCursor: null,
		});
	});

	it('rejects an invalid history cursor before it reads the thread', async () => {
		const { controller, systemAgents } = setup();

		await expect(
			controller.getChatMessages(
				request({ agentId: AGENT_ID, threadId: 'thread-1' }),
				mock<Response>(),
				{ limit: 20, cursor: 'invalid' },
			),
		).rejects.toThrow(BadRequestError);
		expect(systemAgents.getUsableThread).not.toHaveBeenCalled();
	});

	it('returns the usage of a usable thread', async () => {
		const { controller, systemAgents } = setup();
		const usage = {
			executions: [],
			total: {
				promptTokens: null,
				completionTokens: null,
				totalTokens: null,
				cacheReadTokens: null,
				cacheWriteTokens: null,
				cost: null,
			},
		};
		systemAgents.getUsage.mockResolvedValue(usage);

		await expect(
			controller.getUsage(request({ agentId: AGENT_ID, threadId: 'thread-1' })),
		).resolves.toBe(usage);
		expect(systemAgents.getUsableThread).toHaveBeenCalledWith(AGENT_ID, user, 'thread-1');
		expect(systemAgents.getUsage).toHaveBeenCalledWith(thread);
	});

	it('reads the usage of a usable thread only', async () => {
		const { controller, systemAgents } = setup();
		systemAgents.getUsableThread.mockRejectedValue(new NotFoundError('Session not found'));

		await expect(
			controller.getUsage(request({ agentId: AGENT_ID, threadId: 'thread-1' })),
		).rejects.toThrow(NotFoundError);
		expect(systemAgents.getUsage).not.toHaveBeenCalled();
	});

	it('cancels a suspended run in the memory scope of the user', async () => {
		const { controller, systemAgents, orchestrator } = setup();
		orchestrator.cancelChatRun.mockResolvedValue(true);

		const result = await controller.cancelChatRun(request({}), mock<Response>(), AGENT_ID, 'run-1');

		expect(systemAgents.assertRegistered).toHaveBeenCalledWith(AGENT_ID);
		expect(orchestrator.cancelChatRun).toHaveBeenCalledWith({
			agentId: AGENT_ID,
			runId: 'run-1',
			resourceId: 'system-chat:user-1',
		});
		expect(result).toEqual({ cancelled: true });
	});

	it('keeps background jobs when a foreground Stop cancels a suspended run', async () => {
		const { controller, orchestrator } = setup();
		orchestrator.cancelChatRun.mockResolvedValue(true);

		await controller.cancelChatRun(request({}), mock<Response>(), AGENT_ID, 'run-1', {
			scope: 'foreground',
		});

		expect(orchestrator.cancelChatRun).toHaveBeenCalledWith({
			agentId: AGENT_ID,
			runId: 'run-1',
			resourceId: 'system-chat:user-1',
			cancelBackgroundJobs: false,
		});
	});

	it('reports a cancelled suspended run with the thread of its checkpoint', async () => {
		const { controller, systemAgents, orchestrator } = setup();
		systemAgents.findThreadIdOfRun.mockResolvedValue('thread-1');
		orchestrator.cancelChatRun.mockResolvedValue(true);

		await controller.cancelChatRun(request({}), mock<Response>(), AGENT_ID, 'run-1');

		expect(systemAgents.findThreadIdOfRun).toHaveBeenCalledWith(AGENT_ID, user, 'run-1');
		expect(systemAgents.reportUserStoppedTurn).toHaveBeenCalledWith({
			agentId: AGENT_ID,
			threadId: 'thread-1',
			userId: 'user-1',
		});
	});

	it('reports the host metadata of the suspended run that a stop cancelled', async () => {
		const { controller, systemAgents, orchestrator } = setup();
		const suspendedHostMetadata = { assistantTurn: { runId: 'run-a' } };
		systemAgents.findThreadIdOfRun.mockResolvedValue('thread-1');
		systemAgents.findSuspendedHostMetadata.mockResolvedValue(suspendedHostMetadata);
		orchestrator.cancelChatRun.mockResolvedValue(true);

		await controller.cancelChatRun(request({}), mock<Response>(), AGENT_ID, 'run-1');

		expect(systemAgents.reportUserStoppedTurn).toHaveBeenCalledWith({
			agentId: AGENT_ID,
			threadId: 'thread-1',
			userId: 'user-1',
			suspendedHostMetadata,
		});
	});

	it('does not report a suspended run that was not cancelled', async () => {
		const { controller, systemAgents, orchestrator } = setup();
		systemAgents.findThreadIdOfRun.mockResolvedValue('thread-1');
		orchestrator.cancelChatRun.mockResolvedValue(false);

		await controller.cancelChatRun(request({}), mock<Response>(), AGENT_ID, 'run-1');

		expect(systemAgents.reportUserStoppedTurn).not.toHaveBeenCalled();
	});
});
