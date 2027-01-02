import { AsyncLocalStorage } from 'node:async_hooks';

import type { SerializableAgentState, Workspace } from '@n8n/agents';
import {
	resolveModelCapabilities,
	type AgentBackgroundJobSignal,
	type AgentSseEvent,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { TransactionRunner, User } from '@n8n/db';
import { ConflictError, NotFoundError, UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';
import { FileNotFoundError } from 'n8n-core';
import { Readable } from 'node:stream';

import type { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import type { CredentialsService } from '@/credentials/credentials.service';
import { userHasScopes } from '@/permissions.ee/check-access';

import type { AgentChatAttachmentService } from '../../agent-chat-attachment.service';
import type { AgentChatExecutionService } from '../../agent-chat-execution.service';
import type { AgentRunTracingService } from '../../agent-run-tracing.service';
import type {
	AgentBackgroundJobService,
	BackgroundJobWithSuspension,
} from '../../background/agent-background-job.service';
import type { CloudBrowserAvailabilityService } from '../../cloud-browser/cloud-browser-availability.service';
import type {
	CloudBrowserJobState,
	CloudBrowserSessionManager,
} from '../../cloud-browser/cloud-browser-session-manager';
import { AgentConversationStateService } from '../../agent-conversation-state.service';
import { AgentFormattedTurnError } from '../../agent-formatted-turn.error';
import type { AgentExecutionService } from '../../agent-execution.service';
import type { AgentFileBridge } from '../../agent-file-bridge.service';
import type { AgentSandboxFilesService } from '../../agent-sandbox-files.service';
import { toChatErrorEvent } from '../../agent-sse-stream';
import { hashAgentSandboxPrincipal } from '../../agent-sandbox-principal';
import { AgentTurnAlreadyRunningError } from '../../agent-turn-already-running.error';
import type {
	AgentMessageQueueService,
	ClaimedAgentMessage,
} from '../../agent-message-queue.service';
import type {
	AgentTurnExecutionService,
	AgentTurnRequest,
} from '../../agent-turn-execution.service';
import { AgentsCredentialProvider } from '../../adapters/agents-credential-provider';
import type { SubAgentBackgroundRunner } from '../../background/sub-agent-background-runner';
import type { AgentChatAttachment } from '../../entities/agent-chat-attachment.entity';
import type { AgentBackgroundJob } from '../../entities/agent-background-job.entity';
import type { AgentExecutionThread } from '../../entities/agent-execution-thread.entity';
import { ExecutionRecorder, type TimelineEvent } from '../../execution-recorder';
import type { N8NCheckpointStorage } from '../../integrations/n8n-checkpoint-storage';
import type { N8nMemory, N8nMemoryImpl } from '../../integrations/n8n-memory';
import type { AgentThreadGrantRepository } from '../../repositories/agent-thread-grant.repository';
import type {
	AgentExecutionRepository,
	AgentExecutionUsageRow,
} from '../../repositories/agent-execution.repository';
import type { AgentExecutionThreadRepository } from '../../repositories/agent-execution-thread.repository';
import type { AgentExecutionStreamChunk } from '../../types/agent-steering';
import type { AgentTurnFinalizeOutcome, FormattedTurnError } from '../../types/agent-turn-outcome';
import { systemChatMemoryResourceId } from '../../utils/agent-memory-scope';
import { executionToMessagesDto } from '../../utils/execution-to-message-mapper';
import { SystemAgentExecutionService } from '../system-agent-execution.service';
import type { SystemAgentRegistrationService } from '../system-agent-registration.service';
import { SystemAgentRegistry } from '../system-agent-registry';
import type {
	SystemAgentProvider,
	SystemAgentTurn,
	SystemAgentTurnHandle,
	SystemAgentWorkspaceSource,
} from '../system-agent.types';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

const AGENT_ID = 'test-assistant';
const user = mock<User>({ id: 'user-1' });
// Frozen: the service changes the threads it returns, so each test gets a copy.
const thread = Object.freeze({
	id: 'thread-1',
	agentId: AGENT_ID,
	agentName: 'Test Assistant',
	projectId: 'project-1',
	accessScope: 'user',
	ownerId: 'user-1',
	parentThreadId: null,
} as AgentExecutionThread);

/** The checkpoint of a turn that waits for the answer to one tool call. */
function suspendedCheckpoint(resourceId = 'system-chat:user-1') {
	return {
		runId: 'run-1',
		pendingToolCalls: {
			'tc-1': {
				toolCallId: 'tc-1',
				toolName: 'ask-user',
				input: {},
				suspended: true,
				suspendPayload: { requestId: 'req-1' },
				resumeSchema: {},
				runId: 'run-1',
			},
		},
		persistence: {
			threadId: 'thread-1',
			resourceId,
			hostMetadata: { turnOptions: { runId: 'host-run-1' } },
		},
	};
}

/** A provider-defined lease type. The runtime never looks inside it. */
interface TestLease {
	sandboxName: string;
}

/**
 * `outcome` is what the runtime reports through `onBeforeFinalize` after the
 * chunks. `null` means the turn has no execution record, so no report.
 */
function setup(
	chunks: AgentExecutionStreamChunk[] = [],
	outcome: Omit<AgentTurnFinalizeOutcome, 'executionId'> | null = { status: 'completed' },
	workspace?: SystemAgentWorkspaceSource<TestLease>,
) {
	const registry = new SystemAgentRegistry();
	const threadRepository = mock<AgentExecutionThreadRepository>();
	const executionRepository = mock<AgentExecutionRepository>();
	const turnExecutionService = mock<AgentTurnExecutionService>();
	const messageQueue = mock<AgentMessageQueueService>();
	const checkpointStorage = mock<N8NCheckpointStorage>();
	const executionService = mock<AgentExecutionService>();
	const chatExecutionService = mock<AgentChatExecutionService>();
	const attachmentService = mock<AgentChatAttachmentService>();
	const agentMemory = mock<N8nMemoryImpl>();
	const n8nMemory = mock<N8nMemory>();
	n8nMemory.getImplementation.mockReturnValue(agentMemory);
	const agentCheckpointStore = mock<ReturnType<N8NCheckpointStorage['getStorage']>>();
	checkpointStorage.getStorage.mockReturnValue(agentCheckpointStore);
	const threadGrants = mock<AgentThreadGrantRepository>();
	const sandboxFiles = mock<AgentSandboxFilesService>({ maxImportBytes: 200 * 1024 * 1024 });
	const fileBridge = mock<AgentFileBridge>();
	const binaryDataAccess = mock<BinaryDataAccessService>();
	binaryDataAccess.assertIsAllowed.mockRejectedValue(new Error('not allowed'));
	const backgroundRunner = mock<SubAgentBackgroundRunner>();
	const registration = mock<SystemAgentRegistrationService>();
	const credentialsService = mock<CredentialsService>();
	attachmentService.findSystemAgentThreadFileByBinary.mockResolvedValue(null);

	const onChunk = vi.fn();
	const onSettled = vi.fn(async () => {});
	const handle: SystemAgentTurnHandle = {
		agent: {
			name: 'runtime-agent',
			fileStore: vi.fn(),
			snapshot: {
				model: { provider: 'anthropic', name: null },
			},
		} as unknown as SystemAgentTurnHandle['agent'],
		input: 'model input',
		hostMetadata: { turnOptions: { runId: 'host-run-1' } },
		onChunk,
		onSettled,
	};
	const provider = {
		agentId: AGENT_ID,
		name: 'Test Assistant',
		visibility: 'user',
		authorizeUser: vi.fn(async (_user: User) => true),
		authorize: vi.fn(async (_user: User, _projectId: string) => true),
		prepareTurn: vi.fn(async (_turn: SystemAgentTurn<TestLease>) => handle),
		formatSetupError: vi.fn(
			async (_user: User, _error: unknown): Promise<FormattedTurnError | undefined> => undefined,
		),
		normalizeResumeData: vi.fn((data: unknown) => ({ normalized: data })),
		isCloudBrowserEnabled: vi.fn(async (_agentId: string) => true),
		usesSandboxFiles: vi.fn(async () => false),
		onBackgroundJobCardAnswered: vi.fn(),
		subAgents: [
			{
				id: 'sub-agent-1',
				name: 'Sub-agent',
				config: { name: 'Sub-agent', model: '', instructions: 'Do the task.' },
			},
		],
		...(workspace ? { workspace } : {}),
	} satisfies SystemAgentProvider<TestLease>;
	registry.register(provider);

	threadRepository.findOwnedById.mockImplementation(async () => ({ ...thread }));
	executionRepository.findExecution.mockResolvedValue(null);
	// Collect the prepared request, then stream the scripted chunks.
	const prepared: AgentTurnRequest[] = [];
	turnExecutionService.execute.mockImplementation(async function* (config) {
		prepared.push(await config.prepare());
		yield* chunks;
		if (outcome) await config.onBeforeFinalize?.({ executionId: 'exec-1', ...outcome });
	});

	const txRunner = mock<TransactionRunner>();
	const logger = mock<Logger>();
	const agentRunTracing = mock<AgentRunTracingService>();
	agentRunTracing.build.mockResolvedValue(undefined);
	const backgroundJobService = mock<AgentBackgroundJobService>();
	const cloudBrowserAvailability = mock<CloudBrowserAvailabilityService>();
	cloudBrowserAvailability.isSupportedOnInstance.mockReturnValue(true);
	const cloudBrowserSessions = mock<CloudBrowserSessionManager>();
	const service = new SystemAgentExecutionService(
		logger,
		registry,
		threadRepository,
		executionRepository,
		executionService,
		turnExecutionService,
		messageQueue,
		chatExecutionService,
		checkpointStorage,
		txRunner,
		attachmentService,
		// The real service, so the status tests check the real reads and precedence.
		new AgentConversationStateService(executionRepository, checkpointStorage),
		n8nMemory,
		threadGrants,
		sandboxFiles,
		fileBridge,
		binaryDataAccess,
		backgroundRunner,
		registration,
		credentialsService,
		agentRunTracing,
		cloudBrowserAvailability,
		backgroundJobService,
		cloudBrowserSessions,
	);

	return {
		service,
		logger,
		agentRunTracing,
		backgroundJobService,
		cloudBrowserAvailability,
		cloudBrowserSessions,
		provider,
		handle,
		onChunk,
		onSettled,
		prepared,
		threadRepository,
		executionRepository,
		turnExecutionService,
		messageQueue,
		checkpointStorage,
		txRunner,
		executionService,
		chatExecutionService,
		registry,
		attachmentService,
		n8nMemory,
		agentMemory,
		agentCheckpointStore,
		threadGrants,
		sandboxFiles,
		fileBridge,
		binaryDataAccess,
		backgroundRunner,
		registration,
	};
}

const suspendedChunk = {
	type: 'tool-call-suspended',
	runId: 'run-1',
	toolCallId: 'tc-1',
	toolName: 'ask-user',
	input: {},
	suspendPayload: { requestId: 'req-1' },
} as unknown as AgentExecutionStreamChunk;

function claimFor(options: Record<string, unknown> = {}): ClaimedAgentMessage {
	return {
		item: { id: 'queue-1' },
		thread,
		payload: {
			kind: 'system',
			message: 'Build me a workflow',
			resourceId: 'system-chat:user-1',
			options,
		},
		admission: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: ['m-1'] },
		recording: { threadId: 'thread-1' },
	} as unknown as ClaimedAgentMessage;
}

const textChunk = { type: 'text-delta', id: 't-1', delta: 'Hello' } as AgentExecutionStreamChunk;

function workspaceSource() {
	const lease: TestLease = { sandboxName: 'sandbox-thread-1' };
	const source = {
		acquire: vi.fn(async (): Promise<TestLease | undefined> => lease),
		release: vi.fn(async () => {}),
		destroy: vi.fn(async () => {}),
	} satisfies SystemAgentWorkspaceSource<TestLease>;
	return { lease, source };
}

const workspaceScope = {
	agentId: AGENT_ID,
	threadId: 'thread-1',
	projectId: 'project-1',
	user,
};

describe('SystemAgentExecutionService', () => {
	beforeEach(() => {
		vi.mocked(userHasScopes).mockReset().mockResolvedValue(true);
	});

	describe('sendMessage', () => {
		it('enqueues a system message with the provider turn options', async () => {
			const { service, messageQueue, provider } = setup();

			await service.sendMessage({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				message: 'hello',
				options: { runId: 'run-1', timeZone: 'Europe/Helsinki' },
				hidden: true,
				backgroundJobSignal: { tasks: [] },
			});

			expect(provider.authorize).toHaveBeenCalledWith(user, 'project-1');
			expect(messageQueue.enqueue).toHaveBeenCalledWith({
				agentId: AGENT_ID,
				projectId: 'project-1',
				threadId: 'thread-1',
				sessionMode: 'existing',
				source: 'system_chat',
				payload: {
					kind: 'system',
					userId: 'user-1',
					message: 'hello',
					resourceId: 'system-chat:user-1',
					options: { runId: 'run-1', timeZone: 'Europe/Helsinki' },
					hidden: true,
					backgroundJobSignal: { tasks: [] },
				},
			});
		});

		it('refuses a user the provider does not authorize', async () => {
			const { service, messageQueue, provider } = setup();
			provider.authorize.mockResolvedValue(false);

			await expect(
				service.sendMessage({ agentId: AGENT_ID, user, threadId: 'thread-1', message: 'hello' }),
			).rejects.toThrow(NotFoundError);
			expect(messageQueue.enqueue).not.toHaveBeenCalled();
		});

		it('refuses a thread the user does not own', async () => {
			const { service, threadRepository, messageQueue } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);

			await expect(
				service.sendMessage({ agentId: AGENT_ID, user, threadId: 'thread-1', message: 'hello' }),
			).rejects.toThrow(NotFoundError);
			expect(messageQueue.enqueue).not.toHaveBeenCalled();
		});
	});

	describe('host events', () => {
		/**
		 * Run the turn with a real recorder, the way the Agents runtime records
		 * it. Like the runtime, call the finalize hook before the record is
		 * stored, and keep the stored timeline.
		 */
		function setupWithRecorder(chunks: AgentExecutionStreamChunk[] = [textChunk]) {
			const context = setup(chunks);
			const recorders: ExecutionRecorder[] = [];
			const stored: TimelineEvent[][] = [];
			context.turnExecutionService.execute.mockImplementation(async function* (config) {
				const recorder = new ExecutionRecorder();
				recorders.push(recorder);
				config.onRecorderCreated?.(recorder);
				context.prepared.push(await config.prepare());
				try {
					for (const chunk of chunks) {
						if (chunk.type === 'host-event') {
							recorder.recordHostEvent(chunk.name, chunk.payload, chunk.key);
						} else if (chunk.type !== 'message-steered') {
							recorder.record(chunk);
						}
						yield chunk;
					}
				} finally {
					await config.onBeforeFinalize?.({ executionId: 'exec-1', status: 'completed' });
					stored.push(structuredClone(recorder.getMessageRecord().timeline));
				}
			});
			return { ...context, recorders, stored };
		}

		function historyOf(timeline: TimelineEvent[]) {
			return executionToMessagesDto({
				id: 'exec-1',
				userMessage: 'Build me a workflow',
				author: null,
				timeline,
				attachments: null,
				status: 'success',
				error: null,
				createdAt: new Date(),
			} as Parameters<typeof executionToMessagesDto>[0]).find(({ role }) => role === 'assistant')
				?.content;
		}

		it('streams events from prepareTurn and from the turn, and records them in order', async () => {
			const { service, provider, handle, onChunk, recorders } = setupWithRecorder();
			provider.prepareTurn.mockImplementation(async (turn) => {
				turn.emitHostEvent('test.prepared', { step: 1 });
				onChunk.mockImplementation(() => turn.emitHostEvent('test.after-text', { step: 2 }));
				return handle;
			});
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			const events = send.mock.calls.map(([event]: [AgentSseEvent]) => event);
			expect(events.map((event) => event.type)).toEqual([
				'host-event',
				'text-delta',
				'host-event',
				'done',
			]);
			expect(events[0]).toEqual({
				type: 'host-event',
				name: 'test.prepared',
				payload: { step: 1 },
			});
			expect(events[2]).toEqual({
				type: 'host-event',
				name: 'test.after-text',
				payload: { step: 2 },
			});

			const { timeline } = recorders[0].getMessageRecord();
			expect(timeline.map((event) => event.type)).toEqual(['host-event', 'text', 'host-event']);

			// The same events come back from history after a reload.
			expect(historyOf(timeline)).toEqual([
				{ type: 'host-event', name: 'test.prepared', payload: { step: 1 } },
				{ type: 'text', text: 'Hello' },
				{ type: 'host-event', name: 'test.after-text', payload: { step: 2 } },
			]);
		});

		it('streams a transient event from the turn, and history does not keep it', async () => {
			const { service, provider, handle, onChunk, recorders } = setupWithRecorder();
			provider.prepareTurn.mockImplementation(async (turn) => {
				onChunk.mockImplementation(() =>
					turn.emitTransientHostEvent('test.preview', { revision: 1 }),
				);
				return handle;
			});
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(send).toHaveBeenCalledWith({
				type: 'transient-host-event',
				name: 'test.preview',
				payload: { revision: 1 },
			});
			const { timeline } = recorders[0].getMessageRecord();
			expect(timeline.map((event) => event.type)).toEqual(['text']);
		});

		it('streams a transient event of a resume turn to the resume stream', async () => {
			const { service, provider, handle, checkpointStorage } = setupWithRecorder();
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			provider.prepareTurn.mockImplementation(async (turn) => {
				turn.emitTransientHostEvent('test.preview', { revision: 2 });
				return handle;
			});
			const send = vi.fn();

			const { done } = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
				send,
			});
			await done;

			expect(send).toHaveBeenCalledWith({
				type: 'transient-host-event',
				name: 'test.preview',
				payload: { revision: 2 },
			});
		});

		it('streams events of a resume turn to the resume stream', async () => {
			const { service, provider, handle, checkpointStorage } = setupWithRecorder();
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			provider.prepareTurn.mockImplementation(async (turn) => {
				turn.emitHostEvent('test.resumed');
				return handle;
			});
			const send = vi.fn();

			const { done } = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
				send,
			});
			await done;

			expect(send).toHaveBeenCalledWith({
				type: 'host-event',
				name: 'test.resumed',
				payload: null,
			});
		});

		it('replaces a keyed event in place, in the stream and in the record', async () => {
			const { service, provider, handle, onChunk, stored } = setupWithRecorder();
			provider.prepareTurn.mockImplementation(async (turn) => {
				turn.emitHostEvent('test.progress', { done: 0 }, { key: 'build' });
				onChunk.mockImplementation(() =>
					turn.emitHostEvent('test.progress', { done: 1 }, { key: 'build' }),
				);
				return handle;
			});
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			const events = send.mock.calls.map(([event]: [AgentSseEvent]) => event);
			expect(events.filter((event) => event.type === 'host-event')).toEqual([
				{ type: 'host-event', name: 'test.progress', key: 'build', payload: { done: 0 } },
				{ type: 'host-event', name: 'test.progress', key: 'build', payload: { done: 1 } },
			]);
			expect(historyOf(stored[0])).toEqual([
				{ type: 'host-event', name: 'test.progress', key: 'build', payload: { done: 1 } },
				{ type: 'text', text: 'Hello' },
			]);
		});

		it('sends and stores an event from onSettled before done', async () => {
			const { service, provider, handle, onSettled, stored } = setupWithRecorder();
			let emit: SystemAgentTurn['emitHostEvent'] | undefined;
			provider.prepareTurn.mockImplementation(async (turn) => {
				emit = turn.emitHostEvent;
				return handle;
			});
			onSettled.mockImplementation(async () => emit?.('test.summary', { ok: true }));
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(onSettled).toHaveBeenCalledWith({ executionId: 'exec-1', status: 'completed' });
			const events = send.mock.calls.map(([event]: [AgentSseEvent]) => event);
			expect(events.map((event) => event.type)).toEqual(['text-delta', 'host-event', 'done']);
			expect(historyOf(stored[0])).toEqual([
				{ type: 'text', text: 'Hello' },
				{ type: 'host-event', name: 'test.summary', payload: { ok: true } },
			]);
		});

		it('calls onSettled once and uses its outcome for the workspace and done', async () => {
			const { source } = workspaceSource();
			const context = setup([textChunk], { status: 'cancelled' }, source);
			const send = vi.fn();

			await context.service.consume(claimFor(), user, new AbortController().signal, send);

			expect(context.onSettled).toHaveBeenCalledTimes(1);
			expect(source.release).toHaveBeenCalledWith(
				workspaceScope,
				expect.anything(),
				expect.objectContaining({ status: 'cancelled' }),
			);
			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
			expect(context.executionRepository.findExecution).not.toHaveBeenCalled();
		});

		it('drops an event that comes after onSettled returned', async () => {
			const { service, provider, handle, logger, stored } = setupWithRecorder();
			let emit: SystemAgentTurn['emitHostEvent'] | undefined;
			provider.prepareTurn.mockImplementation(async (turn) => {
				emit = turn.emitHostEvent;
				return handle;
			});
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);
			emit?.('test.late');

			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'host-event' }));
			expect(stored[0]).not.toContainEqual(expect.objectContaining({ type: 'host-event' }));
			expect(logger.debug).toHaveBeenCalledWith(
				expect.stringContaining('dropped'),
				expect.objectContaining({ name: 'test.late' }),
			);
		});

		it('drops an event from onSettled when the turn has no execution record', async () => {
			const { service, provider, handle, onSettled, logger } = setup([textChunk], null);
			let emit: SystemAgentTurn['emitHostEvent'] | undefined;
			provider.prepareTurn.mockImplementation(async (turn) => {
				emit = turn.emitHostEvent;
				return handle;
			});
			onSettled.mockImplementation(async () => emit?.('test.late'));
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(onSettled).toHaveBeenCalledTimes(1);
			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'host-event' }));
			expect(logger.debug).toHaveBeenCalledWith(
				expect.stringContaining('dropped'),
				expect.objectContaining({ name: 'test.late' }),
			);
		});
	});

	describe('resumeBackgroundJob', () => {
		const job = (subAgentId: string | null) =>
			mock<AgentBackgroundJob>({ id: 'job-1', subAgentId, childThreadId: 'child-1' });
		const thread = {
			id: 'thread-1',
			agentId: AGENT_ID,
			projectId: 'project-1',
		} as AgentExecutionThread;

		it('runs the job on with the answer, as the parent turn started it', async () => {
			const { service, backgroundRunner } = setup();
			const suspended = job('sub-agent-1');

			await service.resumeBackgroundJob({
				user,
				thread,
				job: suspended,
				toolCallId: 'token-1',
				resumeData: { approved: true },
			});

			expect(backgroundRunner.resume).toHaveBeenCalledWith(
				suspended,
				{ token: 'token-1', resumeData: { normalized: { approved: true } } },
				{
					projectId: 'project-1',
					parentAgentId: AGENT_ID,
					credentialProvider: expect.any(AgentsCredentialProvider),
					runType: 'production',
					user,
				},
			);
		});

		it('tells the provider the answer and the card after the job runs on with it', async () => {
			const { service, backgroundRunner, provider } = setup();
			const card = { toolName: 'browser_start_session', suspendPayload: { type: 'approval' } };
			backgroundRunner.resume.mockResolvedValue(card);

			await service.resumeBackgroundJob({
				user,
				thread,
				job: job('sub-agent-1'),
				toolCallId: 'token-1',
				resumeData: { approved: true },
			});

			expect(provider.onBackgroundJobCardAnswered).toHaveBeenCalledWith({
				user,
				thread,
				card,
				resumeData: { normalized: { approved: true } },
			});
			expect(backgroundRunner.resume.mock.invocationCallOrder[0]).toBeLessThan(
				provider.onBackgroundJobCardAnswered.mock.invocationCallOrder[0],
			);
		});

		it('does not tell the provider about an answer that the job refused', async () => {
			const { service, backgroundRunner, provider } = setup();
			backgroundRunner.resume.mockRejectedValue(
				new UserError('This approval is no longer available'),
			);

			await expect(
				service.resumeBackgroundJob({
					user,
					thread,
					job: job('sub-agent-1'),
					toolCallId: 'stale',
					resumeData: { approved: true },
				}),
			).rejects.toThrow();
			expect(provider.onBackgroundJobCardAnswered).not.toHaveBeenCalled();
		});

		it('resumes the job also when the provider fails to record the answer', async () => {
			const { service, backgroundRunner, provider } = setup();
			backgroundRunner.resume.mockResolvedValue({ toolName: 'tool', suspendPayload: {} });
			provider.onBackgroundJobCardAnswered.mockImplementation(() => {
				throw new Error('failed');
			});

			await expect(
				service.resumeBackgroundJob({
					user,
					thread,
					job: job('sub-agent-1'),
					toolCallId: 'token-1',
					resumeData: { approved: true },
				}),
			).resolves.toBeUndefined();
		});

		it('refuses a job without a sub-agent', async () => {
			const { service, backgroundRunner } = setup();

			await expect(
				service.resumeBackgroundJob({
					user,
					thread,
					job: job(null),
					toolCallId: 'token-1',
					resumeData: { approved: true },
				}),
			).rejects.toThrow('This background approval is no longer available');
			expect(backgroundRunner.resume).not.toHaveBeenCalled();
		});
	});

	describe('listRunningBackgroundJobs', () => {
		it('lists the jobs of the thread that have not ended', async () => {
			const { service, provider, backgroundJobService } = setup([textChunk]);
			const jobOf = (id: string, status: AgentBackgroundJob['status']) =>
				mock<Awaited<ReturnType<AgentBackgroundJobService['listCurrentGroupForThread']>>[number]>({
					id,
					title: `Task ${id}`,
					status,
				});
			backgroundJobService.listCurrentGroupForThread.mockResolvedValue([
				jobOf('running', 'running'),
				jobOf('suspended', 'suspended'),
				jobOf('paused', 'paused'),
				jobOf('completed', 'completed'),
				jobOf('failed', 'failed'),
				jobOf('cancelled', 'cancelled'),
			]);
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			await expect(turn.listRunningBackgroundJobs()).resolves.toEqual([
				{ id: 'running', title: 'Task running' },
				{ id: 'suspended', title: 'Task suspended' },
				{ id: 'paused', title: 'Task paused' },
			]);
			expect(backgroundJobService.listCurrentGroupForThread).toHaveBeenCalledWith(
				AGENT_ID,
				'thread-1',
				{ includePaused: true },
			);
		});

		describe('the cloud browser state of a job', () => {
			const updatedAt = new Date('2026-09-01T10:05:00Z');
			const working: CloudBrowserJobState = {
				status: 'working',
				statusChangedAt: new Date('2026-09-01T10:00:00Z'),
				hostname: 'github.com',
			};
			const inControl: CloudBrowserJobState = { ...working, status: 'userInControl' };
			const siteApproval = { kind: 'cloud-browser-hostname', hostname: 'example.com' };
			const otherApproval = { type: 'approval' };

			it.each<{
				name: string;
				controlState?: CloudBrowserJobState;
				suspendPayload?: unknown;
				expected?: CloudBrowserJobState;
			}>([
				{
					name: 'works since the job resumed after an approval',
					controlState: working,
					expected: { ...working, statusChangedAt: updatedAt },
				},
				{
					name: 'works since the agent got control when the job did not change after that',
					controlState: { ...working, statusChangedAt: new Date('2026-09-01T10:10:00Z') },
					expected: { ...working, statusChangedAt: new Date('2026-09-01T10:10:00Z') },
				},
				{
					name: 'keeps the time when the user got control, also when the job changed after that',
					controlState: inControl,
					expected: inControl,
				},
				{
					name: 'waits for the first site approval, before the browser opens',
					suspendPayload: siteApproval,
					expected: {
						status: 'waitingForApproval',
						statusChangedAt: updatedAt,
						hostname: 'example.com',
					},
				},
				{
					name: 'waits for an open approval also when the user has control',
					controlState: inControl,
					suspendPayload: siteApproval,
					expected: {
						status: 'waitingForApproval',
						statusChangedAt: updatedAt,
						hostname: 'example.com',
					},
				},
				{
					name: 'uses the site of the browser when the approval names no site',
					controlState: working,
					suspendPayload: otherApproval,
					expected: {
						status: 'waitingForApproval',
						statusChangedAt: updatedAt,
						hostname: 'github.com',
					},
				},
				{
					name: 'is absent when a job without a browser waits for an approval',
					suspendPayload: otherApproval,
				},
				{ name: 'is absent when a job without a browser runs' },
			])('$name', async ({ controlState, suspendPayload, expected }) => {
				const { service, provider, backgroundJobService, cloudBrowserSessions } = setup([
					textChunk,
				]);
				cloudBrowserSessions.getControlState.mockImplementation((threadId) =>
					threadId === 'job-thread-1' ? controlState : undefined,
				);
				const job: BackgroundJobWithSuspension = {
					id: 'job-1',
					kind: 'subagent',
					subAgentId: 'sub-agent-1',
					childThreadId: 'job-thread-1',
					title: 'Compare prices',
					status: 'suspended',
					createdAt: new Date('2026-09-01T09:59:00Z'),
					updatedAt,
					settledAt: null,
					notifiedAt: null,
					pauseRequestId: null,
					planId: null,
					planTaskId: null,
					files: null,
					...(suspendPayload !== undefined && {
						approval: { toolCallId: 'token-1', runId: 'child-run-1', suspendPayload },
					}),
				};
				backgroundJobService.listCurrentGroupForThread.mockResolvedValue([job]);
				await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
				const turn = provider.prepareTurn.mock.calls[0][0];

				await expect(turn.listRunningBackgroundJobs()).resolves.toEqual([
					{ id: 'job-1', title: 'Compare prices', cloudBrowserState: expected },
				]);
			});
		});

		it('lists no jobs when they cannot be read, so the turn continues', async () => {
			const { service, provider, backgroundJobService } = setup([textChunk]);
			backgroundJobService.listCurrentGroupForThread.mockRejectedValue(new Error('db down'));
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			await expect(turn.listRunningBackgroundJobs()).resolves.toEqual([]);
		});
	});

	describe('cancelBackgroundJob', () => {
		async function setupCancel(outcome: 'cancelled' | 'already-settled') {
			const { service, provider, backgroundJobService, cloudBrowserSessions } = setup([textChunk]);
			backgroundJobService.cancel.mockResolvedValue(outcome);
			backgroundJobService.findJobOfThread.mockResolvedValue(
				mock<AgentBackgroundJob>({ id: 'job-1', childThreadId: 'job-thread-1' }),
			);
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];
			return { turn, backgroundJobService, cloudBrowserSessions };
		}

		it('gives only the outcome when the job had already ended', async () => {
			const { turn, cloudBrowserSessions } = await setupCancel('already-settled');

			await expect(turn.cancelBackgroundJob('job-1')).resolves.toEqual({
				outcome: 'already-settled',
			});
			expect(cloudBrowserSessions.release).not.toHaveBeenCalled();
		});

		it('cancels a job without a wake, and waits until its browser is released', async () => {
			const { turn, backgroundJobService, cloudBrowserSessions } = await setupCancel('cancelled');
			let released = false;
			cloudBrowserSessions.release.mockImplementation(async (threadId) => {
				await new Promise((resolve) => setImmediate(resolve));
				released = threadId === 'job-thread-1';
			});

			await expect(turn.cancelBackgroundJob('job-1')).resolves.toEqual({
				outcome: 'cancelled',
				jobThreadId: 'job-thread-1',
			});
			expect(released).toBe(true);
			// No `wakeParent` option: the agent already has the outcome.
			expect(backgroundJobService.cancel).toHaveBeenCalledExactlyOnceWith('thread-1', 'job-1');
		});

		it('still reports the cancel when the browser cannot be released', async () => {
			const { turn, cloudBrowserSessions } = await setupCancel('cancelled');
			cloudBrowserSessions.release.mockRejectedValue(new Error('gateway down'));

			await expect(turn.cancelBackgroundJob('job-1')).resolves.toEqual({ outcome: 'cancelled' });
		});
	});

	describe('startBackgroundJob', () => {
		const request = { subAgentId: 'sub-agent-1', title: 'Find the price', goal: 'Open the page' };

		it('starts a job for an instance sub-agent under the turn', async () => {
			const { service, provider, backgroundRunner, registration } = setup([textChunk]);
			backgroundRunner.spawn.mockResolvedValue({
				status: 'started',
				jobId: 'job-1',
				childThreadId: 'job-thread-1',
			});
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			const receipt = await turn.startBackgroundJob({ ...request, context: 'Use EUR' });

			expect(receipt).toEqual({ status: 'started', jobId: 'job-1', childThreadId: 'job-thread-1' });
			expect(registration.ensureInstanceAgent).toHaveBeenCalledWith(
				'sub-agent-1',
				'Sub-agent',
				{ name: 'Sub-agent', model: '', instructions: 'Do the task.' },
				'first-use',
			);
			expect(backgroundRunner.spawn).toHaveBeenCalledWith(
				{
					subAgentId: 'sub-agent-1',
					source: { agentId: 'sub-agent-1' },
					taskName: 'Find the price',
					goal: 'Open the page',
					context: 'Use EUR',
					parentThreadId: 'thread-1',
					parentResourceId: 'system-chat:user-1',
					parentSandboxPrincipalHash: hashAgentSandboxPrincipal({
						type: 'project-session',
						projectId: 'project-1',
						sessionId: 'thread-1',
					}),
					sourceExecutionId: 'exec-1',
					parentExecutionId: 'exec-1',
				},
				{
					projectId: 'project-1',
					parentAgentId: AGENT_ID,
					credentialProvider: expect.any(AgentsCredentialProvider),
					runType: 'production',
					user,
				},
			);
		});

		const allowedCredentials = {
			projectId: 'project-1',
			projectLabel: 'your personal project',
			credentials: [{ type: 'openAiApi', name: 'OpenAI', secretFields: ['apiKey'] }],
		};

		it('lets the cloud browser of the job create the credentials of the request', async () => {
			const { service, provider, backgroundRunner, cloudBrowserSessions } = setup([textChunk]);
			backgroundRunner.spawn.mockResolvedValue({
				status: 'started',
				jobId: 'job-1',
				childThreadId: 'job-thread-1',
			});
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			await turn.startBackgroundJob({
				...request,
				cloudBrowserAllowedCredentials: allowedCredentials,
			});

			expect(cloudBrowserSessions.setAllowedCredentials).toHaveBeenCalledWith(
				'job-thread-1',
				allowedCredentials,
			);
		});

		it('keeps no credentials for a job that did not start', async () => {
			const { service, provider, backgroundRunner, cloudBrowserSessions } = setup([textChunk]);
			backgroundRunner.spawn.mockResolvedValue({ status: 'limit-reached' });
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			await turn.startBackgroundJob({
				...request,
				cloudBrowserAllowedCredentials: allowedCredentials,
			});

			expect(cloudBrowserSessions.setAllowedCredentials).not.toHaveBeenCalled();
		});

		it('refuses a sub-agent that the provider does not declare', async () => {
			const { service, provider, backgroundRunner, registration } = setup([textChunk]);
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			await expect(
				turn.startBackgroundJob({ ...request, subAgentId: 'other-instance-agent' }),
			).rejects.toThrow(NotFoundError);
			expect(registration.ensureInstanceAgent).not.toHaveBeenCalled();
			expect(backgroundRunner.spawn).not.toHaveBeenCalled();
		});

		it('starts no job when the row of the sub-agent cannot be made', async () => {
			const { service, provider, backgroundRunner, registration } = setup([textChunk]);
			registration.ensureInstanceAgent.mockRejectedValue(new Error('project agent'));
			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			await expect(turn.startBackgroundJob(request)).rejects.toThrow('project agent');
			expect(backgroundRunner.spawn).not.toHaveBeenCalled();
		});

		it('links a job of a resume turn to the execution of that turn', async () => {
			const context = setup([textChunk]);
			const { service, provider, backgroundRunner } = context;
			context.checkpointStorage.findSuspendedForThread.mockResolvedValue(
				suspendedCheckpoint() as never,
			);
			context.turnExecutionService.execute.mockImplementation(async function* (config) {
				await config.prepare();
				config.onExecutionStarted?.('exec-2', 'thread-1', []);
				yield textChunk;
			});
			backgroundRunner.spawn.mockResolvedValue({
				status: 'started',
				jobId: 'job-1',
				childThreadId: 'job-thread-1',
			});
			const { done } = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
			});
			await done;
			const turn = provider.prepareTurn.mock.calls[0][0];

			await turn.startBackgroundJob(request);

			expect(backgroundRunner.spawn).toHaveBeenCalledWith(
				expect.objectContaining({ sourceExecutionId: 'exec-2', parentExecutionId: 'exec-2' }),
				expect.anything(),
			);
		});
	});

	describe('consume', () => {
		it('prepares the turn and runs the provider handle on the Agents runtime', async () => {
			const {
				service,
				provider,
				handle,
				turnExecutionService,
				prepared,
				n8nMemory,
				agentMemory,
				checkpointStorage,
				agentCheckpointStore,
			} = setup([textChunk]);
			const signal = new AbortController().signal;

			await service.consume(claimFor({ runId: 'run-1' }), user, signal, vi.fn());

			expect(provider.prepareTurn).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'start',
					user,
					thread,
					resourceId: 'system-chat:user-1',
					executionId: 'exec-1',
					message: 'Build me a workflow',
					attachments: [],
					options: { runId: 'run-1' },
					memory: agentMemory,
					checkpointStore: agentCheckpointStore,
				}),
			);
			expect(n8nMemory.getImplementation).toHaveBeenCalledWith(AGENT_ID);
			expect(checkpointStorage.getStorage).toHaveBeenCalledWith(AGENT_ID);
			expect(turnExecutionService.execute).toHaveBeenCalledWith(
				expect.objectContaining({
					agentInstance: handle.agent,
					admittedExecution: expect.objectContaining({ executionId: 'exec-1' }),
					context: { projectId: 'project-1', agentId: AGENT_ID, threadId: 'thread-1' },
					// The sandbox files of the turn belong to the system chat of the user.
					fileResourceId: 'system-chat:user-1',
				}),
			);
			expect(prepared[0]).toMatchObject({
				type: 'start',
				input: 'model input',
				options: {
					persistence: {
						threadId: 'thread-1',
						resourceId: 'system-chat:user-1',
						hostMetadata: { turnOptions: { runId: 'host-run-1' } },
					},
				},
			});
		});

		it('passes the model call fields of the handle to the turn', async () => {
			const { service, handle, turnExecutionService } = setup([textChunk]);
			handle.modelCallContext = { workflowId: 'workflow-1', executionId: 'workflow-execution-1' };

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(turnExecutionService.execute).toHaveBeenCalledWith(
				expect.objectContaining({
					modelCallContext: { workflowId: 'workflow-1', executionId: 'workflow-execution-1' },
				}),
			);
		});

		it('forwards chunks to the handle and the client, and settles as completed', async () => {
			const { service, onChunk, onSettled } = setup([textChunk]);
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(onChunk).toHaveBeenCalledWith(textChunk);
			expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'text-delta' }));
			expect(onSettled).toHaveBeenCalledTimes(1);
			expect(onSettled).toHaveBeenCalledWith({ status: 'completed', executionId: 'exec-1' });
			expect(send).toHaveBeenLastCalledWith({
				type: 'done',
				sessionId: 'thread-1',
				executionId: 'exec-1',
			});
		});

		it('settles as suspended after a tool suspends, without a done event', async () => {
			const { service, onSettled } = setup([suspendedChunk], { status: 'suspended' });
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ status: 'suspended' }));
			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
		});

		it('settles as errored with the error that the runtime reports', async () => {
			const failure = new Error('model failed');
			const { service, onSettled } = setup(
				[{ type: 'error', error: failure } as AgentExecutionStreamChunk],
				{ status: 'errored', error: failure },
			);
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(onSettled).toHaveBeenCalledWith({
				status: 'errored',
				executionId: 'exec-1',
				error: failure,
			});
			expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
		});

		it('settles as cancelled when the runtime reports a cancelled turn, without a done event', async () => {
			const { service, onSettled, executionRepository } = setup([textChunk], {
				status: 'cancelled',
			});
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(onSettled).toHaveBeenCalledWith({ status: 'cancelled', executionId: 'exec-1' });
			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
			// The outcome comes from the runtime, not from a read of the stored execution.
			expect(executionRepository.findExecution).not.toHaveBeenCalled();
		});

		it('settles as cancelled when the turn stops before it has an execution record', async () => {
			const { service, onSettled, turnExecutionService } = setup([], null);
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* (config) {
				config.chatController?.abort();
			});

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(onSettled).toHaveBeenCalledTimes(1);
			expect(onSettled).toHaveBeenCalledWith({ status: 'cancelled', executionId: 'exec-1' });
		});

		it('settles as errored and rethrows when the turn throws', async () => {
			const { service, onSettled, turnExecutionService } = setup();
			const failure = new Error('stream broke');
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw failure;
			});

			const send = vi.fn();

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, send),
			).rejects.toThrow('stream broke');
			expect(onSettled).toHaveBeenCalledWith(
				expect.objectContaining({ status: 'errored', error: failure }),
			);
			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
		});

		it('runs the whole turn inside the turn context of the handle', async () => {
			const { service, handle, turnExecutionService, onSettled } = setup([textChunk], {
				status: 'completed',
			});
			const storage = new AsyncLocalStorage<string>();
			const seen: Array<string | undefined> = [];
			const withTurnContext = vi.fn(async (run: () => Promise<unknown>) => {
				return await storage.run('turn-span', run);
			});
			handle.withTurnContext = async <T>(run: () => Promise<T>) =>
				(await withTurnContext(run)) as T;
			turnExecutionService.execute.mockImplementation(async function* (config) {
				seen.push(storage.getStore());
				await config.prepare();
				yield textChunk;
				await config.onBeforeFinalize?.({ executionId: 'exec-1', status: 'completed' });
			});
			onSettled.mockImplementation(async () => {
				seen.push(storage.getStore());
			});

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(withTurnContext).toHaveBeenCalledTimes(1);
			expect(seen).toEqual(['turn-span', 'turn-span']);
		});

		it('settles as errored and rethrows when the turn throws through withTurnContext', async () => {
			const { service, handle, onSettled, turnExecutionService } = setup();
			handle.withTurnContext = async <T>(run: () => Promise<T>) => await run();
			const failure = new Error('stream broke');
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw failure;
			});

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toThrow('stream broke');
			expect(onSettled).toHaveBeenCalledWith(
				expect.objectContaining({ status: 'errored', error: failure }),
			);
		});

		it('gives the provider the session grants of the thread', async () => {
			const { service, provider, threadGrants } = setup([textChunk]);
			threadGrants.findKeys.mockResolvedValue(new Set(['tool:run']));

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			const turn = provider.prepareTurn.mock.calls[0][0];

			await expect(turn.sessionGrants.load()).resolves.toEqual(new Set(['tool:run']));
			await turn.sessionGrants.grant('tool:write');
			await turn.sessionGrants.revoke('tool:run');
			expect(threadGrants.findKeys).toHaveBeenCalledWith('thread-1', {});
			expect(threadGrants.grant).toHaveBeenCalledWith('thread-1', 'tool:write', {});
			expect(threadGrants.revoke).toHaveBeenCalledWith('thread-1', 'tool:run', {});
		});

		it.each([true, false])(
			'tells the turn whether it can run the cloud browser (%s)',
			async (supported) => {
				const { service, provider, cloudBrowserAvailability } = setup([textChunk]);
				cloudBrowserAvailability.isSupportedOnInstance.mockReturnValue(supported);

				await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

				expect(provider.prepareTurn.mock.calls[0][0].cloudBrowserSupported).toBe(supported);
			},
		);

		it('does not check the instance for a provider that cannot turn the cloud browser on', async () => {
			const { service, provider, cloudBrowserAvailability } = setup([textChunk]);
			Object.assign(provider, { isCloudBrowserEnabled: undefined });

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(provider.prepareTurn.mock.calls[0][0].cloudBrowserSupported).toBe(false);
			expect(cloudBrowserAvailability.isSupportedOnInstance).not.toHaveBeenCalled();
		});

		it('gives the turn the sandbox files of project agents only when the provider uses them', async () => {
			const off = setup([textChunk]);
			// The flag of project agents does not decide for a system agent.
			off.sandboxFiles.isEnabled.mockResolvedValue(true);
			await off.service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			expect(off.provider.prepareTurn.mock.calls[0][0].sandboxFiles).toBeUndefined();

			// The hook is optional: a provider without it gets none.
			const withoutHook = setup([textChunk]);
			withoutHook.sandboxFiles.isEnabled.mockResolvedValue(true);
			Reflect.deleteProperty(withoutHook.provider, 'usesSandboxFiles');
			await withoutHook.service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			expect(withoutHook.provider.prepareTurn.mock.calls[0][0].sandboxFiles).toBeUndefined();

			const on = setup([textChunk]);
			on.provider.usesSandboxFiles.mockResolvedValue(true);
			await on.service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			// The import cap of project agents, N8N_AGENTS_FILES_MAX_IMPORT_MB.
			expect(on.provider.prepareTurn.mock.calls[0][0].sandboxFiles).toEqual({
				maxImportBytes: 200 * 1024 * 1024,
				importFiles: expect.any(Function),
				storeOutput: expect.any(Function),
				listFiles: expect.any(Function),
			});
		});

		describe('sandbox imports', () => {
			const workspace = mock<Workspace>();

			async function importFilesOfTurn() {
				const context = setup([textChunk]);
				context.provider.usesSandboxFiles.mockResolvedValue(true);
				await context.service.consume(claimFor(), user, new AbortController().signal, vi.fn());
				const { sandboxFiles } = context.provider.prepareTurn.mock.calls[0][0];
				if (!sandboxFiles) throw new Error('expected sandbox files');
				return { ...context, importFiles: sandboxFiles.importFiles };
			}

			it('copies only the files of the thread, from the system chat of its owner', async () => {
				const { importFiles, sandboxFiles, attachmentService } = await importFilesOfTurn();
				const imported = [
					{
						fileId: 'f1',
						fileName: 'a.csv',
						mimeType: 'text/csv',
						sizeBytes: 1,
						path: 'inputs/a.csv',
					},
				];
				sandboxFiles.importFilesFrom.mockResolvedValue(imported);

				const abortSignal = new AbortController().signal;
				await expect(importFiles(workspace, { 'a.csv': 'f1' }, abortSignal)).resolves.toEqual(
					imported,
				);

				const [, files, findFile, signal] = sandboxFiles.importFilesFrom.mock.calls[0];
				expect(files).toEqual({ 'a.csv': 'f1' });
				expect(signal).toBe(abortSignal);
				attachmentService.getForSystemAgent.mockResolvedValueOnce({
					id: 'f1',
					threadId: 'thread-1',
				} as never);
				await expect(findFile('f1')).resolves.toMatchObject({ id: 'f1' });
				expect(attachmentService.getForSystemAgent).toHaveBeenCalledWith('f1', {
					agentId: AGENT_ID,
					resourceId: 'system-chat:user-1',
					sources: ['system_chat', 'sandbox', 'tool'],
				});
				attachmentService.getForSystemAgent.mockResolvedValueOnce({
					id: 'f2',
					threadId: 'thread-2',
				} as never);
				await expect(findFile('f2')).resolves.toBeNull();
			});

			it('keeps a check error for the model and hides a raw error', async () => {
				const { importFiles, sandboxFiles, logger } = await importFilesOfTurn();

				sandboxFiles.importFilesFrom.mockRejectedValueOnce(
					new UserError('File "x" not found in this conversation'),
				);
				await expect(importFiles(workspace, { 'a.csv': 'x' })).rejects.toThrow(
					'File "x" not found in this conversation',
				);
				expect(logger.warn).not.toHaveBeenCalled();

				sandboxFiles.importFilesFrom.mockRejectedValueOnce(new Error('ECONNRESET 10.0.0.3'));
				await expect(importFiles(workspace, { 'a.csv': 'x' })).rejects.toThrow(
					'The files could not be copied to inputs/',
				);
				// The model does not get the raw error, so the operator gets it in the log.
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to import files into the sandbox of a system agent',
					{ threadId: 'thread-1', error: 'ECONNRESET 10.0.0.3' },
				);
			});

			it('keeps the error of a cancelled import', async () => {
				const { importFiles, sandboxFiles } = await importFilesOfTurn();
				const controller = new AbortController();
				controller.abort();
				const abortError = new DOMException('aborted', 'AbortError');
				sandboxFiles.importFilesFrom.mockRejectedValueOnce(abortError);

				await expect(importFiles(workspace, { 'a.csv': 'x' }, controller.signal)).rejects.toBe(
					abortError,
				);
			});
		});

		describe('storing a file of outputs/', () => {
			const workspace = mock<Workspace>();

			async function storeOutputOfTurn() {
				const context = setup([textChunk]);
				context.provider.usesSandboxFiles.mockResolvedValue(true);
				await context.service.consume(claimFor(), user, new AbortController().signal, vi.fn());
				const sandboxFiles = context.provider.prepareTurn.mock.calls[0][0].sandboxFiles;
				if (!sandboxFiles) throw new Error('expected the sandbox files of the turn');
				return { ...context, storeOutput: sandboxFiles.storeOutput };
			}

			it('stores the file in the system chat of the user and gives the stored file', async () => {
				const { sandboxFiles, storeOutput } = await storeOutputOfTurn();
				sandboxFiles.store.mockResolvedValue({
					id: 'file-1',
					fileName: 'report.csv',
					mimeType: 'text/csv',
					fileSizeBytes: 3,
				} as AgentChatAttachment);
				const abortSignal = new AbortController().signal;

				await expect(storeOutput(workspace, 'report.csv', abortSignal)).resolves.toEqual({
					fileId: 'file-1',
					fileName: 'report.csv',
					mimeType: 'text/csv',
					sizeBytes: 3,
				});
				expect(sandboxFiles.store).toHaveBeenCalledWith(
					workspace,
					'report.csv',
					{
						agentId: thread.agentId,
						projectId: thread.projectId,
						threadId: 'thread-1',
						resourceId: 'system-chat:user-1',
					},
					abortSignal,
				);
			});

			it('keeps a cap error, which is for the model', async () => {
				const { sandboxFiles, storeOutput, logger } = await storeOutputOfTurn();
				const capError = new UserError('File "big.bin" is larger than 50 MB');
				sandboxFiles.store.mockRejectedValue(capError);

				await expect(storeOutput(workspace, 'big.bin')).rejects.toBe(capError);
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('turns a raw sandbox error into words the model can act on', async () => {
				const { sandboxFiles, storeOutput, logger } = await storeOutputOfTurn();
				sandboxFiles.store.mockRejectedValue(new Error('ENOENT: no such file'));

				await expect(storeOutput(workspace, 'gone.csv')).rejects.toThrow(
					'"gone.csv" could not be read from outputs/',
				);
				// The model does not get the raw error, so the operator gets it in the log.
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to store a sandbox file of a system agent',
					{ threadId: 'thread-1', path: 'gone.csv', error: 'ENOENT: no such file' },
				);
			});
		});

		describe('attachment reads', () => {
			const ref = { id: 'att-1', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 5 };

			async function startTurnWithAttachment() {
				const context = setup([textChunk]);
				const claim = claimFor();
				Object.assign(claim.payload, { attachments: [ref] });
				await context.service.consume(claim, user, new AbortController().signal, vi.fn());
				const turn = context.provider.prepareTurn.mock.calls[0][0];
				if (turn.type !== 'start') throw new Error('expected a start turn');
				return { ...context, turn };
			}

			it('reads an attachment of the turn from the system chat of the thread owner', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				const attachment = { id: 'att-1', threadId: 'thread-1' };
				attachmentService.getForSystemAgent.mockResolvedValue(attachment as never);
				attachmentService.getStream.mockResolvedValue(Readable.from([Buffer.from('hello')]));

				const content = await turn.readAttachment(ref);

				expect(content?.toString()).toBe('hello');
				expect(attachmentService.getForSystemAgent).toHaveBeenCalledWith('att-1', {
					agentId: AGENT_ID,
					resourceId: 'system-chat:user-1',
					sources: ['system_chat', 'sandbox', 'tool'],
				});
			});

			it('does not read a file that is not an attachment of the turn', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();

				await expect(turn.readAttachment({ ...ref, id: 'att-other' })).resolves.toBeUndefined();
				expect(attachmentService.getForSystemAgent).not.toHaveBeenCalled();
			});

			it('does not read an attachment that belongs to another thread', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValue({
					id: 'att-1',
					threadId: 'thread-2',
				} as never);

				await expect(turn.readAttachment(ref)).resolves.toBeUndefined();
				expect(attachmentService.getStream).not.toHaveBeenCalled();
			});

			it('gives no content when the attachment bytes no longer exist', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValue({
					id: 'att-1',
					threadId: 'thread-1',
				} as never);
				attachmentService.getStream.mockRejectedValue(new FileNotFoundError('file-1'));

				await expect(turn.readAttachment(ref)).resolves.toBeUndefined();
			});

			it('rethrows other storage errors', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValue({
					id: 'att-1',
					threadId: 'thread-1',
				} as never);
				const error = new Error('storage unavailable');
				attachmentService.getStream.mockRejectedValue(error);

				await expect(turn.readAttachment(ref)).rejects.toBe(error);
			});

			it('reads any stored file of the thread by id, not only the files of the turn', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValue({
					id: 'att-earlier',
					threadId: 'thread-1',
					fileName: 'earlier.csv',
					mimeType: 'text/csv',
					fileSizeBytes: 3,
				} as never);
				attachmentService.getStream.mockResolvedValue(Readable.from([Buffer.from('a,b')]));

				const file = await turn.readFile('att-earlier');

				expect(file).toMatchObject({ fileName: 'earlier.csv', mimeType: 'text/csv', sizeBytes: 3 });
				// The bytes load only on request, so a caller can check the size first.
				expect(attachmentService.getStream).not.toHaveBeenCalled();
				await expect(file?.readContent()).resolves.toEqual(Buffer.from('a,b'));
				// Files that the sandbox stored for the thread are readable too.
				expect(attachmentService.getForSystemAgent).toHaveBeenCalledWith('att-earlier', {
					agentId: AGENT_ID,
					resourceId: 'system-chat:user-1',
					sources: ['system_chat', 'sandbox', 'tool'],
				});
			});

			it('lists the files of the thread in the scope that a read by id uses, with their origin', async () => {
				const { service, provider, attachmentService } = setup([textChunk]);
				provider.usesSandboxFiles.mockResolvedValue(true);
				await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
				const turnFiles = provider.prepareTurn.mock.calls[0][0].sandboxFiles;
				const file = {
					fileName: 'earlier.csv',
					mimeType: 'text/csv',
					sizeBytes: 3,
					createdAt: '2026-11-18T10:00:00.000Z',
				};
				attachmentService.listForSystemAgentThread.mockResolvedValue([
					{ ...file, fileId: 'out-1', source: 'sandbox' },
					{ ...file, fileId: 'run-1', source: 'tool' },
					{ ...file, fileId: 'up-1', source: 'system_chat' },
				]);

				await expect(turnFiles?.listFiles()).resolves.toEqual([
					{ ...file, fileId: 'out-1', origin: 'sandbox' },
					{ ...file, fileId: 'run-1', origin: 'workflow' },
					{ ...file, fileId: 'up-1', origin: 'upload' },
				]);
				expect(attachmentService.listForSystemAgentThread).toHaveBeenCalledWith('thread-1', {
					agentId: AGENT_ID,
					resourceId: 'system-chat:user-1',
					sources: ['system_chat', 'sandbox', 'tool'],
				});
			});

			it('gives a file of the thread as binary data that points to the stored bytes', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValue({
					id: 'att-1',
					threadId: 'thread-1',
					binaryDataId: 'filesystem-v2:agents/att-1',
					fileName: 'outputs/hat.png',
					mimeType: 'image/png',
					fileSizeBytes: 3,
				} as never);
				attachmentService.hasStoredData.mockResolvedValue(true);

				await expect(turn.readFileBinary('att-1')).resolves.toEqual({
					id: 'filesystem-v2:agents/att-1',
					data: 'filesystem-v2',
					mimeType: 'image/png',
					fileName: 'hat.png',
					fileExtension: 'png',
					bytes: 3,
				});
				expect(attachmentService.getForSystemAgent).toHaveBeenCalledWith('att-1', {
					agentId: AGENT_ID,
					resourceId: 'system-chat:user-1',
					sources: ['system_chat', 'sandbox', 'tool'],
				});
			});

			it('gives no binary data for a file of another thread or a file whose bytes are gone', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValueOnce({
					id: 'att-1',
					threadId: 'thread-2',
				} as never);
				await expect(turn.readFileBinary('att-1')).resolves.toBeUndefined();

				attachmentService.getForSystemAgent.mockResolvedValueOnce({
					id: 'att-1',
					threadId: 'thread-1',
				} as never);
				attachmentService.hasStoredData.mockResolvedValue(false);
				await expect(turn.readFileBinary('att-1')).resolves.toBeUndefined();
			});

			describe('storing a workflow output file', () => {
				const binary = { id: 'filesystem-v2:run/1', data: 'filesystem-v2', mimeType: 'image/png' };
				const stored = { fileId: 'f-1', fileName: 'a.png', mimeType: 'image/png', sizeBytes: 3 };
				const source = { workflowId: 'wf-1', grantedBinaryIds: ['filesystem-v2:granted'] };

				it('stores a binary of the workflow that ran in the system chat of the user', async () => {
					const { turn, fileBridge, binaryDataAccess } = await startTurnWithAttachment();
					binaryDataAccess.assertIsAllowed.mockResolvedValue();
					fileBridge.adoptBinary.mockResolvedValue(stored);

					await expect(turn.storeWorkflowFile(binary, source)).resolves.toBe(stored);
					expect(binaryDataAccess.assertIsAllowed).toHaveBeenCalledWith(binary.id, 'wf-1', [
						'filesystem-v2:granted',
					]);
					expect(fileBridge.adoptBinary).toHaveBeenCalledWith(
						binary,
						{
							agentId: thread.agentId,
							projectId: thread.projectId,
							threadId: 'thread-1',
							resourceId: 'system-chat:user-1',
						},
						undefined,
						{ reuseSameFile: true },
					);
				});

				const threadFile = {
					id: 'upload-1',
					fileName: 'a.png',
					mimeType: 'image/png',
					fileSizeBytes: 3,
				} as AgentChatAttachment;
				const passedOn = { ...binary, fileName: 'a.png' };

				it('gives the file of the thread that a run passed on, marked passedOn, without a copy', async () => {
					const { turn, fileBridge, attachmentService, binaryDataAccess } =
						await startTurnWithAttachment();
					attachmentService.findSystemAgentThreadFileByBinary.mockResolvedValue(threadFile);
					attachmentService.hasStoredData.mockResolvedValue(true);

					await expect(turn.storeWorkflowFile(passedOn, source)).resolves.toEqual({
						fileId: 'upload-1',
						fileName: 'a.png',
						mimeType: 'image/png',
						sizeBytes: 3,
						passedOn: true,
					});
					expect(fileBridge.adoptBinary).not.toHaveBeenCalled();
					expect(attachmentService.findSystemAgentThreadFileByBinary).toHaveBeenCalledWith(
						'thread-1',
						binary.id,
						{
							agentId: AGENT_ID,
							resourceId: 'system-chat:user-1',
							sources: ['system_chat', 'sandbox', 'tool'],
						},
					);
					expect(binaryDataAccess.assertIsAllowed).not.toHaveBeenCalled();
				});

				it('stores a new file when a run renames or retypes a file of the thread', async () => {
					const { turn, fileBridge, attachmentService, binaryDataAccess } =
						await startTurnWithAttachment();
					attachmentService.findSystemAgentThreadFileByBinary.mockResolvedValue(threadFile);
					attachmentService.hasStoredData.mockResolvedValue(true);
					fileBridge.adoptBinary.mockResolvedValue(stored);

					for (const changed of [
						{ ...passedOn, fileName: 'b.png' },
						{ ...passedOn, mimeType: 'image/jpeg' },
					]) {
						await expect(turn.storeWorkflowFile(changed, source)).resolves.toBe(stored);
						expect(fileBridge.adoptBinary).toHaveBeenLastCalledWith(
							changed,
							expect.anything(),
							undefined,
							{ reuseSameFile: true },
						);
					}
					// The file of the thread proves access to the bytes.
					expect(binaryDataAccess.assertIsAllowed).not.toHaveBeenCalled();
				});

				it('skips a file of the thread whose bytes are gone', async () => {
					const { turn, fileBridge, attachmentService } = await startTurnWithAttachment();
					attachmentService.findSystemAgentThreadFileByBinary.mockResolvedValue(threadFile);
					attachmentService.hasStoredData.mockResolvedValue(false);

					await expect(turn.storeWorkflowFile(passedOn, source)).resolves.toEqual({
						fileName: 'a.png',
						reason: 'the file is no longer stored',
					});
					expect(attachmentService.hasStoredData).toHaveBeenCalledWith(threadFile);
					expect(fileBridge.adoptBinary).not.toHaveBeenCalled();
				});

				it('skips a binary of another workflow that is not a file of the thread', async () => {
					const { turn, fileBridge } = await startTurnWithAttachment();

					await expect(
						turn.storeWorkflowFile({ ...binary, fileName: 'a.png' }, source),
					).resolves.toEqual({
						fileName: 'a.png',
						reason: 'the file does not belong to this workflow',
					});
					expect(fileBridge.adoptBinary).not.toHaveBeenCalled();
				});

				it('skips the file with a reason instead of an error when a lookup fails, because the run already happened', async () => {
					const { turn, fileBridge, attachmentService } = await startTurnWithAttachment();
					attachmentService.findSystemAgentThreadFileByBinary.mockRejectedValue(
						new Error('database down'),
					);

					await expect(turn.storeWorkflowFile(binary, source)).resolves.toEqual({
						fileName: 'file',
						reason: 'the file could not be stored',
					});
					expect(fileBridge.adoptBinary).not.toHaveBeenCalled();
				});

				it('only looks up a passed-on file of the thread with passedOnOnly, and never stores a new file', async () => {
					const { turn, fileBridge, attachmentService, binaryDataAccess } =
						await startTurnWithAttachment();
					attachmentService.findSystemAgentThreadFileByBinary.mockResolvedValue(threadFile);
					attachmentService.hasStoredData.mockResolvedValue(true);
					const passedOnOnly = { passedOnOnly: true };

					await expect(turn.storeWorkflowFile(passedOn, source, passedOnOnly)).resolves.toEqual(
						expect.objectContaining({ fileId: 'upload-1', passedOn: true }),
					);
					await expect(
						turn.storeWorkflowFile({ ...passedOn, fileName: 'b.png' }, source, passedOnOnly),
					).resolves.toBeUndefined();
					attachmentService.findSystemAgentThreadFileByBinary.mockResolvedValue(null);
					await expect(
						turn.storeWorkflowFile(binary, source, passedOnOnly),
					).resolves.toBeUndefined();
					expect(fileBridge.adoptBinary).not.toHaveBeenCalled();
					expect(binaryDataAccess.assertIsAllowed).not.toHaveBeenCalled();
				});

				it('skips the file with a reason when storage cannot take it', async () => {
					const { turn, fileBridge } = await startTurnWithAttachment();
					// The bridge logs a storage error and gives no file.
					fileBridge.adoptBinary.mockResolvedValue(undefined);

					await expect(
						turn.storeWorkflowFile({ data: 'aGk=', mimeType: 'text/plain' }, source),
					).resolves.toEqual({ fileName: 'file', reason: 'the file could not be stored' });
				});

				it('stores inline binary data without an access check', async () => {
					const { turn, fileBridge, binaryDataAccess } = await startTurnWithAttachment();
					const inline = { data: 'aGk=', mimeType: 'text/plain' };
					fileBridge.adoptBinary.mockResolvedValue(stored);

					await expect(turn.storeWorkflowFile(inline, source)).resolves.toBe(stored);
					expect(binaryDataAccess.assertIsAllowed).not.toHaveBeenCalled();
				});
			});

			it('does not read a stored file of another thread by id', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValue({
					id: 'att-1',
					threadId: 'thread-2',
				} as never);

				await expect(turn.readFile('att-1')).resolves.toBeUndefined();
				expect(attachmentService.getStream).not.toHaveBeenCalled();
			});

			it('gives no content for a stored file whose bytes are gone', async () => {
				const { turn, attachmentService } = await startTurnWithAttachment();
				attachmentService.getForSystemAgent.mockResolvedValue({
					id: 'att-1',
					threadId: 'thread-1',
					fileName: 'gone.csv',
					mimeType: 'text/csv',
					fileSizeBytes: 3,
				} as never);
				attachmentService.getStream.mockRejectedValue(new FileNotFoundError('file-1'));
				attachmentService.hasStoredData.mockResolvedValue(false);

				const file = await turn.readFile('att-1');

				await expect(file?.readContent()).resolves.toBeUndefined();
				// A caller can check the bytes without loading them.
				await expect(file?.hasContent()).resolves.toBe(false);
				expect(attachmentService.hasStoredData).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'att-1' }),
				);
			});
		});

		it('attaches the attachment store to a turn without attachments', async () => {
			const { service, handle, attachmentService } = setup([textChunk]);
			const store = mock<ReturnType<AgentChatAttachmentService['getFileStore']>>();
			attachmentService.getFileStore.mockReturnValue(store);

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(attachmentService.getFileStore).toHaveBeenCalledWith(
				{ agentId: AGENT_ID, projectId: 'project-1' },
				resolveModelCapabilities('anthropic').attachments,
			);
			expect(handle.agent.fileStore).toHaveBeenCalledWith(store);
		});

		it('passes resolved model attachment capabilities to the attachment store for multi-vendor gateways', async () => {
			const { service, handle, attachmentService } = setup([textChunk]);
			Object.assign(handle.agent.snapshot, {
				model: { provider: 'google-vertex', name: 'gemini-4-neon' },
			});
			const store = mock<ReturnType<AgentChatAttachmentService['getFileStore']>>();
			attachmentService.getFileStore.mockReturnValue(store);

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(attachmentService.getFileStore).toHaveBeenCalledWith(
				{ agentId: AGENT_ID, projectId: 'project-1' },
				{ image: true, pdf: true, audio: true },
			);
		});

		it('keeps the host persistence when the provider run options set one', async () => {
			const { service, handle, prepared } = setup([textChunk]);
			handle.runOptions = {
				persistence: { threadId: 'other-thread', resourceId: 'other-resource' },
			} as never;

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(prepared[0].options).toMatchObject({
				persistence: { threadId: 'thread-1', resourceId: 'system-chat:user-1' },
			});
		});

		describe('tracing', () => {
			const telemetry = { enabled: true } as never;

			it('passes the OTel telemetry of the turn without inputs and outputs by default', async () => {
				const { service, agentRunTracing, prepared } = setup([textChunk]);
				agentRunTracing.build.mockResolvedValue(telemetry);

				await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

				expect(agentRunTracing.build).toHaveBeenCalledWith({
					agentId: AGENT_ID,
					projectId: 'project-1',
					threadId: 'thread-1',
					userId: 'user-1',
					source: 'system_chat',
					modelId: undefined,
					recordContent: false,
				});
				expect(prepared[0].options.telemetry).toBe(telemetry);
			});

			it('records inputs and outputs when the provider allows it', async () => {
				const { service, agentRunTracing, provider } = setup([textChunk]);
				Object.assign(provider, { recordsTraceContent: () => true });

				await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

				expect(agentRunTracing.build).toHaveBeenCalledWith(
					expect.objectContaining({ recordContent: true }),
				);
			});

			it('keeps the telemetry that the provider sets in its run options', async () => {
				const { service, agentRunTracing, handle, prepared } = setup([textChunk]);
				agentRunTracing.build.mockResolvedValue(telemetry);
				const ownTelemetry = { enabled: true, isLangSmith: true } as never;
				handle.runOptions = { telemetry: ownTelemetry };

				await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

				expect(prepared[0].options.telemetry).toBe(ownTelemetry);
			});

			it('runs the turn without telemetry when tracing setup fails', async () => {
				const { service, agentRunTracing, logger, prepared } = setup([textChunk]);
				agentRunTracing.build.mockRejectedValue(new Error('no tracer'));

				await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

				expect(prepared[0].options.telemetry).toBeUndefined();
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to set up tracing for a system agent turn',
					expect.objectContaining({ threadId: 'thread-1' }),
				);
			});

			it('passes the OTel telemetry to a resumed turn', async () => {
				const { service, agentRunTracing, checkpointStorage, prepared } = setup([textChunk]);
				agentRunTracing.build.mockResolvedValue(telemetry);
				checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

				const result = await service.resume({
					agentId: AGENT_ID,
					user,
					threadId: 'thread-1',
					resumeData: { approved: true },
				});
				await result.done;

				expect(agentRunTracing.build).toHaveBeenCalledWith(
					expect.objectContaining({ source: 'system_chat', recordContent: false }),
				);
				expect(prepared[0].options.telemetry).toBe(telemetry);
			});
		});

		it("passes the handle's side-call usage callback to the turn", async () => {
			const { service, handle, prepared } = setup([textChunk]);
			handle.onSideCallUsage = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(prepared[0].options.onSideCallUsage).toBe(handle.onSideCallUsage);
		});

		it('aborts the provider setup when the claim stops during setup', async () => {
			const { service, provider, handle } = setup([textChunk]);
			const claim = new AbortController();
			let abortedInSetup: boolean | undefined;
			provider.prepareTurn.mockImplementation(async (turn: SystemAgentTurn) => {
				claim.abort();
				abortedInSetup = turn.abortSignal.aborted;
				return handle;
			});

			await service.consume(claimFor(), user, claim.signal, vi.fn());

			expect(abortedInSetup).toBe(true);
		});

		it('stops following the claim signal when setup ends', async () => {
			const { service, provider } = setup([textChunk]);
			const claim = new AbortController();

			await service.consume(claimFor(), user, claim.signal, vi.fn());
			claim.abort();

			// After setup, the runtime owns the link between the claim signal and the turn.
			const [turn] = provider.prepareTurn.mock.calls[0];
			expect(turn.abortSignal.aborted).toBe(false);
		});

		it('runs the turn under the controller of the provider turn signal', async () => {
			const { service, provider, turnExecutionService, prepared } = setup([textChunk]);
			const claimSignal = new AbortController().signal;

			await service.consume(claimFor(), user, claimSignal, vi.fn());

			const [config] = turnExecutionService.execute.mock.calls[0];
			const [turn] = provider.prepareTurn.mock.calls[0];
			expect(config.chatController?.signal).toBe(turn.abortSignal);
			// The claim signal is the request signal: it stops the turn only before admission.
			expect(prepared[0].options.abortSignal).toBe(claimSignal);
		});

		it('stops following the provider run signal after the turn settles', async () => {
			const { service, handle, turnExecutionService, prepared } = setup([textChunk]);
			const providerAbort = new AbortController();
			handle.runOptions = { abortSignal: providerAbort.signal };

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());
			providerAbort.abort();

			const [config] = turnExecutionService.execute.mock.calls[0];
			expect(config.chatController?.signal.aborted).toBe(false);
			expect(prepared[0].options.abortSignal).not.toBe(providerAbort.signal);
		});

		it('aborts the turn controller while the turn runs when the provider aborts', async () => {
			const { service, handle, turnExecutionService } = setup();
			const providerAbort = new AbortController();
			handle.runOptions = { abortSignal: providerAbort.signal };
			let abortedInTurn: boolean | undefined;
			turnExecutionService.execute.mockImplementation(async function* (config) {
				await config.prepare();
				providerAbort.abort();
				abortedInTurn = config.chatController?.signal.aborted;
				yield textChunk;
			});

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(abortedInTurn).toBe(true);
		});

		it('does not prepare a turn when the claim is already aborted', async () => {
			const { service, provider } = setup();
			const controller = new AbortController();
			controller.abort();

			await expect(service.consume(claimFor(), user, controller.signal, vi.fn())).rejects.toThrow();
			expect(provider.prepareTurn).not.toHaveBeenCalled();
		});
	});

	describe('error formatting', () => {
		const failure = new Error('raw provider failure');
		const errorChunk = { type: 'error', error: failure } as AgentExecutionStreamChunk;
		const quotaError = { message: 'You ran out of credits.', code: 'quota_exhausted' };

		it('sends the raw error text when the handle has no formatter', async () => {
			const { service, turnExecutionService } = setup([errorChunk]);
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(send).toHaveBeenCalledWith({ type: 'error', message: 'raw provider failure' });
			const [config] = turnExecutionService.execute.mock.calls[0];
			await expect(config.formatError?.(failure)).resolves.toBeUndefined();
		});

		it('sends the formatted text and code, and keeps the raw error for the settle hook', async () => {
			const { service, handle, turnExecutionService, onSettled } = setup([errorChunk], {
				status: 'errored',
				error: failure,
			});
			handle.formatError = vi.fn(async () => quotaError);
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(handle.formatError).toHaveBeenCalledWith(failure);
			expect(send).toHaveBeenCalledWith({
				type: 'error',
				message: 'You ran out of credits.',
				errorCode: 'quota_exhausted',
			});
			expect(send).not.toHaveBeenCalledWith(
				expect.objectContaining({ message: 'raw provider failure' }),
			);
			const [config] = turnExecutionService.execute.mock.calls[0];
			await expect(config.formatError?.(failure)).resolves.toEqual(quotaError);
			expect(onSettled).toHaveBeenCalledWith(
				expect.objectContaining({ status: 'errored', error: failure }),
			);
		});

		it('calls the hook once when the recorder and the live event format the same error', async () => {
			const { service, handle, turnExecutionService } = setup();
			handle.formatError = vi.fn(async () => quotaError);
			turnExecutionService.execute.mockImplementation(async function* (config) {
				// The turn service formats the error for the record before it yields the chunk.
				await config.formatError?.(failure);
				yield errorChunk;
			});

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(handle.formatError).toHaveBeenCalledTimes(1);
		});

		it('sends no error code when the formatter gives only text', async () => {
			const { service, handle } = setup([errorChunk]);
			handle.formatError = vi.fn(async () => ({ message: 'Something went wrong.' }));
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(send).toHaveBeenCalledWith({ type: 'error', message: 'Something went wrong.' });
		});

		it.each([
			['undefined', undefined],
			['an empty message', { message: '', code: 'quota_exhausted' }],
		])('keeps the raw error when the formatter returns %s', async (_name, formatted) => {
			const { service, handle } = setup([errorChunk]);
			handle.formatError = vi.fn(async () => formatted);
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(send).toHaveBeenCalledWith({ type: 'error', message: 'raw provider failure' });
		});

		it('keeps the raw error and logs when the formatter rejects', async () => {
			const { service, handle, logger, turnExecutionService } = setup([errorChunk]);
			handle.formatError = vi.fn(async () => {
				throw new Error('formatter broke');
			});
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(send).toHaveBeenCalledWith({ type: 'error', message: 'raw provider failure' });
			expect(logger.warn).toHaveBeenCalledWith(
				'System agent error formatter failed',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
			const [config] = turnExecutionService.execute.mock.calls[0];
			await expect(config.formatError?.(failure)).resolves.toBeUndefined();
		});

		it('rethrows a thrown turn error with the formatted text, code and raw cause', async () => {
			const { service, handle, onSettled, turnExecutionService } = setup();
			handle.formatError = vi.fn(async () => quotaError);
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw failure;
			});

			const consumed = service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			await expect(consumed).rejects.toBeInstanceOf(AgentFormattedTurnError);
			await expect(consumed).rejects.toMatchObject({
				message: 'You ran out of credits.',
				errorCode: 'quota_exhausted',
				cause: failure,
			});
			const thrown: unknown = await consumed.catch((error: unknown) => error);
			// The queue consumer and the resume relay send the thrown error with this event.
			expect(toChatErrorEvent(thrown, 'Chat failed')).toEqual({
				type: 'error',
				message: 'You ran out of credits.',
				errorCode: 'quota_exhausted',
			});
			expect(onSettled).toHaveBeenCalledWith(
				expect.objectContaining({ status: 'errored', error: failure }),
			);
		});

		it('rethrows a thrown turn error as is when the handle has no formatter', async () => {
			const { service, turnExecutionService } = setup();
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw failure;
			});

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toBe(failure);
		});

		it('does not format an error that already has a client error code', async () => {
			const { service, handle, turnExecutionService } = setup();
			handle.formatError = vi.fn(async () => quotaError);
			const running = new AgentTurnAlreadyRunningError();
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw running;
			});

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toBe(running);
			expect(handle.formatError).not.toHaveBeenCalled();
			expect(toChatErrorEvent(running, 'Chat failed')).toMatchObject({
				errorCode: 'turn_already_running',
			});
		});

		it('formats an error that the turn setup threw', async () => {
			const { service, provider, turnExecutionService } = setup([]);
			const setupFailure = new Error('credits exhausted');
			provider.prepareTurn.mockRejectedValue(setupFailure);
			provider.formatSetupError.mockResolvedValue(quotaError);

			const error = await service
				.consume(claimFor(), user, new AbortController().signal, vi.fn())
				.catch((e: unknown) => e);

			expect(provider.formatSetupError).toHaveBeenCalledWith(user, setupFailure);
			expect(error).toBeInstanceOf(AgentFormattedTurnError);
			expect(error).toMatchObject({ message: quotaError.message, errorCode: 'quota_exhausted' });
			expect(toChatErrorEvent(error, 'Chat failed')).toEqual({
				type: 'error',
				message: quotaError.message,
				errorCode: 'quota_exhausted',
			});
			expect(turnExecutionService.execute).not.toHaveBeenCalled();
		});

		it('keeps the setup error of a stopped turn', async () => {
			const { service, provider } = setup([]);
			const claimController = new AbortController();
			const setupFailure = new Error('setup stopped');
			provider.prepareTurn.mockImplementation(async () => {
				claimController.abort();
				throw setupFailure;
			});
			provider.formatSetupError.mockResolvedValue(quotaError);

			await expect(service.consume(claimFor(), user, claimController.signal, vi.fn())).rejects.toBe(
				setupFailure,
			);
			expect(provider.formatSetupError).not.toHaveBeenCalled();
		});

		it('keeps a setup error that already has a client code', async () => {
			const { service, provider } = setup([]);
			const running = new AgentTurnAlreadyRunningError();
			provider.prepareTurn.mockRejectedValue(running);
			provider.formatSetupError.mockResolvedValue(quotaError);

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toBe(running);
			expect(provider.formatSetupError).not.toHaveBeenCalled();
		});

		it('keeps the raw setup error when the setup formatter fails', async () => {
			const { service, provider } = setup([]);
			const setupFailure = new Error('no model');
			provider.prepareTurn.mockRejectedValue(setupFailure);
			provider.formatSetupError.mockRejectedValue(new Error('formatter broke'));

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toBe(setupFailure);
		});

		it('formats the errors of a resumed turn', async () => {
			const { service, handle, checkpointStorage } = setup([errorChunk]);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			handle.formatError = vi.fn(async () => quotaError);
			const send = vi.fn();

			const { done } = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
				send,
			});
			await done;

			expect(send).toHaveBeenCalledWith({
				type: 'error',
				message: 'You ran out of credits.',
				errorCode: 'quota_exhausted',
			});
		});
	});

	describe('resume', () => {
		it('passes every open suspension of the checkpoint to the resume turn', async () => {
			const { service, provider, checkpointStorage } = setup([textChunk]);
			const checkpoint = suspendedCheckpoint();
			checkpointStorage.findSuspendedForThread.mockResolvedValue({
				...checkpoint,
				pendingToolCalls: {
					...checkpoint.pendingToolCalls,
					'tc-2': {
						...checkpoint.pendingToolCalls['tc-1'],
						toolCallId: 'tc-2',
						suspendPayload: { requestId: 'req-2' },
					},
					'tc-3': { toolCallId: 'tc-3', toolName: 'ask-user', input: {}, suspended: false },
				},
			} as never);

			const result = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				toolCallId: 'tc-2',
				resumeData: { approved: true },
			});
			await result.done;

			expect(provider.prepareTurn).toHaveBeenCalledWith(
				expect.objectContaining({
					toolCallId: 'tc-2',
					openSuspensions: [
						{ toolCallId: 'tc-1', toolName: 'ask-user', suspendPayload: { requestId: 'req-1' } },
						{ toolCallId: 'tc-2', toolName: 'ask-user', suspendPayload: { requestId: 'req-2' } },
					],
				}),
			);
		});

		it('finds the suspended tool call in the checkpoint and prepares a resume turn', async () => {
			const { service, provider, checkpointStorage, prepared, agentMemory, agentCheckpointStore } =
				setup([textChunk]);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			const result = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
			});
			await result.done;

			expect(result).toMatchObject({ runId: 'run-1', toolCallId: 'tc-1' });
			expect(checkpointStorage.findSuspendedForThread).toHaveBeenCalledWith(AGENT_ID, 'thread-1');
			expect(provider.prepareTurn).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'resume',
					thread,
					resourceId: 'system-chat:user-1',
					runId: 'run-1',
					toolCallId: 'tc-1',
					checkpointHostMetadata: { turnOptions: { runId: 'host-run-1' } },
					openSuspensions: [
						{ toolCallId: 'tc-1', toolName: 'ask-user', suspendPayload: { requestId: 'req-1' } },
					],
					resumeData: { approved: true },
					memory: agentMemory,
					checkpointStore: agentCheckpointStore,
					// A resumed turn can still read the stored files of the thread.
					readFile: expect.any(Function),
				}),
			);
			expect(prepared[0]).toMatchObject({
				type: 'resume',
				resumeData: { approved: true },
				options: { runId: 'run-1', toolCallId: 'tc-1' },
			});
		});

		it('attaches the attachment store to a resumed turn', async () => {
			const { service, handle, checkpointStorage } = setup([textChunk]);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			const result = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
			});
			await result.done;

			expect(handle.agent.fileStore).toHaveBeenCalled();
		});

		it('logs a failed background resume instead of rejecting', async () => {
			const { service, logger, checkpointStorage, turnExecutionService } = setup();
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			const failure = new Error('resume broke');
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw failure;
			});

			const result = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
			});

			await expect(result.done).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith('System agent resume failed', {
				threadId: 'thread-1',
				error: failure,
			});
		});

		it('runs the resumed turn under the controller of the provider turn signal', async () => {
			const { service, provider, checkpointStorage, turnExecutionService, prepared } = setup([
				textChunk,
			]);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			const result = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
			});
			await result.done;

			const [config] = turnExecutionService.execute.mock.calls[0];
			const [turn] = provider.prepareTurn.mock.calls[0];
			expect(config.chatController?.signal).toBe(turn.abortSignal);
			expect(prepared[0].options.abortSignal).toBeUndefined();
		});

		it('refuses a run id that does not match the open suspension', async () => {
			const { service, provider, checkpointStorage } = setup();
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			await expect(
				service.resume({
					agentId: AGENT_ID,
					user,
					threadId: 'thread-1',
					runId: 'run-old',
					resumeData: {},
				}),
			).rejects.toThrow('This action is no longer waiting for input');
			expect(provider.prepareTurn).not.toHaveBeenCalled();
		});

		it('refuses when no tool call waits for input', async () => {
			const { service, provider, checkpointStorage } = setup();
			checkpointStorage.findSuspendedForThread.mockResolvedValue(null);

			await expect(
				service.resume({ agentId: AGENT_ID, user, threadId: 'thread-1', resumeData: {} }),
			).rejects.toThrow('This action is no longer waiting for input');
			expect(provider.prepareTurn).not.toHaveBeenCalled();
		});

		it('refuses a checkpoint stored for another memory resource', async () => {
			const { service, provider, checkpointStorage } = setup();
			checkpointStorage.findSuspendedForThread.mockResolvedValue(
				suspendedCheckpoint('system-chat:user-2') as never,
			);

			await expect(
				service.resume({ agentId: AGENT_ID, user, threadId: 'thread-1', resumeData: {} }),
			).rejects.toThrow(NotFoundError);
			expect(provider.prepareTurn).not.toHaveBeenCalled();
		});

		it('throws NotFoundError when the provider does not authorize the user', async () => {
			const { service, provider, checkpointStorage } = setup();
			provider.authorize.mockResolvedValue(false);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			await expect(
				service.resume({ agentId: AGENT_ID, user, threadId: 'thread-1', resumeData: {} }),
			).rejects.toThrow(NotFoundError);
			expect(provider.prepareTurn).not.toHaveBeenCalled();
		});
	});

	describe('resumeRun', () => {
		it('normalizes the client resume data with the provider before it resumes', async () => {
			const { service, provider, checkpointStorage } = setup([textChunk]);
			checkpointStorage.load.mockResolvedValue({
				persistence: { threadId: 'thread-1' },
			} as never);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			await service.resumeRun({
				agentId: AGENT_ID,
				user,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { kind: 'approval', approved: true },
				send: vi.fn(),
			});

			expect(checkpointStorage.load).toHaveBeenCalledWith('run-1', AGENT_ID);
			expect(provider.normalizeResumeData).toHaveBeenCalledWith({
				kind: 'approval',
				approved: true,
			});
			expect(provider.prepareTurn).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'resume',
					resumeData: { normalized: { kind: 'approval', approved: true } },
				}),
			);
		});

		it('tells the provider when the runtime admits the turn, and survives a failing hook', async () => {
			const { service, checkpointStorage, turnExecutionService, handle } = setup([textChunk]);
			checkpointStorage.load.mockResolvedValue({
				persistence: { threadId: 'thread-1' },
			} as never);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			turnExecutionService.execute.mockImplementation(async function* (config) {
				await config.prepare();
				config.onExecutionStarted?.('exec-resume', 'thread-1', []);
				yield textChunk;
				await config.onBeforeFinalize?.({ executionId: 'exec-resume', status: 'completed' });
			});
			handle.onExecutionStarted = vi.fn(() => {
				throw new Error('hook failed');
			});
			const onExecutionStarted = vi.fn();

			await service.resumeRun({
				agentId: AGENT_ID,
				user,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: {},
				send: vi.fn(),
				onExecutionStarted,
			});

			expect(handle.onExecutionStarted).toHaveBeenCalledWith('exec-resume');
			expect(onExecutionStarted).toHaveBeenCalledWith('exec-resume', 'thread-1', []);
		});

		it('reports the admitted execution and does not tie the resumed turn to the request', async () => {
			const { service, checkpointStorage, turnExecutionService, prepared } = setup([textChunk]);
			checkpointStorage.load.mockResolvedValue({
				persistence: { threadId: 'thread-1' },
			} as never);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			turnExecutionService.execute.mockImplementation(async function* (config) {
				prepared.push(await config.prepare());
				config.onExecutionStarted?.('exec-resume', 'thread-1', []);
				yield textChunk;
				await config.onBeforeFinalize?.({ executionId: 'exec-resume', status: 'completed' });
			});
			const onExecutionStarted = vi.fn();
			const send = vi.fn();

			await service.resumeRun({
				agentId: AGENT_ID,
				user,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: {},
				send,
				onExecutionStarted,
			});

			expect(onExecutionStarted).toHaveBeenCalledWith('exec-resume', 'thread-1', []);
			// Only an explicit Stop ends the turn, not a closed connection.
			expect(prepared[0].options.abortSignal).toBeUndefined();
			expect(send).toHaveBeenLastCalledWith({
				type: 'done',
				sessionId: 'thread-1',
				executionId: 'exec-resume',
			});
		});

		it("passes the handle's side-call usage callback to the resumed turn", async () => {
			const { service, handle, checkpointStorage, prepared } = setup([textChunk]);
			handle.onSideCallUsage = vi.fn();
			checkpointStorage.load.mockResolvedValue({
				persistence: { threadId: 'thread-1' },
			} as never);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			await service.resumeRun({
				agentId: AGENT_ID,
				user,
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: {},
				send: vi.fn(),
			});

			expect(prepared[0].type).toBe('resume');
			expect(prepared[0].options.onSideCallUsage).toBe(handle.onSideCallUsage);
		});

		it('rejects when the resumed turn fails, so the route can report it', async () => {
			const { service, checkpointStorage, turnExecutionService } = setup();
			checkpointStorage.load.mockResolvedValue({
				persistence: { threadId: 'thread-1' },
			} as never);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw new Error('resume broke');
			});
			const send = vi.fn();

			await expect(
				service.resumeRun({
					agentId: AGENT_ID,
					user,
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: {},
					send,
				}),
			).rejects.toThrow('resume broke');
			expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'done' }));
		});

		it('refuses a run without a stored checkpoint', async () => {
			const { service, checkpointStorage } = setup();
			checkpointStorage.load.mockResolvedValue(undefined);

			await expect(
				service.resumeRun({
					agentId: AGENT_ID,
					user,
					runId: 'run-1',
					toolCallId: 'tc-1',
					resumeData: {},
					send: vi.fn(),
				}),
			).rejects.toThrow('This action is no longer waiting for input');
		});
	});

	describe('getStatus', () => {
		it('reports a thread with a queued message as running', async () => {
			const { service, executionRepository, checkpointStorage, messageQueue } = setup();
			executionRepository.existsRunningByThread.mockResolvedValue(false);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(null);
			messageQueue.hasQueuedMessages.mockResolvedValue(true);

			expect((await service.getStatus(thread)).status).toBe('running');
		});

		it('keeps a suspended thread suspended while a message waits', async () => {
			const { service, executionRepository, checkpointStorage, messageQueue } = setup();
			executionRepository.existsRunningByThread.mockResolvedValue(false);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);
			messageQueue.hasQueuedMessages.mockResolvedValue(true);

			expect((await service.getStatus(thread)).status).toBe('suspended');
		});

		it('reports an idle thread with an empty queue', async () => {
			const { service, executionRepository, checkpointStorage, messageQueue } = setup();
			executionRepository.existsRunningByThread.mockResolvedValue(false);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(null);
			messageQueue.hasQueuedMessages.mockResolvedValue(false);

			expect((await service.getStatus(thread)).status).toBe('idle');
		});
	});

	describe('getUsage', () => {
		function usageRow(
			overrides: Partial<AgentExecutionUsageRow> & Pick<AgentExecutionUsageRow, 'id'>,
		): AgentExecutionUsageRow {
			return {
				threadId: thread.id,
				parentExecutionId: null,
				status: 'success',
				model: 'anthropic/claude-sonnet-4-5',
				startedAt: new Date('2026-10-08T10:00:00.000Z'),
				stoppedAt: new Date('2026-10-08T10:00:02.000Z'),
				duration: 2000,
				promptTokens: null,
				completionTokens: null,
				totalTokens: null,
				cacheReadTokens: null,
				cacheWriteTokens: null,
				cost: null,
				...overrides,
			};
		}

		it('returns each turn with its own usage, its delegated runs and their sum', async () => {
			const { service, executionRepository } = setup();
			executionRepository.findUsageByThreadId.mockResolvedValue([
				usageRow({
					id: 'turn-1',
					promptTokens: 1000,
					completionTokens: 40,
					totalTokens: 1040,
					cacheReadTokens: 800,
					cacheWriteTokens: 100,
					cost: 0.1,
				}),
				usageRow({ id: 'turn-2', promptTokens: 10, completionTokens: 1, totalTokens: 11 }),
			]);
			executionRepository.findChildUsageByParentIds.mockResolvedValue([
				usageRow({
					id: 'child-1',
					threadId: 'child-thread-1',
					parentExecutionId: 'turn-1',
					promptTokens: 300,
					completionTokens: 30,
					totalTokens: 330,
					cacheReadTokens: 200,
					cost: 0.03,
				}),
				usageRow({
					id: 'child-2',
					threadId: 'child-thread-2',
					parentExecutionId: 'turn-1',
					promptTokens: 50,
					completionTokens: 5,
					totalTokens: 55,
					cost: 0.005,
				}),
			]);

			const usage = await service.getUsage(thread);

			expect(executionRepository.findUsageByThreadId).toHaveBeenCalledWith(thread.id);
			expect(executionRepository.findChildUsageByParentIds).toHaveBeenCalledWith([
				'turn-1',
				'turn-2',
			]);
			const [first, second] = usage.executions;
			expect(first).toMatchObject({
				executionId: 'turn-1',
				threadId: thread.id,
				parentExecutionId: null,
				startedAt: '2026-10-08T10:00:00.000Z',
				promptTokens: 1000,
				cacheReadTokens: 800,
				cacheWriteTokens: 100,
				cost: 0.1,
			});
			expect(
				first.descendants.map((entry) => [entry.executionId, entry.parentExecutionId]),
			).toEqual([
				['child-1', 'turn-1'],
				['child-2', 'turn-1'],
			]);
			expect(first.total).toEqual({
				promptTokens: 1350,
				completionTokens: 75,
				totalTokens: 1425,
				cacheReadTokens: 1000,
				cacheWriteTokens: 100,
				cost: expect.closeTo(0.135, 10),
			});
			expect(second.descendants).toEqual([]);
			expect(second.total).toEqual({
				promptTokens: 10,
				completionTokens: 1,
				totalTokens: 11,
				cacheReadTokens: null,
				cacheWriteTokens: null,
				cost: null,
			});
			expect(usage.total).toEqual({
				promptTokens: 1360,
				completionTokens: 76,
				totalTokens: 1436,
				cacheReadTokens: 1000,
				cacheWriteTokens: 100,
				cost: expect.closeTo(0.135, 10),
			});
		});
	});

	describe('access floor', () => {
		it('refuses a user who cannot read the working project, before the provider checks', async () => {
			const { service, provider } = setup();
			vi.mocked(userHasScopes).mockResolvedValue(false);

			await expect(service.assertCanUse(AGENT_ID, user, 'project-1')).rejects.toThrow(
				NotFoundError,
			);
			expect(userHasScopes).toHaveBeenCalledWith(user, ['project:read'], false, {
				projectId: 'project-1',
			});
			expect(provider.authorize).not.toHaveBeenCalled();
		});

		it('loads a usable thread with the floor on its working project', async () => {
			const { service, provider } = setup();

			expect(await service.getUsableThread(AGENT_ID, user, 'thread-1')).toEqual(thread);
			expect(userHasScopes).toHaveBeenCalledWith(user, ['project:read'], false, {
				projectId: 'project-1',
			});
			expect(provider.authorizeUser).toHaveBeenCalledWith(user);
			expect(provider.authorize).toHaveBeenCalledWith(user, 'project-1');
		});

		it('refuses a user the provider does not let use the agent, before the project checks', async () => {
			const { service, provider } = setup();
			provider.authorizeUser.mockResolvedValue(false);

			await expect(service.getUsableThread(AGENT_ID, user, 'thread-1')).rejects.toThrow(
				NotFoundError,
			);
			expect(provider.authorize).not.toHaveBeenCalled();
		});

		it('lets the owner load a thread to stop or delete it without the provider checks', async () => {
			const { service, provider } = setup();
			provider.authorizeUser.mockResolvedValue(false);

			expect(await service.getThread(AGENT_ID, user, 'thread-1')).toEqual(thread);
			expect(provider.authorizeUser).not.toHaveBeenCalled();
		});

		it('lists the delegated sessions under a usable thread, parents first', async () => {
			const { service, threadRepository } = setup();
			threadRepository.findByParentThreadId.mockImplementation(async (parentId) => {
				if (parentId === 'thread-1') {
					return [
						mock<AgentExecutionThread>({
							id: 'child-1',
							agentId: AGENT_ID,
							projectId: 'project-1',
						}),
					];
				}
				if (parentId === 'child-1') {
					return [
						mock<AgentExecutionThread>({
							id: 'grandchild-1',
							agentId: 'browser',
							projectId: 'project-1',
						}),
					];
				}
				return [];
			});

			await expect(service.getDelegatedSessions(AGENT_ID, user, 'thread-1')).resolves.toEqual([
				{ id: 'child-1', agentId: AGENT_ID, projectId: 'project-1', parentThreadId: 'thread-1' },
				{
					id: 'grandchild-1',
					agentId: 'browser',
					projectId: 'project-1',
					parentThreadId: 'child-1',
				},
			]);
		});

		it('lists no delegated sessions under a thread the user does not own', async () => {
			const { service, threadRepository } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);

			await expect(service.getDelegatedSessions(AGENT_ID, user, 'thread-1')).rejects.toThrow(
				NotFoundError,
			);
			expect(threadRepository.findByParentThreadId).not.toHaveBeenCalled();
		});

		it('refuses a thread the user does not own', async () => {
			const { service, threadRepository } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);

			await expect(service.getUsableThread(AGENT_ID, user, 'thread-1')).rejects.toThrow(
				NotFoundError,
			);
		});

		it('finds no thread for an id that the user has no thread with', async () => {
			const { service, threadRepository, provider } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);

			await expect(service.findUsableThread(AGENT_ID, user, 'new-thread')).resolves.toBeNull();
			expect(provider.authorize).not.toHaveBeenCalled();
		});

		it('still runs the floor when it finds a thread', async () => {
			const { service } = setup();
			vi.mocked(userHasScopes).mockResolvedValue(false);

			await expect(service.findUsableThread(AGENT_ID, user, 'thread-1')).rejects.toThrow(
				NotFoundError,
			);
		});
	});

	describe('listThreads', () => {
		it("reads a page of the user's sessions with the agent", async () => {
			const { service, threadRepository, provider } = setup();
			const page = { threads: [thread], hasMore: true };
			threadRepository.findOwnedHistoryPage.mockResolvedValue(page);
			const before = { updatedAt: new Date('2026-10-19T10:00:00.000Z'), id: 'thread-0' };

			await expect(
				service.listThreads(AGENT_ID, user, { limit: 5, search: 'digest', before }),
			).resolves.toBe(page);
			expect(threadRepository.findOwnedHistoryPage).toHaveBeenCalledWith(
				AGENT_ID,
				user.id,
				5,
				'digest',
				before,
			);
			expect(provider.authorizeUser).toHaveBeenCalledWith(user);
			// The list spans projects, so it skips the project checks.
			expect(userHasScopes).not.toHaveBeenCalled();
			expect(provider.authorize).not.toHaveBeenCalled();
		});

		it('refuses a user the provider does not let use the agent', async () => {
			const { service, threadRepository, provider } = setup();
			provider.authorizeUser.mockResolvedValue(false);

			await expect(service.listThreads(AGENT_ID, user, { limit: 5 })).rejects.toThrow(
				NotFoundError,
			);
			expect(threadRepository.findOwnedHistoryPage).not.toHaveBeenCalled();
		});

		it('refuses an agent that is not registered', async () => {
			const { service, threadRepository } = setup();

			await expect(service.listThreads('unknown', user, { limit: 5 })).rejects.toThrow(
				NotFoundError,
			);
			expect(threadRepository.findOwnedHistoryPage).not.toHaveBeenCalled();
		});
	});

	describe('prepareChatMessage', () => {
		it('keeps the working project of an existing session', async () => {
			const { service } = setup();

			const input = await service.prepareChatMessage({
				agentId: AGENT_ID,
				user,
				sessionId: 'thread-1',
				message: 'hi',
			});

			expect(input).toMatchObject({
				projectId: 'project-1',
				threadId: 'thread-1',
				payload: { kind: 'system' },
			});
		});

		it('refuses a new session without a working project', async () => {
			const { service, threadRepository } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);

			await expect(
				service.prepareChatMessage({ agentId: AGENT_ID, user, message: 'hi' }),
			).rejects.toThrow('A new session needs a working project');
		});

		it('refuses a project that does not match the existing session', async () => {
			const { service } = setup();

			await expect(
				service.prepareChatMessage({
					agentId: AGENT_ID,
					user,
					projectId: 'other-project',
					sessionId: 'thread-1',
					message: 'hi',
				}),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('workspace source', () => {
		it('gives a start turn no workspace when the provider has no source', async () => {
			const { service, provider } = setup([textChunk]);

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(provider.prepareTurn.mock.calls[0][0]).not.toHaveProperty('workspace');
		});

		it('passes the lease to a start turn and releases it with the outcome', async () => {
			const { source, lease } = workspaceSource();
			const { service, provider } = setup([suspendedChunk], { status: 'suspended' }, source);

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(source.acquire).toHaveBeenCalledWith(workspaceScope);
			expect(provider.prepareTurn).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'start', workspace: lease }),
			);
			expect(source.release).toHaveBeenCalledTimes(1);
			expect(source.release).toHaveBeenCalledWith(workspaceScope, lease, {
				status: 'suspended',
				executionId: 'exec-1',
			});
		});

		it('acquires the lease before the turn is prepared', async () => {
			const { source } = workspaceSource();
			const { service, provider } = setup([textChunk], undefined, source);

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(source.acquire.mock.invocationCallOrder[0]).toBeLessThan(
				provider.prepareTurn.mock.invocationCallOrder[0],
			);
		});

		it('passes a new lease to a resume turn and releases it with the outcome', async () => {
			const { source, lease } = workspaceSource();
			const { service, provider, checkpointStorage } = setup([textChunk], undefined, source);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(suspendedCheckpoint() as never);

			const result = await service.resume({
				agentId: AGENT_ID,
				user,
				threadId: 'thread-1',
				resumeData: { approved: true },
			});
			await result.done;

			expect(source.acquire).toHaveBeenCalledWith(workspaceScope);
			expect(provider.prepareTurn).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'resume', workspace: lease }),
			);
			expect(source.release).toHaveBeenCalledWith(
				workspaceScope,
				lease,
				expect.objectContaining({ status: 'completed' }),
			);
		});

		it('runs the turn without a workspace and does not release when the source gives no lease', async () => {
			const { source } = workspaceSource();
			source.acquire.mockResolvedValue(undefined);
			const { service, provider, onSettled } = setup([textChunk], undefined, source);

			await service.consume(claimFor(), user, new AbortController().signal, vi.fn());

			expect(provider.prepareTurn.mock.calls[0][0]).not.toHaveProperty('workspace');
			expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
			expect(source.release).not.toHaveBeenCalled();
		});

		it('keeps the turn result when the release fails', async () => {
			const { source } = workspaceSource();
			source.release.mockRejectedValue(new Error('sandbox gone'));
			const { service, onSettled, logger } = setup([textChunk], undefined, source);
			const send = vi.fn();

			await service.consume(claimFor(), user, new AbortController().signal, send);

			expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
			expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'done' }));
			expect(logger.warn).toHaveBeenCalledWith(
				'System agent workspace release failed',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
		});

		it('releases the lease as errored when the turn throws', async () => {
			const { source, lease } = workspaceSource();
			const { service, turnExecutionService } = setup([], undefined, source);
			const failure = new Error('stream broke');
			// eslint-disable-next-line require-yield
			turnExecutionService.execute.mockImplementation(async function* () {
				throw failure;
			});

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toThrow('stream broke');
			expect(source.release).toHaveBeenCalledWith(
				workspaceScope,
				lease,
				expect.objectContaining({ status: 'errored', error: failure }),
			);
		});

		it('releases the lease when the provider cannot prepare the turn', async () => {
			const { source, lease } = workspaceSource();
			const { service, provider, turnExecutionService } = setup([], undefined, source);
			const failure = new Error('no model');
			provider.prepareTurn.mockRejectedValue(failure);

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toThrow('no model');
			expect(source.release).toHaveBeenCalledWith(workspaceScope, lease, {
				status: 'errored',
				error: failure,
			});
			expect(turnExecutionService.execute).not.toHaveBeenCalled();
		});

		it('stops the turn setup and releases the lease as cancelled after a stop during the acquisition', async () => {
			const { source, lease } = workspaceSource();
			const claimController = new AbortController();
			source.acquire.mockImplementation(async () => {
				claimController.abort();
				return lease;
			});
			const { service, provider, turnExecutionService } = setup([], undefined, source);
			const failure = new Error('setup stopped');
			provider.prepareTurn.mockImplementation(async (turn) => {
				expect(turn.abortSignal.aborted).toBe(true);
				throw failure;
			});

			await expect(
				service.consume(claimFor(), user, claimController.signal, vi.fn()),
			).rejects.toThrow('setup stopped');
			expect(provider.prepareTurn).toHaveBeenCalledTimes(1);
			expect(source.release).toHaveBeenCalledWith(workspaceScope, lease, {
				status: 'cancelled',
				error: failure,
			});
			expect(turnExecutionService.execute).not.toHaveBeenCalled();
		});

		it('fails the turn before it is prepared when the acquisition fails', async () => {
			const { source } = workspaceSource();
			source.acquire.mockRejectedValue(new Error('no sandbox provider'));
			const { service, provider } = setup([], undefined, source);

			await expect(
				service.consume(claimFor(), user, new AbortController().signal, vi.fn()),
			).rejects.toThrow('no sandbox provider');
			expect(provider.prepareTurn).not.toHaveBeenCalled();
			expect(source.release).not.toHaveBeenCalled();
		});

		it('destroys the workspace of a deleted thread', async () => {
			const { source } = workspaceSource();
			const { service, executionService } = setup([], undefined, source);
			executionService.deleteThread.mockResolvedValue(true);

			await service.deleteThread(AGENT_ID, user, 'thread-1');

			expect(source.destroy).toHaveBeenCalledWith({
				agentId: AGENT_ID,
				threadId: 'thread-1',
				userId: 'user-1',
			});
			expect(executionService.deleteThread.mock.invocationCallOrder[0]).toBeLessThan(
				source.destroy.mock.invocationCallOrder[0],
			);
		});

		it('keeps a busy thread and its workspace', async () => {
			const { source } = workspaceSource();
			const { service, executionService } = setup([], undefined, source);
			executionService.deleteThread.mockRejectedValue(
				new ConflictError('The session has active work and cannot be deleted'),
			);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).rejects.toThrow(ConflictError);
			expect(source.destroy).not.toHaveBeenCalled();
		});

		it('does not destroy a workspace when the thread was not deleted', async () => {
			const { source } = workspaceSource();
			const { service, executionService } = setup([], undefined, source);
			executionService.deleteThread.mockResolvedValue(false);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).rejects.toThrow(NotFoundError);
			expect(source.destroy).not.toHaveBeenCalled();
		});

		it('keeps a thread deletion when the destroy fails', async () => {
			const { source } = workspaceSource();
			source.destroy.mockRejectedValue(new Error('sandbox api down'));
			const { service, executionService, logger } = setup([], undefined, source);
			executionService.deleteThread.mockResolvedValue(true);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'System agent workspace destroy failed',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
		});

		it('destroys a workspace for a host that deletes the thread on its own path', async () => {
			const { source } = workspaceSource();
			const { service } = setup([], undefined, source);

			await service.destroyThreadWorkspace(AGENT_ID, 'thread-2');

			expect(source.destroy).toHaveBeenCalledWith({ agentId: AGENT_ID, threadId: 'thread-2' });
		});

		it('does nothing for an agent id without a registered provider', async () => {
			const { source } = workspaceSource();
			const { service } = setup([], undefined, source);

			await expect(
				service.destroyThreadWorkspace('unknown-agent', 'thread-1', 'user-1'),
			).resolves.toBeUndefined();
			expect(source.destroy).not.toHaveBeenCalled();
		});
	});

	describe('assertCanUse', () => {
		it('throws NotFoundError for an agent id without a registered provider', async () => {
			const { service } = setup();

			await expect(service.assertCanUse('unknown-agent', user, 'project-1')).rejects.toThrow(
				NotFoundError,
			);
		});
	});
	describe('hidden turns', () => {
		it('runs a hidden queued message like any other system turn', async () => {
			const { service, provider, prepared, turnExecutionService } = setup([textChunk]);
			const backgroundJobSignal = {
				tasks: [{ id: 'job-1', title: 'Read page title', kind: 'subagent', status: 'completed' }],
			} satisfies AgentBackgroundJobSignal;
			const claim = claimFor({ followUp: true });
			claim.payload = {
				kind: 'system',
				message: 'Build me a workflow',
				resourceId: 'system-chat:user-1',
				options: { followUp: true },
				hidden: true,
				backgroundJobSignal,
			};

			await service.consume(claim, user, new AbortController().signal, vi.fn());

			expect(provider.prepareTurn).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'start', options: { followUp: true } }),
			);
			expect(prepared[0]).toMatchObject({ type: 'start', input: 'model input' });
			// The recorder turns the signal into the step that the chat shows.
			expect(turnExecutionService.execute).toHaveBeenCalledWith(
				expect.objectContaining({ backgroundJobSignal }),
			);
		});
	});

	describe('steerIntoRunningTurn', () => {
		it('steers a queued system message into the running turn', async () => {
			const { service, executionRepository, messageQueue } = setup();
			executionRepository.findSteerable.mockResolvedValue({ id: 'exec-1' } as never);

			expect(await service.steerIntoRunningTurn(thread, user, '7')).toBe(true);
			expect(messageQueue.steer).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: AGENT_ID,
				threadId: 'thread-1',
				userId: 'user-1',
				queueId: '7',
				executionId: 'exec-1',
				kind: 'system',
			});
		});

		it('leaves the message queued when no turn accepts steering', async () => {
			const { service, executionRepository, messageQueue } = setup();
			executionRepository.findSteerable.mockResolvedValue(null);

			expect(await service.steerIntoRunningTurn(thread, user, '7')).toBe(false);
			expect(messageQueue.steer).not.toHaveBeenCalled();
		});

		it('leaves the message queued when the queue refuses the steer', async () => {
			const { service, executionRepository, messageQueue } = setup();
			executionRepository.findSteerable.mockResolvedValue({ id: 'exec-1' } as never);
			messageQueue.steer.mockRejectedValue(new Error('This message is no longer available'));

			expect(await service.steerIntoRunningTurn(thread, user, '7')).toBe(false);
		});
	});

	describe('cancel', () => {
		it('requests a cancel of the latest execution of an owned thread', async () => {
			const { service, executionRepository, chatExecutionService } = setup();
			executionRepository.findLatestByThreadId.mockResolvedValue({ id: 'exec-2' } as never);
			chatExecutionService.requestCancel.mockResolvedValue(true);

			expect(await service.cancel(AGENT_ID, user, 'thread-1')).toBe(true);
			expect(chatExecutionService.requestCancel).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: AGENT_ID,
				threadId: 'thread-1',
				executionId: 'exec-2',
				userId: 'user-1',
				surface: 'system',
				// Background jobs of the thread keep running.
				scope: 'foreground',
			});
		});

		it('cancels a turn of a user who can no longer use the working project', async () => {
			const { service, provider, executionRepository, chatExecutionService } = setup();
			vi.mocked(userHasScopes).mockResolvedValue(false);
			provider.authorize.mockResolvedValue(false);
			executionRepository.findLatestByThreadId.mockResolvedValue({ id: 'exec-2' } as never);
			chatExecutionService.requestCancel.mockResolvedValue(true);

			expect(await service.cancel(AGENT_ID, user, 'thread-1')).toBe(true);
			expect(chatExecutionService.requestCancel).toHaveBeenCalled();
		});

		it('returns false for a thread without executions', async () => {
			const { service, executionRepository, chatExecutionService } = setup();
			executionRepository.findLatestByThreadId.mockResolvedValue(null);

			expect(await service.cancel(AGENT_ID, user, 'thread-1')).toBe(false);
			expect(chatExecutionService.requestCancel).not.toHaveBeenCalled();
		});

		it('refuses a thread the user does not own', async () => {
			const { service, threadRepository, chatExecutionService } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);

			await expect(service.cancel(AGENT_ID, user, 'thread-1')).rejects.toThrow(NotFoundError);
			expect(chatExecutionService.requestCancel).not.toHaveBeenCalled();
		});
	});

	describe('stopThreadsOfUser', () => {
		it.each(['thread-1', 'child-1'])(
			'stops the root when %s runs and keeps every session',
			async (runningId) => {
				const {
					service,
					threadRepository,
					executionRepository,
					messageQueue,
					chatExecutionService,
					executionService,
				} = setup();
				threadRepository.findOwnedSystemAgentSessions.mockResolvedValue([
					{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
				]);
				threadRepository.findByParentThreadId.mockImplementation(async (parentId) =>
					parentId === 'thread-1'
						? [
								mock<AgentExecutionThread>({
									id: 'child-1',
									agentId: 'child-agent',
									projectId: 'project-1',
								}),
							]
						: [],
				);
				messageQueue.prepareSessionStop.mockImplementation(async (id) => ({
					executionIds: id === runningId ? ['exec-1'] : [],
					queueIds: [],
					attachmentIds: [],
				}));
				executionRepository.findLatestByThreadId.mockImplementation(async (id) =>
					id === 'thread-1' ? mock({ id: 'exec-1' }) : mock({ id: 'child-exec-9' }),
				);

				await service.stopThreadsOfUser('user-1');

				expect(chatExecutionService.requestCancel).toHaveBeenCalledExactlyOnceWith({
					projectId: 'project-1',
					agentId: AGENT_ID,
					threadId: 'thread-1',
					executionId: 'exec-1',
					userId: 'user-1',
					surface: 'system',
				});
				expect(executionService.deleteThread).not.toHaveBeenCalled();
			},
		);

		it('still cancels the root when a descendant disappears during cleanup', async () => {
			const { service, threadRepository, messageQueue, executionRepository, chatExecutionService } =
				setup();
			threadRepository.findOwnedSystemAgentSessions.mockResolvedValue([
				{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
			]);
			threadRepository.findByParentThreadId.mockImplementation(async (id) =>
				id === 'thread-1'
					? [
							mock<AgentExecutionThread>({
								id: 'child-1',
								agentId: 'child-agent',
								projectId: 'project-1',
							}),
						]
					: [],
			);
			messageQueue.prepareSessionStop
				.mockResolvedValueOnce({ executionIds: ['exec-1'], queueIds: [], attachmentIds: [] })
				.mockRejectedValueOnce(new NotFoundError('Session not found'));
			executionRepository.findLatestByThreadId.mockResolvedValue(mock({ id: 'exec-1' }));

			await service.stopThreadsOfUser('user-1');

			expect(messageQueue.prepareSessionStop).toHaveBeenCalledWith('child-1', {
				preserveInput: true,
			});
			expect(chatExecutionService.requestCancel).toHaveBeenCalledWith(
				expect.objectContaining({ threadId: 'thread-1', executionId: 'exec-1' }),
			);
		});

		it('keeps idle sessions without requesting cancellation', async () => {
			const { service, threadRepository, messageQueue, chatExecutionService, executionService } =
				setup();
			threadRepository.findOwnedSystemAgentSessions.mockResolvedValue([
				{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
			]);
			threadRepository.findByParentThreadId.mockResolvedValue([]);
			messageQueue.prepareSessionStop.mockResolvedValue({
				executionIds: [],
				queueIds: ['pending-1'],
				attachmentIds: [],
			});

			await service.stopThreadsOfUser('user-1');

			expect(messageQueue.prepareSessionStop).toHaveBeenCalledWith('thread-1', {
				preserveInput: true,
			});
			expect(chatExecutionService.requestCancel).not.toHaveBeenCalled();
			expect(executionService.deleteThread).not.toHaveBeenCalled();
		});

		it('logs a lookup failure without preventing memory cleanup', async () => {
			const { service, threadRepository, logger } = setup();
			threadRepository.findOwnedSystemAgentSessions.mockRejectedValue(
				new Error('database unavailable'),
			);

			await expect(service.stopThreadsOfUser('user-1')).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to find the system agent sessions of a deleted user',
				expect.objectContaining({ userId: 'user-1' }),
			);
		});
		it('continues to the next session when stopping the first session fails', async () => {
			const {
				service,
				threadRepository,
				messageQueue,
				executionRepository,
				chatExecutionService,
				logger,
			} = setup();
			threadRepository.findOwnedSystemAgentSessions.mockResolvedValue([
				{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
				{ id: 'thread-2', agentId: AGENT_ID, projectId: 'project-2' },
			]);
			threadRepository.findByParentThreadId.mockResolvedValue([]);
			messageQueue.prepareSessionStop
				.mockRejectedValueOnce(new Error('database unavailable'))
				.mockResolvedValueOnce({ executionIds: ['exec-2'], queueIds: [], attachmentIds: [] });
			executionRepository.findLatestByThreadId.mockResolvedValue(mock({ id: 'exec-2' }));

			await service.stopThreadsOfUser('user-1');

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to stop a system agent session on account deletion',
				expect.objectContaining({ threadId: 'thread-1', userId: 'user-1' }),
			);
			expect(chatExecutionService.requestCancel).toHaveBeenCalledWith(
				expect.objectContaining({
					threadId: 'thread-2',
					executionId: 'exec-2',
					projectId: 'project-2',
				}),
			);
		});
	});

	describe('user stops', () => {
		const stopScope = { agentId: AGENT_ID, threadId: 'thread-1', userId: 'user-1' };

		it('reads no suspended run when the thread state cannot be read, so the stop goes on', async () => {
			const { service } = setup();
			vi.spyOn(AgentConversationStateService.prototype, 'inspect').mockRejectedValueOnce(
				new Error('Database is down'),
			);

			await expect(
				service.findSuspendedHostMetadata(AGENT_ID, 'thread-1'),
			).resolves.toBeUndefined();
		});

		it('reports a stop to the provider', async () => {
			const { service, provider } = setup();
			const onUserStoppedTurn = vi.fn();
			Object.assign(provider, { onUserStoppedTurn });

			await service.reportUserStoppedTurn(stopScope);

			expect(onUserStoppedTurn).toHaveBeenCalledWith(stopScope);
		});

		it('logs a failing stop callback', async () => {
			const { service, provider, logger } = setup();
			Object.assign(provider, {
				onUserStoppedTurn: vi.fn(() => {
					throw new Error('telemetry down');
				}),
			});

			await expect(service.reportUserStoppedTurn(stopScope)).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'System agent stop callback failed',
				expect.objectContaining({ threadId: 'thread-1', error: 'telemetry down' }),
			);
		});

		it('ignores a provider without a stop callback', async () => {
			const { service } = setup();

			await expect(service.reportUserStoppedTurn(stopScope)).resolves.toBeUndefined();
		});

		it('reads the thread of a run that the user owns', async () => {
			const { service, checkpointStorage } = setup();
			checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: {
					persistence: { threadId: 'thread-1', resourceId: systemChatMemoryResourceId('user-1') },
				} as SerializableAgentState,
			});

			await expect(service.findThreadIdOfRun(AGENT_ID, user, 'run-1')).resolves.toBe('thread-1');
			expect(checkpointStorage.getStatus).toHaveBeenCalledWith('run-1', AGENT_ID);
		});

		it('does not read the thread of a run of another user', async () => {
			const { service, checkpointStorage } = setup();
			checkpointStorage.getStatus.mockResolvedValue({
				status: 'active',
				checkpoint: {
					persistence: { threadId: 'thread-1', resourceId: systemChatMemoryResourceId('user-2') },
				} as SerializableAgentState,
			});

			await expect(service.findThreadIdOfRun(AGENT_ID, user, 'run-1')).resolves.toBeUndefined();
		});

		it('returns no thread for an unknown run', async () => {
			const { service, checkpointStorage } = setup();
			checkpointStorage.getStatus.mockResolvedValue({ status: 'not-found' });

			await expect(service.findThreadIdOfRun(AGENT_ID, user, 'run-1')).resolves.toBeUndefined();
		});
	});

	describe('onBeforeThreadDeletion', () => {
		function setupWithHook() {
			const context = setup();
			const afterDeletion = vi.fn(async () => {});
			const onBeforeThreadDeletion = vi.fn(async () => afterDeletion);
			Object.assign(context.provider, { onBeforeThreadDeletion });
			return { ...context, afterDeletion, onBeforeThreadDeletion };
		}

		it('lets the provider read the thread before the deletion and clean up after it', async () => {
			const { service, executionService, agentMemory, afterDeletion, onBeforeThreadDeletion } =
				setupWithHook();
			executionService.deleteThread.mockResolvedValue(true);

			await service.deleteThread(AGENT_ID, user, 'thread-1');

			expect(onBeforeThreadDeletion).toHaveBeenCalledWith({
				agentId: AGENT_ID,
				threadId: 'thread-1',
				projectId: 'project-1',
				userId: 'user-1',
				memory: agentMemory,
			});
			expect(onBeforeThreadDeletion.mock.invocationCallOrder[0]).toBeLessThan(
				executionService.deleteThread.mock.invocationCallOrder[0],
			);
			expect(executionService.deleteThread.mock.invocationCallOrder[0]).toBeLessThan(
				afterDeletion.mock.invocationCallOrder[0],
			);
		});

		it('skips the cleanup when the thread is busy', async () => {
			const { service, executionService, afterDeletion } = setupWithHook();
			executionService.deleteThread.mockRejectedValue(
				new ConflictError('The session has active work and cannot be deleted'),
			);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).rejects.toThrow(ConflictError);
			expect(afterDeletion).not.toHaveBeenCalled();
		});

		it('deletes the thread when the provider fails to prepare', async () => {
			const { service, executionService, onBeforeThreadDeletion, logger } = setupWithHook();
			onBeforeThreadDeletion.mockRejectedValue(new Error('memory down'));
			executionService.deleteThread.mockResolvedValue(true);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).resolves.toBeUndefined();
			expect(executionService.deleteThread).toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'System agent preparation for thread deletion failed',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
		});

		it('keeps the deletion when the cleanup fails', async () => {
			const { service, executionService, afterDeletion, logger } = setupWithHook();
			afterDeletion.mockRejectedValue(new Error('archive failed'));
			executionService.deleteThread.mockResolvedValue(true);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'System agent cleanup after thread deletion failed',
				expect.objectContaining({ threadId: 'thread-1' }),
			);
		});

		it('cleans up the threads that account cleanup deletes', async () => {
			const { service, threadRepository, executionService, afterDeletion, onBeforeThreadDeletion } =
				setupWithHook();
			threadRepository.findPrivateSystemAgentSessionsForDeletion.mockResolvedValue([
				{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
			]);
			executionService.deleteThread.mockResolvedValue(true);

			await service.deleteThreadsOfUser('user-1');

			expect(onBeforeThreadDeletion).toHaveBeenCalledWith(
				expect.objectContaining({ threadId: 'thread-1', userId: 'user-1' }),
			);
			expect(afterDeletion).toHaveBeenCalledTimes(1);
		});
	});

	describe('thread callbacks', () => {
		function setupWithCallbacks() {
			const context = setup();
			const onThreadCreated = vi.fn();
			const onThreadDeleted = vi.fn();
			Object.assign(context.provider, { onThreadCreated, onThreadDeleted });
			context.txRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
			return { ...context, onThreadCreated, onThreadDeleted };
		}

		it('tells the provider about a new thread after it is stored', async () => {
			const { service, threadRepository, onThreadCreated } = setupWithCallbacks();
			threadRepository.findOwnedById.mockResolvedValue(null);
			threadRepository.findOrCreate.mockResolvedValue({
				thread: { ...thread, id: 'thread-new' },
				created: true,
			} as never);

			await service.createThread({ agentId: AGENT_ID, user, projectId: 'project-1' });

			expect(onThreadCreated).toHaveBeenCalledWith({
				user,
				thread: expect.objectContaining({ id: 'thread-new' }),
			});
		});

		it('does not report a thread that already existed', async () => {
			const { service, threadRepository, onThreadCreated } = setupWithCallbacks();
			threadRepository.findOwnedById.mockResolvedValue(null);
			threadRepository.findOrCreate.mockResolvedValue({ thread, created: false } as never);

			await service.createThread({ agentId: AGENT_ID, user, projectId: 'project-1' });

			expect(onThreadCreated).not.toHaveBeenCalled();
		});

		it('tells the provider about a deleted thread after the deletion', async () => {
			const { service, executionService, onThreadDeleted } = setupWithCallbacks();
			executionService.deleteThread.mockResolvedValue(true);

			await service.deleteThread(AGENT_ID, user, 'thread-1');

			expect(onThreadDeleted).toHaveBeenCalledWith({
				user,
				thread: expect.objectContaining({ id: 'thread-1' }),
			});
		});

		it('does not report a deletion that failed', async () => {
			const { service, executionService, onThreadDeleted } = setupWithCallbacks();
			executionService.deleteThread.mockRejectedValue(
				new ConflictError('The session has active work and cannot be deleted'),
			);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).rejects.toThrow(ConflictError);
			expect(onThreadDeleted).not.toHaveBeenCalled();
		});

		it('keeps the deletion when the callback fails', async () => {
			const { service, executionService, onThreadDeleted, logger } = setupWithCallbacks();
			onThreadDeleted.mockImplementation(() => {
				throw new Error('relay down');
			});
			executionService.deleteThread.mockResolvedValue(true);

			await expect(service.deleteThread(AGENT_ID, user, 'thread-1')).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'System agent thread callback failed',
				expect.objectContaining({ threadId: 'thread-1', hook: 'onThreadDeleted' }),
			);
		});
	});

	describe('deleteThreadsOfUser', () => {
		it('removes all private system chats without requiring a registered provider', async () => {
			const destroy = vi.fn(async () => {});
			const { service, threadRepository, executionService } = setup([], undefined, {
				acquire: async () => undefined,
				destroy,
			});
			threadRepository.findPrivateSystemAgentSessionsForDeletion.mockResolvedValue([
				{ id: 'child-1', agentId: 'unregistered-agent', projectId: 'project-1' },
				{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
			]);
			executionService.deleteThread.mockResolvedValue(true);
			await service.deleteThreadsOfUser('user-1');
			expect(threadRepository.findPrivateSystemAgentSessionsForDeletion).toHaveBeenCalledWith(
				'user-1',
			);
			expect(executionService.deleteThread.mock.calls).toEqual([
				['project-1', 'unregistered-agent', 'child-1', 'user-1'],
				['project-1', AGENT_ID, 'thread-1', 'user-1'],
			]);
			expect(destroy).toHaveBeenCalledExactlyOnceWith({
				agentId: AGENT_ID,
				threadId: 'thread-1',
				userId: 'user-1',
			});
		});

		it('cleans the workspace when another request has already removed the session', async () => {
			const destroy = vi.fn(async () => {});
			const { service, threadRepository, executionService } = setup([], undefined, {
				acquire: async () => undefined,
				destroy,
			});
			threadRepository.findPrivateSystemAgentSessionsForDeletion.mockResolvedValue([
				{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
			]);
			executionService.deleteThread.mockResolvedValue(false);
			executionService.findThreadById.mockResolvedValue(null);
			await service.deleteThreadsOfUser('user-1');
			expect(destroy).toHaveBeenCalledExactlyOnceWith({
				agentId: AGENT_ID,
				threadId: 'thread-1',
				userId: 'user-1',
			});
		});

		it('waits for a stopped turn to finish before deleting its session', async () => {
			vi.useFakeTimers();
			try {
				const { service, threadRepository, executionService } = setup();
				threadRepository.findPrivateSystemAgentSessionsForDeletion.mockResolvedValue([
					{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
				]);
				executionService.deleteThread
					.mockRejectedValueOnce(new ConflictError('Session has active work'))
					.mockResolvedValueOnce(true);
				const deletion = service.deleteThreadsOfUser('user-1');
				await vi.runAllTimersAsync();
				await deletion;
				expect(executionService.deleteThread).toHaveBeenCalledTimes(2);
			} finally {
				vi.useRealTimers();
			}
		});

		it('fails account cleanup if a session still has active work after all retries', async () => {
			vi.useFakeTimers();
			try {
				const { service, threadRepository, executionService } = setup();
				threadRepository.findPrivateSystemAgentSessionsForDeletion.mockResolvedValue([
					{ id: 'thread-1', agentId: AGENT_ID, projectId: 'project-1' },
				]);
				executionService.deleteThread.mockRejectedValue(
					new ConflictError('Session has active work'),
				);
				const deletion = expect(service.deleteThreadsOfUser('user-1')).rejects.toThrow(
					ConflictError,
				);
				await vi.runAllTimersAsync();
				await deletion;
				expect(executionService.deleteThread).toHaveBeenCalledTimes(5);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('threads', () => {
		it('deletes an owned thread through the Agents execution service', async () => {
			const { service, executionService } = setup();
			executionService.deleteThread.mockResolvedValue(true);

			await service.deleteThread(AGENT_ID, user, 'thread-1');

			expect(executionService.deleteThread).toHaveBeenCalledWith(
				'project-1',
				AGENT_ID,
				'thread-1',
				'user-1',
			);
		});

		it('refuses to move a thread into a project the user cannot use', async () => {
			const { service, provider, threadRepository } = setup();
			provider.authorize.mockImplementation(
				async (_user: User, projectId: string) => projectId === 'project-1',
			);

			await expect(
				service.updateThread(AGENT_ID, user, 'thread-1', { projectId: 'project-2' }),
			).rejects.toThrow(NotFoundError);
			expect(threadRepository.moveOwned).not.toHaveBeenCalled();
		});

		it.each(['running', 'suspended', 'queued'] as const)(
			'refuses to move a thread with a %s turn, checked under the thread lock',
			async (state) => {
				const {
					service,
					threadRepository,
					txRunner,
					executionRepository,
					checkpointStorage,
					messageQueue,
				} = setup();
				const ctx = {};
				txRunner.run.mockImplementation(async (_ctx, fn) => await fn(ctx));
				threadRepository.lockById.mockResolvedValue({ ...thread });
				executionRepository.existsRunningByThread.mockResolvedValue(state === 'running');
				checkpointStorage.findSuspendedForThread.mockResolvedValue(
					state === 'suspended' ? (suspendedCheckpoint() as never) : null,
				);
				messageQueue.hasQueuedMessages.mockResolvedValue(state === 'queued');

				await expect(
					service.updateThread(AGENT_ID, user, 'thread-1', { projectId: 'project-2' }),
				).rejects.toThrow('Wait for the current turn to finish before you change the project');

				expect(threadRepository.lockById).toHaveBeenCalledWith('thread-1', ctx);
				// The status reads run in the same transaction as the lock.
				expect(executionRepository.existsRunningByThread).toHaveBeenCalledWith('thread-1', ctx);
				expect(threadRepository.moveOwned).not.toHaveBeenCalled();
			},
		);

		it('renames a thread without the lock and the status check', async () => {
			const { service, threadRepository, txRunner, executionRepository } = setup();
			txRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
			threadRepository.renameOwned.mockResolvedValue(true);

			await service.updateThread(AGENT_ID, user, 'thread-1', { title: 'Renamed' });

			expect(threadRepository.lockById).not.toHaveBeenCalled();
			expect(executionRepository.existsRunningByThread).not.toHaveBeenCalled();
		});

		it('renames and moves a thread in one transaction', async () => {
			const {
				service,
				threadRepository,
				txRunner,
				executionRepository,
				checkpointStorage,
				messageQueue,
			} = setup();
			const ctx = {};
			executionRepository.existsRunningByThread.mockResolvedValue(false);
			checkpointStorage.findSuspendedForThread.mockResolvedValue(null);
			messageQueue.hasQueuedMessages.mockResolvedValue(false);
			txRunner.run.mockImplementation(async (_ctx, fn) => await fn(ctx));
			threadRepository.lockById.mockResolvedValue({ ...thread });
			threadRepository.renameOwned.mockResolvedValue(true);
			threadRepository.moveOwned.mockResolvedValue(true);

			const updated = await service.updateThread(AGENT_ID, user, 'thread-1', {
				title: 'Renamed',
				projectId: 'project-2',
			});

			expect(threadRepository.lockById).toHaveBeenCalledWith('thread-1', ctx);
			expect(messageQueue.hasQueuedMessages).toHaveBeenCalledWith('thread-1', ctx);

			expect(threadRepository.renameOwned).toHaveBeenCalledWith(
				AGENT_ID,
				user.id,
				'thread-1',
				'Renamed',
				ctx,
			);
			expect(threadRepository.moveOwned).toHaveBeenCalledWith(
				AGENT_ID,
				user.id,
				'thread-1',
				'project-2',
				ctx,
			);
			expect(updated).toMatchObject({ title: 'Renamed', projectId: 'project-2' });
		});

		it('refuses to rename a thread that the user can no longer use', async () => {
			const { service, provider, threadRepository } = setup();
			provider.authorize.mockResolvedValue(false);

			await expect(
				service.updateThread(AGENT_ID, user, 'thread-1', { title: 'Renamed' }),
			).rejects.toThrow(NotFoundError);
			expect(threadRepository.renameOwned).not.toHaveBeenCalled();
		});

		it('refuses to rename a thread in a project that the user cannot read', async () => {
			const { service, threadRepository } = setup();
			vi.mocked(userHasScopes).mockResolvedValue(false);

			await expect(
				service.updateThread(AGENT_ID, user, 'thread-1', { title: 'Renamed' }),
			).rejects.toThrow(NotFoundError);
			expect(threadRepository.renameOwned).not.toHaveBeenCalled();
		});

		it('reports a thread that was deleted during the update as not found', async () => {
			const { service, threadRepository, txRunner } = setup();
			txRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
			threadRepository.renameOwned.mockResolvedValue(false);

			await expect(
				service.updateThread(AGENT_ID, user, 'thread-1', { title: 'Renamed' }),
			).rejects.toThrow(NotFoundError);
		});

		it('creates a private session for a new thread id', async () => {
			const { service, threadRepository, txRunner } = setup();
			const ctx = {};
			threadRepository.findOwnedById.mockResolvedValue(null);
			txRunner.run.mockImplementation(async (_ctx, fn) => await fn(ctx));
			threadRepository.findOrCreate.mockResolvedValue({
				thread: { ...thread, id: 'thread-new' },
				created: true,
			} as never);
			threadRepository.renameOwned.mockResolvedValue(true);

			const created = await service.createThread({
				agentId: AGENT_ID,
				user,
				projectId: 'project-1',
				threadId: 'thread-new',
				title: 'First chat',
			});

			expect(threadRepository.findOrCreate).toHaveBeenCalledWith(
				'thread-new',
				AGENT_ID,
				'Test Assistant',
				'project-1',
				{ accessScope: 'user', ownerId: 'user-1' },
				ctx,
			);
			expect(threadRepository.renameOwned).toHaveBeenCalledWith(
				AGENT_ID,
				'user-1',
				'thread-new',
				'First chat',
				ctx,
			);
			expect(created).toMatchObject({ id: 'thread-new', title: 'First chat' });
		});

		it('queues the first message of a new session in the created thread', async () => {
			const { service, threadRepository, txRunner } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);
			txRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
			threadRepository.findOrCreate.mockResolvedValue({
				thread: { ...thread, id: 'thread-new' },
				created: true,
			} as never);

			const input = await service.prepareChatMessage({
				agentId: AGENT_ID,
				user,
				projectId: 'project-1',
				sessionId: 'thread-new',
				message: 'Hello',
			});

			expect(input).toMatchObject({
				agentId: AGENT_ID,
				projectId: 'project-1',
				threadId: 'thread-new',
				source: 'system_chat',
				payload: { kind: 'system', userId: 'user-1', message: 'Hello' },
			});
		});

		it('checks access and looks up the session once for the first message of a new session', async () => {
			const { service, provider, threadRepository, txRunner } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);
			txRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
			threadRepository.findOrCreate.mockResolvedValue({
				thread: { ...thread, id: 'thread-new' },
				created: true,
			} as never);
			const chatTurnOptions = vi.fn(async () => ({ mode: 'build' }));
			Object.assign(provider, { chatTurnOptions });

			const input = await service.prepareChatMessage({
				agentId: AGENT_ID,
				user,
				projectId: 'project-1',
				sessionId: 'thread-new',
				message: 'Hello',
			});

			expect(provider.authorize).toHaveBeenCalledTimes(1);
			expect(userHasScopes).toHaveBeenCalledTimes(1);
			expect(threadRepository.findOwnedById).toHaveBeenCalledTimes(1);
			// The provider from the same lookup builds the turn options for the new thread.
			expect(chatTurnOptions).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ id: 'thread-new' }),
				undefined,
			);
			expect(input.payload).toMatchObject({ options: { mode: 'build' } });
		});

		it('queues a message of an existing session without a transaction', async () => {
			const { service, provider, txRunner } = setup();

			const input = await service.prepareChatMessage({
				agentId: AGENT_ID,
				user,
				sessionId: 'thread-1',
				message: 'Hello',
			});

			expect(input).toMatchObject({ projectId: 'project-1', threadId: 'thread-1' });
			expect(provider.authorize).toHaveBeenCalledTimes(1);
			expect(txRunner.run).not.toHaveBeenCalled();
		});

		it('refuses to return an existing session of the user from another project', async () => {
			const { service, threadRepository, txRunner } = setup();
			threadRepository.findOwnedById.mockResolvedValue({ ...thread, projectId: 'project-2' });

			await expect(
				service.createThread({
					agentId: AGENT_ID,
					user,
					projectId: 'project-1',
					threadId: 'thread-1',
				}),
			).rejects.toThrow(NotFoundError);
			expect(txRunner.run).not.toHaveBeenCalled();
		});

		it('returns an existing session of the user in the same project', async () => {
			const { service, threadRepository, txRunner } = setup();
			const existing = { ...thread, projectId: 'project-1' };
			threadRepository.findOwnedById.mockResolvedValue(existing);

			expect(
				await service.createThread({
					agentId: AGENT_ID,
					user,
					projectId: 'project-1',
					threadId: 'thread-1',
				}),
			).toBe(existing);
			expect(txRunner.run).not.toHaveBeenCalled();
		});

		it('looks up an existing session among the top-level sessions of the user', async () => {
			const { service, threadRepository } = setup();

			await service.createThread({
				agentId: AGENT_ID,
				user,
				projectId: 'project-1',
				threadId: 'thread-1',
			});

			expect(threadRepository.findOwnedById).toHaveBeenCalledWith(AGENT_ID, 'user-1', 'thread-1');
		});

		it('refuses to create a session with the id of a thread of another user', async () => {
			const { service, threadRepository, txRunner } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);
			txRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
			threadRepository.findOrCreate.mockRejectedValue(new UserError('Session not found'));

			await expect(
				service.createThread({
					agentId: AGENT_ID,
					user,
					projectId: 'project-1',
					threadId: 'thread-1',
				}),
			).rejects.toThrow(NotFoundError);
		});

		it('refuses to return a child thread of the user as a session', async () => {
			const { service, threadRepository, txRunner } = setup();
			threadRepository.findOwnedById.mockResolvedValue(null);
			txRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
			threadRepository.findOrCreate.mockResolvedValue({
				thread: { ...thread, parentThreadId: 'thread-parent' },
				created: false,
			} as never);

			await expect(
				service.createThread({
					agentId: AGENT_ID,
					user,
					projectId: 'project-1',
					threadId: 'thread-1',
					title: 'Renamed',
				}),
			).rejects.toThrow(NotFoundError);
			expect(threadRepository.renameOwned).not.toHaveBeenCalled();
		});
	});
});
