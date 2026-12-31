import type { AgentBackgroundJobSignal } from '@n8n/api-types';
import type { Publisher } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import type { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { ConflictError, NotFoundError } from '@n8n/errors';

import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import { AgentMessageQueueService } from '../agent-message-queue.service';
import type { AgentMessageSteeringService } from '../agent-message-steering.service';
import type { AgentsSettingsService } from '../agents-settings.service';
import type { AgentExecutionUpdateBroadcaster } from '../agent-execution-update-broadcaster';
import type { AgentExecutionService } from '../agent-execution.service';
import type { AgentGoalBasedTelemetryService } from '../agent-goal-based-telemetry.service';
import { AgentWakeService } from '../background/agent-wake.service';
import type { ProjectAgent } from '../entities/agent.entity';
import type { AgentExecution } from '../entities/agent-execution.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { AgentMessageQueue } from '../entities/agent-message-queue.entity';
import type { AgentMessageEntity } from '../entities/agent-message.entity';
import { N8N_CHAT_PRODUCTION_SOURCE } from '../utils/agent-thread-access';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import {
	AgentMessageIdConflictError,
	type AgentMessageRepository,
} from '../repositories/agent-message.repository';
import type { AgentRepository } from '../repositories/agent.repository';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';
import { SYSTEM_CHAT_SOURCE } from '../utils/agent-thread-access';
import { productionChatMemoryResourceId } from '../utils/agent-memory-scope';
import { queuedMessageId } from '../utils/queued-message-id';
import { testCluster } from './test-utils/cluster';

function makeThread(overrides: Partial<AgentExecutionThread> = {}): AgentExecutionThread {
	return mock<AgentExecutionThread>({
		id: 'thread-1',
		projectId: 'project-1',
		agentId: 'agent-1',
		accessScope: 'user',
		ownerId: 'user-1',
		parentThreadId: null,
		taskId: null,
		testTaskId: null,
		...overrides,
	});
}

describe('AgentMessageQueueService', () => {
	const txRunner = mock<TransactionRunner>();
	const repository = mock<AgentMessageQueueRepository>();
	const threadRepository = mock<AgentExecutionThreadRepository>();
	const executionRepository = mock<AgentExecutionRepository>();
	const executionService = mock<AgentExecutionService>();
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const agentRepository = mock<AgentRepository>();
	const attachments = mock<AgentChatAttachmentService>();
	const updates = mock<AgentExecutionUpdateBroadcaster>();
	const messages = mock<AgentMessageRepository>();
	const steering = mock<AgentMessageSteeringService>();
	const settingsService = mock<AgentsSettingsService>();
	const goalBasedTelemetry = mock<AgentGoalBasedTelemetryService>();
	const publisher = mock<Publisher>();
	const cluster = testCluster();

	let systemAgents: SystemAgentRegistry;
	let service: AgentMessageQueueService;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.spyOn(cluster, 'shouldRelayAcrossProcesses').mockReturnValue(false);
		publisher.publishCommand.mockResolvedValue();
		systemAgents = new SystemAgentRegistry();
		// The real policy: the setting covers every agent except a registered system agent.
		settingsService.appliesTo.mockImplementation((agentId) => !systemAgents.has(agentId));
		txRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
		executionService.prepareThread.mockResolvedValue({
			created: false,
			thread: makeThread(),
		});
		executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
			new Map([['thread-1', N8N_CHAT_PRODUCTION_SOURCE]]),
		);
		service = new AgentMessageQueueService(
			txRunner,
			repository,
			threadRepository,
			executionRepository,
			executionService,
			checkpointStorage,
			agentRepository,
			attachments,
			updates,
			messages,
			steering,
			settingsService,
			systemAgents,
			goalBasedTelemetry,
			cluster,
			publisher,
			mockLogger(),
		);
	});

	describe('announceAvailable', () => {
		it('kicks the local consumer and does not publish outside queue mode', () => {
			const onAvailable = vi.fn();
			service.onAvailable = onAvailable;
			service.announceAvailable('thread-1');
			expect(onAvailable).toHaveBeenCalledWith('thread-1');
			expect(publisher.publishCommand).not.toHaveBeenCalled();
		});

		it('tells other processes in queue mode', () => {
			vi.spyOn(cluster, 'shouldRelayAcrossProcesses').mockReturnValue(true);
			service.announceAvailable('thread-1');
			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'agent-queue-available',
				payload: { threadId: 'thread-1' },
			});
		});
	});

	describe('prepareSessionStop', () => {
		it('locks the session and clears all pending input before notifying clients', async () => {
			threadRepository.lockById.mockResolvedValue(makeThread());
			executionRepository.findRunningByThread.mockResolvedValue([
				mock<AgentExecution>({ id: 'execution-1' }),
			]);
			repository.listPending.mockResolvedValue([
				mock<AgentMessageQueue>({
					id: 'queue-1',
					messageId: 'message-1',
					message: mock<AgentMessageEntity>({
						content: {
							role: 'user',
							content: [
								{ type: 'text', text: 'Next' },
								{ type: 'file', fileRef: { id: 'attachment-1' } },
							],
						},
					}),
				}),
				mock<AgentMessageQueue>({
					id: 'queue-2',
					messageId: 'message-2',
					steeringExecutionId: 'execution-1',
					message: mock<AgentMessageEntity>({
						content: { role: 'user', content: [{ type: 'text', text: 'Steer' }] },
					}),
				}),
			]);

			expect(await service.prepareSessionStop('thread-1')).toEqual({
				executionIds: ['execution-1'],
				queueIds: ['queue-1', 'queue-2'],
				attachmentIds: ['attachment-1'],
			});

			expect(threadRepository.lockById).toHaveBeenCalledExactlyOnceWith(
				'thread-1',
				expect.anything(),
			);
			expect(threadRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(
				repository.listPending.mock.invocationCallOrder[0],
			);
			expect(repository.discardPendingForSession).toHaveBeenCalledExactlyOnceWith(
				'thread-1',
				expect.anything(),
			);
			expect(messages.clearPendingInput.mock.calls.map(([id]) => id)).toEqual([
				'message-1',
				'message-2',
			]);
			expect(updates.notifyQueueUpdated).toHaveBeenCalledExactlyOnceWith('thread-1');
			expect(messages.clearPendingInput.mock.invocationCallOrder[1]).toBeLessThan(
				updates.notifyQueueUpdated.mock.invocationCallOrder[0],
			);
		});

		it('discards pending work without clearing input when audit history must remain', async () => {
			threadRepository.lockById.mockResolvedValue(makeThread());
			executionRepository.findRunningByThread.mockResolvedValue([]);
			repository.listPending.mockResolvedValue([
				mock<AgentMessageQueue>({
					id: 'queue-1',
					messageId: 'message-1',
					message: mock<AgentMessageEntity>({
						content: { role: 'user', content: [{ type: 'text', text: 'Keep this request.' }] },
					}),
				}),
			]);

			await service.prepareSessionStop('thread-1', { preserveInput: true });

			expect(repository.discardPendingForSession).toHaveBeenCalledWith(
				'thread-1',
				expect.anything(),
			);
			expect(messages.clearPendingInput).not.toHaveBeenCalled();
			expect(threadRepository.lockById.mock.invocationCallOrder[0]).toBeLessThan(
				repository.discardPendingForSession.mock.invocationCallOrder[0],
			);
		});

		it('does not discard input when the session no longer exists', async () => {
			threadRepository.lockById.mockResolvedValue(null);
			await expect(service.prepareSessionStop('thread-1')).rejects.toThrow(NotFoundError);
			expect(repository.discardPendingForSession).not.toHaveBeenCalled();
			expect(updates.notifyQueueUpdated).not.toHaveBeenCalled();
		});

		it('does not notify clients when the transaction fails', async () => {
			txRunner.run.mockRejectedValueOnce(new Error('Transaction failed'));
			await expect(service.prepareSessionStop('thread-1')).rejects.toThrow('Transaction failed');
			expect(updates.notifyQueueUpdated).not.toHaveBeenCalled();
		});
	});

	describe('claimNext', () => {
		it('reads the Agents setting before it locks the thread', async () => {
			settingsService.getEnabled.mockResolvedValue(true);
			threadRepository.lockById.mockResolvedValue(null);

			await service.claimNext('thread-1', async () => true);

			// Disabling Agents locks the setting and then the threads. The same order prevents a deadlock.
			const [settingsCall] = settingsService.getEnabled.mock.invocationCallOrder;
			const [lockCall] = threadRepository.lockById.mock.invocationCallOrder;
			expect(settingsCall).toBeLessThan(lockCall);
		});

		it('does not claim a project agent thread while Agents are turned off', async () => {
			settingsService.getEnabled.mockResolvedValue(false);
			threadRepository.lockById.mockResolvedValue(makeThread());

			expect(await service.claimNext('thread-1', async () => true)).toBeNull();
			expect(steering.releaseInactive).not.toHaveBeenCalled();
		});

		it('keeps claiming a system agent thread while Agents are turned off', async () => {
			systemAgents.register(mock<SystemAgentProvider>({ agentId: 'system-agent' }));
			settingsService.getEnabled.mockResolvedValue(false);
			threadRepository.lockById.mockResolvedValue(makeThread({ agentId: 'system-agent' }));
			steering.releaseInactive.mockResolvedValue(false);
			executionRepository.existsRunningByThread.mockResolvedValue(true);

			// A running turn blocks the claim, but only after the setting check let the thread through.
			expect(await service.claimNext('thread-1', async () => true)).toBeNull();
			expect(steering.releaseInactive).toHaveBeenCalled();
		});
	});

	describe('queued stop reports', () => {
		const stop = () => ({
			threadId: 'thread-1',
			planId: null,
			requestedAt: new Date().toISOString(),
			generation: { executionIds: [], jobIds: ['job-1'], threadIds: [] },
			failures: [],
			pause: { id: 'stop-1', requestsCompleted: true },
		});

		beforeEach(() => {
			settingsService.getEnabled.mockResolvedValue(true);
			threadRepository.lockById.mockResolvedValue(makeThread());
			threadRepository.findTaskStop.mockResolvedValue(stop());
			threadRepository.findStopTargetsStillActive.mockResolvedValue([]);
			threadRepository.findJobsCapturedByStop.mockResolvedValue([]);
			executionRepository.existsRunningByThread.mockResolvedValue(false);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(null);
			repository.findActive.mockResolvedValue(null);
			repository.findHead.mockResolvedValue(
				mock<AgentMessageQueue>({
					id: 'queue-1',
					steeringExecutionId: null,
					payload: { kind: 'preview', stopReportId: 'stop-1' },
					message: mock<AgentMessageEntity>({
						resourceId: 'draft-chat:user-1',
						content: { role: 'user', content: [{ type: 'text', text: 'Summarize the stop' }] },
						origin: { source: 'chat', hidden: true },
					}),
				}),
			);
			executionService.reserveExecution.mockResolvedValue(
				mock<Awaited<ReturnType<AgentExecutionService['reserveExecution']>>>({
					execution: mock<AgentExecution>({ id: 'report-1', startedAt: new Date() }),
					inputMessageIds: ['message-1'],
				}),
			);
		});

		it('restores the chat mode of a queued preview message when it is claimed', async () => {
			repository.findHead.mockResolvedValue(
				mock<AgentMessageQueue>({
					id: 'queue-1',
					steeringExecutionId: null,
					payload: { kind: 'preview', stopReportId: 'stop-1', mode: 'test' },
					message: mock<AgentMessageEntity>({
						resourceId: 'draft-chat:user-1',
						content: { role: 'user', content: [{ type: 'text', text: 'Summarize the stop' }] },
						origin: { source: 'chat', hidden: true },
					}),
				}),
			);

			const claimed = await service.claimNext('thread-1', async () => true);

			expect(claimed?.payload).toMatchObject({ kind: 'preview', mode: 'test' });
		});

		it('holds the head while captured work runs and claims it after settlement', async () => {
			threadRepository.findStopTargetsStillActive.mockResolvedValueOnce([
				{ jobId: 'job-1', title: 'Research' },
			]);

			expect(await service.claimNext('thread-1', async () => true)).toBeNull();
			expect(executionService.reserveExecution).not.toHaveBeenCalled();

			const claimed = await service.claimNext('thread-1', async () => true);

			expect(claimed?.recording).toMatchObject({
				acceptsSteering: false,
				hideUserMessageFromTranscript: true,
				queueItemId: 'queue-1',
			});
			expect(threadRepository.saveStop).toHaveBeenCalledWith(
				expect.objectContaining({
					pause: expect.objectContaining({ reportExecutionId: 'report-1' }),
				}),
				expect.anything(),
			);
		});

		it('waits until cancellation requests finish even when the captured set is empty', async () => {
			threadRepository.findTaskStop.mockResolvedValue({ ...stop(), pause: { id: 'stop-1' } });

			expect(await service.claimNext('thread-1', async () => true)).toBeNull();
		});

		it('reports a known cancellation failure instead of waiting indefinitely for that job', async () => {
			const failure = { jobId: 'job-1', title: 'Research' };
			threadRepository.findTaskStop.mockResolvedValue({ ...stop(), failures: [failure] });
			threadRepository.findStopTargetsStillActive.mockResolvedValue([failure]);

			const claimed = await service.claimNext('thread-1', async () => true);

			expect(claimed?.payload.message).toContain('Research');
			expect(claimed?.payload.message).toContain('failures');
		});

		it('runs the report after the deadline and records work that did not stop as failures', async () => {
			const waiting = { jobId: 'job-1', title: 'Research' };
			threadRepository.findTaskStop.mockResolvedValue({
				...stop(),
				requestedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
				pause: { id: 'stop-1' },
			});
			threadRepository.findStopTargetsStillActive.mockResolvedValue([waiting]);

			const claimed = await service.claimNext('thread-1', async () => true);

			expect(claimed?.payload.message).toContain('Research');
			expect(threadRepository.saveStop).toHaveBeenCalledWith(
				expect.objectContaining({ failures: [waiting] }),
				expect.anything(),
			);
		});

		it('requests a wake for held background results after the report settles', async () => {
			const wake = mock<AgentWakeService>();
			Container.set(AgentWakeService, wake);
			repository.findActive.mockResolvedValue(
				mock<AgentMessageQueue>({
					threadId: 'thread-1',
					executionId: 'report-1',
					payload: { kind: 'preview', stopReportId: 'stop-1' },
				}),
			);

			await service.settle('thread-1', 'report-1');

			expect(threadRepository.finalizeStopReport).toHaveBeenCalledWith(
				'thread-1',
				'stop-1',
				'report-1',
				expect.anything(),
			);
			expect(wake.requestWake).toHaveBeenCalledWith('thread-1');
		});

		it('stores the report as hidden internal input in the caller transaction', async () => {
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));

			await service.enqueueStopReport(makeThread(), 'stop-1', 'Summarize the stop', {});

			expect(messages.createInput).toHaveBeenCalledWith(
				expect.objectContaining({ origin: { source: 'chat', hidden: true, stopReport: true } }),
				expect.anything(),
			);
			expect(repository.enqueue).toHaveBeenCalledWith(
				'thread-1',
				'message-1',
				{ kind: 'preview', stopReportId: 'stop-1' },
				expect.anything(),
			);
		});

		it('stores an n8n Chat report with the n8n Chat source, kind and memory', async () => {
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));

			await service.enqueueStopReport(makeThread(), 'stop-1', 'Summarize the stop', {}, 'n8n-chat');

			expect(messages.createInput).toHaveBeenCalledWith(
				expect.objectContaining({
					resourceId: productionChatMemoryResourceId('user-1'),
					origin: { source: N8N_CHAT_PRODUCTION_SOURCE, hidden: true, stopReport: true },
				}),
				expect.anything(),
			);
			expect(repository.enqueue).toHaveBeenCalledWith(
				'thread-1',
				'message-1',
				{ kind: 'n8n_chat', stopReportId: 'stop-1' },
				expect.anything(),
			);
		});
	});

	describe('integration messages', () => {
		it('keeps the chat mode of a preview message in the dispatch', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(mock<ProjectAgent>({ name: 'Agent' }));
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));
			repository.enqueue.mockResolvedValue(mock<AgentMessageQueue>({ threadId: 'thread-1' }));

			await service.enqueue({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'new',
				source: 'chat',
				payload: {
					kind: 'preview',
					message: 'hello',
					resourceId: 'draft-chat:user-1',
					userId: 'user-1',
					mode: 'test',
				},
			});

			expect(repository.enqueue).toHaveBeenCalledWith(
				'thread-1',
				'message-1',
				{ kind: 'preview', mode: 'test' },
				expect.anything(),
			);
		});

		it('stores the typed platform context on the origin, outside the dispatch', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(mock<ProjectAgent>({ name: 'Agent' }));
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));
			repository.enqueue.mockResolvedValue(mock<AgentMessageQueue>({ threadId: 'thread-1' }));
			const integrationOrigin = {
				type: 'slack' as const,
				workspaceId: 'T1',
				conversationKind: 'channel' as const,
				channelId: 'C1',
			};

			await service.enqueue({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'new',
				source: 'slack',
				payload: {
					kind: 'integration',
					message: 'hello',
					modelMessage: 'hello',
					resourceId: 'resource-1',
					credentialId: 'credential-1',
					platformThreadId: 'slack:C1:1.2',
					author: { id: 'U1', name: 'Alice' },
					integrationOrigin,
					sender: { userId: 'U1', userName: 'alice', fullName: 'Alice', isBot: false, isMe: false },
					messageContext: {
						integrationConnectionId: 'connection-1',
						platform: 'slack',
						messageId: 'platform-message-1',
						target: { type: 'thread', threadId: 'slack:C1:1.2' },
						updatedAt: '2026-10-21T00:00:00.000Z',
					},
					contextConversation: { threadId: 'thread-1', resourceId: 'U1' },
				},
			});

			expect(messages.createInput).toHaveBeenCalledWith(
				expect.objectContaining({
					origin: {
						source: 'slack',
						integrationConnectionId: 'connection-1',
						platformMessageId: 'platform-message-1',
						platformThreadId: 'slack:C1:1.2',
						integration: integrationOrigin,
					},
				}),
				expect.anything(),
			);
			expect(repository.enqueue).toHaveBeenCalledWith(
				'thread-1',
				'message-1',
				expect.not.objectContaining({ integrationOrigin }),
				expect.anything(),
			);
		});
	});

	describe('episodic scope', () => {
		it.each([
			['a resolved scope', { writeScopeId: 'slack:T1:C1', readScopeIds: ['slack:T1:C1'] }],
			['a disabled marker', { disabled: true as const }],
		])('keeps %s in the dispatch', async (_label, episodicScope) => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(mock<ProjectAgent>({ name: 'Agent' }));
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));
			repository.enqueue.mockResolvedValue(mock<AgentMessageQueue>({ threadId: 'thread-1' }));

			await service.enqueue({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'new',
				source: 'slack',
				payload: {
					kind: 'integration',
					message: 'hello',
					modelMessage: 'hello',
					resourceId: 'resource-1',
					credentialId: 'credential-1',
					platformThreadId: 'slack:C1:1.2',
					author: { id: 'U1', name: 'Alice' },
					episodicScope,
					sender: { userId: 'U1', userName: 'alice', fullName: 'Alice', isBot: false, isMe: false },
					messageContext: {
						integrationConnectionId: 'connection-1',
						platform: 'slack',
						messageId: 'platform-message-1',
						target: { type: 'thread', threadId: 'slack:C1:1.2' },
						updatedAt: '2026-10-21T00:00:00.000Z',
					},
					contextConversation: { threadId: 'thread-1', resourceId: 'U1' },
				},
			});

			expect(repository.enqueue).toHaveBeenCalledWith(
				'thread-1',
				'message-1',
				expect.objectContaining({ episodicScope }),
				expect.anything(),
			);
		});
	});

	describe('schedule tests', () => {
		const payload = {
			kind: 'preview' as const,
			userId: 'user-1',
			messageId: 'client-message-1',
			message: 'Summarize',
			resourceId: 'draft-chat:user-1',
		};
		const enqueue = async (sessionMode: 'new' | 'existing', taskId?: string) =>
			await service.enqueue({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode,
				source: 'chat',
				payload: { ...payload, ...(taskId ? { taskId } : {}) },
			});

		beforeEach(() => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(mock<ProjectAgent>({ name: 'Agent' }));
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));
			repository.enqueue.mockResolvedValue(mock<AgentMessageQueue>({ threadId: 'thread-1' }));
		});

		it('marks the new session as a test of the task', async () => {
			executionService.prepareThread.mockResolvedValue({ created: true, thread: makeThread() });
			await enqueue('new', 'task-1');

			expect(executionService.prepareThread).toHaveBeenCalledWith(
				expect.objectContaining({ threadMetadata: { testTaskId: 'task-1' } }),
				expect.anything(),
			);
			expect(repository.enqueue).toHaveBeenCalledWith(
				'thread-1',
				'message-1',
				{ kind: 'preview' },
				expect.anything(),
			);
		});

		it('refuses a new message in a schedule test session', async () => {
			executionService.prepareThread.mockResolvedValue({
				created: false,
				thread: makeThread({ testTaskId: 'task-1' }),
			});

			await expect(enqueue('existing')).rejects.toThrow('A schedule test runs once');
			expect(updates.notifyQueueUpdated).not.toHaveBeenCalled();
		});

		it('refuses a schedule test in an existing chat session', async () => {
			executionService.prepareThread.mockResolvedValue({
				created: false,
				thread: makeThread(),
			});

			await expect(enqueue('new', 'task-1')).rejects.toThrow(
				'A schedule test must start a new session',
			);
			expect(updates.notifyQueueUpdated).not.toHaveBeenCalled();
		});

		it('treats a re-sent first message as a duplicate', async () => {
			executionService.prepareThread.mockResolvedValue({
				created: false,
				thread: makeThread({ testTaskId: 'task-1' }),
			});
			messages.createInput.mockRejectedValue(
				new AgentMessageIdConflictError(
					queuedMessageId('agent-1', 'thread-1', { ...payload, taskId: 'task-1' })!,
				),
			);

			await expect(enqueue('new', 'task-1')).resolves.toEqual({ status: 'duplicate' });
		});
	});

	describe('hidden system turns', () => {
		const systemThread = () => makeThread({ agentId: 'system-agent' });

		function queuedItem(id: string, hidden: boolean): AgentMessageQueue {
			return mock<AgentMessageQueue>({
				id,
				payload: { kind: 'system' },
				steeringOrder: null,
				steeringExecutionId: null,
				createdAt: new Date('2026-10-19T00:00:00Z'),
				message: {
					content: { role: 'user', content: [{ type: 'text', text: id }] },
					origin: hidden
						? { source: SYSTEM_CHAT_SOURCE, hidden: true }
						: { source: SYSTEM_CHAT_SOURCE },
				},
			});
		}

		beforeEach(() => {
			systemAgents.register(
				mock<SystemAgentProvider>({ agentId: 'system-agent', name: 'System agent' }),
			);
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', SYSTEM_CHAT_SOURCE]]),
			);
		});

		it('stores a hidden message with a hidden origin, outside the dispatch', async () => {
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));
			repository.enqueue.mockResolvedValue(mock<AgentMessageQueue>({ threadId: 'thread-1' }));
			const backgroundJobSignal = {
				tasks: [{ id: 'job-1', title: 'Read page title', kind: 'subagent', status: 'completed' }],
			} satisfies AgentBackgroundJobSignal;

			await service.enqueue({
				agentId: 'system-agent',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'existing',
				source: SYSTEM_CHAT_SOURCE,
				payload: {
					kind: 'system',
					userId: 'user-1',
					message: 'Continue the build',
					resourceId: 'system-chat:user-1',
					options: { followUp: true },
					hidden: true,
					backgroundJobSignal,
				},
			});

			expect(messages.createInput).toHaveBeenCalledWith(
				expect.objectContaining({ origin: { source: SYSTEM_CHAT_SOURCE, hidden: true } }),
				expect.anything(),
			);
			expect(repository.enqueue).toHaveBeenCalledWith(
				'thread-1',
				'message-1',
				// The chat shows the step of the ended jobs from the signal.
				{ kind: 'system', options: { followUp: true }, backgroundJobSignal },
				expect.anything(),
			);
		});

		it('stores a visible message without a hidden origin', async () => {
			messages.createInput.mockResolvedValue(mock({ id: 'message-1' }));
			repository.enqueue.mockResolvedValue(mock<AgentMessageQueue>({ threadId: 'thread-1' }));

			await service.enqueue({
				agentId: 'system-agent',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'existing',
				source: SYSTEM_CHAT_SOURCE,
				payload: {
					kind: 'system',
					userId: 'user-1',
					message: 'hello',
					resourceId: 'system-chat:user-1',
				},
			});

			expect(messages.createInput).toHaveBeenCalledWith(
				expect.objectContaining({ origin: { source: SYSTEM_CHAT_SOURCE } }),
				expect.anything(),
			);
		});

		it('leaves hidden messages out of the pending list', async () => {
			threadRepository.findOneBy.mockResolvedValue(systemThread());
			repository.listPending.mockResolvedValue([
				queuedItem('visible', false),
				queuedItem('hidden', true),
			]);
			steering.findEligible.mockResolvedValue(null);

			const result = await service.listPending({
				projectId: 'project-1',
				agentId: 'system-agent',
				threadId: 'thread-1',
				userId: 'user-1',
				kind: 'system',
			});

			expect(result.items.map((item) => item.id)).toEqual(['visible']);
		});
	});

	describe('system threads', () => {
		const systemThread = makeThread({ agentId: 'system-agent' });

		beforeEach(() => {
			systemAgents.register(
				mock<SystemAgentProvider>({ agentId: 'system-agent', name: 'System agent' }),
			);
			threadRepository.findOneBy.mockResolvedValue(systemThread);
			repository.listPending.mockResolvedValue([]);
			steering.findEligible.mockResolvedValue(null);
		});

		it('lists the queue of a system thread before its first execution', async () => {
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(new Map());

			const result = await service.listPending({
				projectId: 'project-1',
				agentId: 'system-agent',
				threadId: 'thread-1',
				userId: 'user-1',
				kind: 'system',
			});

			expect(result).toEqual({ items: [], steerableExecutionId: null });
		});

		it('refuses the Preview queue of a system thread before its first execution', async () => {
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(new Map());

			await expect(
				service.listPending({
					projectId: 'project-1',
					agentId: 'system-agent',
					threadId: 'thread-1',
					userId: 'user-1',
					kind: 'preview',
				}),
			).rejects.toThrow('Session not found');
		});

		it('refuses the system queue of a project agent thread with a system source', async () => {
			threadRepository.findOneBy.mockResolvedValue(makeThread());
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', SYSTEM_CHAT_SOURCE]]),
			);

			await expect(
				service.listPending({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					userId: 'user-1',
					kind: 'system',
				}),
			).rejects.toThrow('Session not found');
		});
	});

	describe('listPending', () => {
		it.each(['preview', 'n8n_chat'] as const)(
			'reports the steerable execution for a %s thread',
			async (kind) => {
				threadRepository.findOneBy.mockResolvedValue(makeThread());
				repository.listPending.mockResolvedValue([]);
				steering.findEligible.mockResolvedValue(mock<AgentExecution>({ id: 'execution-1' }));
				// Preview threads reach `assertUserChatAccess` through the 'chat' source.
				if (kind === 'preview') {
					executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
						new Map([['thread-1', 'chat']]),
					);
				}

				const result = await service.listPending({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					userId: 'user-1',
					kind,
				});

				expect(result.steerableExecutionId).toBe('execution-1');
			},
		);

		it('does not look up a steerable execution for an empty thread', async () => {
			threadRepository.findOneBy.mockResolvedValue(null);

			const result = await service.listPending({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				kind: 'n8n_chat',
			});

			expect(result).toEqual({ items: [], steerableExecutionId: null });
			expect(steering.findEligible).not.toHaveBeenCalled();
		});
	});

	describe('reorderPending', () => {
		it.each(['preview', 'n8n_chat'] as const)('reorders items of kind %s', async (kind) => {
			threadRepository.lockById.mockResolvedValue(
				makeThread({
					parentThreadId: null,
				}),
			);
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', kind === 'preview' ? 'chat' : N8N_CHAT_PRODUCTION_SOURCE]]),
			);
			repository.movePending.mockResolvedValue(true);

			await service.reorderPending({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				queueId: '1',
				targetQueueId: '2',
				expectedQueueIds: ['1', '2'],
				kind,
			});

			expect(repository.movePending).toHaveBeenCalledWith(
				'thread-1',
				'1',
				'2',
				['1', '2'],
				kind,
				expect.anything(),
			);
			expect(updates.notifyQueueUpdated).toHaveBeenCalledWith('thread-1');
		});

		it('rejects when the repository reports the range has changed (e.g. a mixed-kind range)', async () => {
			threadRepository.lockById.mockResolvedValue(makeThread());
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', N8N_CHAT_PRODUCTION_SOURCE]]),
			);
			repository.movePending.mockResolvedValue(false);

			await expect(
				service.reorderPending({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					userId: 'user-1',
					queueId: '1',
					targetQueueId: '2',
					expectedQueueIds: ['1', '2'],
					kind: 'n8n_chat',
				}),
			).rejects.toThrow(ConflictError);
		});
	});

	describe('steer', () => {
		it.each(['preview', 'n8n_chat'] as const)('accepts a queued item of kind %s', async (kind) => {
			threadRepository.lockById.mockResolvedValue(makeThread());
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', kind === 'preview' ? 'chat' : N8N_CHAT_PRODUCTION_SOURCE]]),
			);
			repository.findItem.mockResolvedValue(
				mock<AgentMessageQueue>({
					id: '1',
					payload: { kind },
					executionId: null,
					steeringExecutionId: null,
				}),
			);
			steering.findEligible.mockResolvedValue(mock<AgentExecution>({ id: 'execution-1' }));
			repository.reserveSteering.mockResolvedValue(true);

			await service.steer({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				queueId: '1',
				executionId: 'execution-1',
				kind,
			});

			expect(repository.reserveSteering).toHaveBeenCalledWith(
				'thread-1',
				'1',
				'execution-1',
				expect.anything(),
			);
		});

		async function steerTestMessage(testChat: boolean) {
			threadRepository.lockById.mockResolvedValue(makeThread({ testChat }));
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', 'chat']]),
			);
			repository.findItem.mockResolvedValue(
				mock<AgentMessageQueue>({
					id: '1',
					payload: { kind: 'preview', mode: 'test' } as AgentMessageQueue['payload'],
					executionId: null,
					steeringExecutionId: null,
				}),
			);
			steering.findEligible.mockResolvedValue(mock<AgentExecution>({ id: 'execution-1' }));
			repository.reserveSteering.mockResolvedValue(true);
			return await service.steer({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				queueId: '1',
				executionId: 'execution-1',
				kind: 'preview',
			});
		}

		it('never steers a message that asked for a test run into a live run', async () => {
			const steered = steerTestMessage(false);
			await expect(steered).rejects.toThrow(ConflictError);
			await expect(steered).rejects.toThrow('This chat runs live');
			expect(repository.reserveSteering).not.toHaveBeenCalled();
		});

		it("steers a message that asked for a test run into a test chat's run", async () => {
			await steerTestMessage(true);
			expect(repository.reserveSteering).toHaveBeenCalledWith(
				'thread-1',
				'1',
				'execution-1',
				expect.anything(),
			);
		});

		it('rejects an item whose kind does not match the request (e.g. an integration item)', async () => {
			threadRepository.lockById.mockResolvedValue(makeThread());
			executionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', N8N_CHAT_PRODUCTION_SOURCE]]),
			);
			repository.findItem.mockResolvedValue(
				mock<AgentMessageQueue>({
					id: '1',
					payload: { kind: 'integration' } as unknown as AgentMessageQueue['payload'],
					executionId: null,
					steeringExecutionId: null,
				}),
			);

			await expect(
				service.steer({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					userId: 'user-1',
					queueId: '1',
					executionId: 'execution-1',
					kind: 'n8n_chat',
				}),
			).rejects.toThrow(ConflictError);
			expect(repository.reserveSteering).not.toHaveBeenCalled();
		});
	});

	describe('goal-based session start telemetry', () => {
		it('tracks session start only when enqueue creates a new project agent thread', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue({
				id: 'agent-1',
				name: 'Researcher',
			} as never);
			messages.createInput.mockResolvedValue(mock<AgentMessageEntity>({ id: 'msg-1' }));
			repository.enqueue.mockResolvedValue(
				mock<AgentMessageQueue>({ id: 'queue-1', threadId: 'thread-1' }),
			);

			executionService.prepareThread.mockResolvedValueOnce({
				created: true,
				thread: makeThread(),
			});

			await service.enqueue({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'new',
				source: 'chat',
				payload: {
					kind: 'preview',
					userId: 'user-1',
					messageId: 'msg-id-1',
					resourceId: 'draft-chat:user-1',
					message: 'Research vendors',
				},
			});

			expect(goalBasedTelemetry.trackSessionStarted).toHaveBeenCalledExactlyOnceWith({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				runType: 'test',
				source: 'chat',
			});

			goalBasedTelemetry.trackSessionStarted.mockClear();
			executionService.prepareThread.mockResolvedValueOnce({
				created: false,
				thread: makeThread(),
			});

			await service.enqueue({
				agentId: 'agent-1',
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'existing',
				source: 'chat',
				payload: {
					kind: 'preview',
					userId: 'user-1',
					messageId: 'msg-id-2',
					resourceId: 'draft-chat:user-1',
					message: 'Follow up',
				},
			});

			expect(goalBasedTelemetry.trackSessionStarted).not.toHaveBeenCalled();
		});

		it('does not track session start for system agent payloads', async () => {
			systemAgents.register(
				mock<SystemAgentProvider>({ agentId: 'assistant', name: 'n8n Assistant' }),
			);
			messages.createInput.mockResolvedValue(mock<AgentMessageEntity>({ id: 'msg-1' }));
			repository.enqueue.mockResolvedValue(
				mock<AgentMessageQueue>({ id: 'queue-1', threadId: 'thread-sys' }),
			);
			executionService.prepareThread.mockResolvedValueOnce({
				created: true,
				thread: makeThread({ id: 'thread-sys', agentId: 'assistant' }),
			});

			await service.enqueue({
				agentId: 'assistant',
				projectId: 'project-1',
				threadId: 'thread-sys',
				sessionMode: 'new',
				source: 'system_chat',
				payload: {
					kind: 'system',
					userId: 'user-1',
					messageId: 'msg-id-sys',
					resourceId: 'system-chat:user-1',
					message: 'Help me build a workflow',
				},
			});

			expect(goalBasedTelemetry.trackSessionStarted).not.toHaveBeenCalled();
		});
	});
});
