import type { AgentTraceCollectionService } from '../agent-trace-collection.service';
import type { Mocked } from 'vitest';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { AgentsConfig } from '@n8n/config';
import type { TransactionRunner } from '@n8n/db';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';
import type { AgentProjectDeletionRepository } from '../repositories/agent-project-deletion.repository';
import type { ErrorReporter, StorageConfig } from 'n8n-core';

import type { AgentAttentionFlagRepository } from '../repositories/agent-attention-flag.repository';
import type { AgentChatAttachmentService } from '../agent-chat-attachment.service';
import type { AgentExecutionMetrics } from '../agent-execution-metrics';
import {
	AgentExecutionService,
	INTERRUPTED_EXECUTION_ERROR,
	toSessionStatus,
	type RecordMessageParams,
} from '../agent-execution.service';
import { AgentExecutionInterruptedError } from '../agent-execution-interrupted.error';
import { AgentInstanceShuttingDownError } from '../agent-instance-shutting-down.error';
import {
	AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS,
	AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS,
	AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS,
	AGENT_EXECUTION_LIVENESS_GRACE_MS,
	AGENT_EXECUTION_OWNER_GONE_GRACE_MS,
} from '../agent-execution-liveness';
import type { AgentWakeupTimer } from '../entities/agent-wakeup-timer.entity';
import type { AgentWakeupTimerRepository } from '../repositories/agent-wakeup-timer.repository';
import { AgentWakeupTimerService } from '../scheduling/agent-wakeup-timer.service';
import { SESSION_STOPPED_REASON } from '../agent-session-stop-reason';
import type { AgentExecutionUpdateBroadcaster } from '../agent-execution-update-broadcaster';
import type { AgentGoalBasedTelemetryService } from '../agent-goal-based-telemetry.service';
import type { AgentUsageTelemetryService } from '../agent-usage-telemetry.service';
import type {
	AgentExecutionThread,
	AgentThreadAccess,
} from '../entities/agent-execution-thread.entity';
import type { AgentExecution } from '../entities/agent-execution.entity';
import { AgentMessageEntity } from '../entities/agent-message.entity';
import type { MessageRecord, TimelineEvent } from '../execution-recorder';
import type { AgentExecutionLogStore } from '../execution-log/agent-execution-log-store';
import type { IntegrationMessageContextService } from '../integrations/integration-message-context.service';
import type { N8NCheckpointStorage } from '../integrations/n8n-checkpoint-storage';
import type { N8nMemory } from '../integrations/n8n-memory';
import type { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import type { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import type { AgentMessageRepository } from '../repositories/agent-message.repository';
import type { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import { MARK_SESSION_FAILED_TOOL_NAME } from '../tools/built-in-tool-names';
import { MAX_ITERATIONS_STOPPED_MESSAGE } from '../utils/fatal-session-outcome';
import { SystemAgentRegistry } from '../system-agents/system-agent-registry';
import type { SystemAgentProvider } from '../system-agents/system-agent.types';
import type { EventService } from '@n8n/backend-services';
import { AgentQueueMetrics } from '../queue/agent-queue-metrics';
import type { AgentErrorWorkflowService } from '../agent-error-workflow.service';
import { runAsAgentTurnJob } from '../queue/agent-turn-job-context';
import { testCluster } from './test-utils/cluster';

const previewAccess = { accessScope: 'user' as const, ownerId: 'user-1' };

type N8nMemoryImplementation = ReturnType<N8nMemory['getImplementation']>;

function makeThread(overrides: Partial<AgentExecutionThread> = {}): AgentExecutionThread {
	return {
		id: 'thread-1',
		agentId: 'agent-1',
		agentName: 'Agent',
		projectId: 'project-1',
		...previewAccess,
		title: null,
		emoji: null,
		parentThreadId: null,
		parentAgentId: null,
		taskId: null,
		sessionNumber: 1,
		totalPromptTokens: 0,
		totalCompletionTokens: 0,
		totalCost: 0,
		totalDuration: 0,
		createdAt: new Date('2026-05-07T10:00:00Z'),
		updatedAt: new Date('2026-05-07T10:00:00Z'),
		...overrides,
	} as AgentExecutionThread;
}

function makeThreadWithAgent(
	overrides: Partial<AgentExecutionThread> = {},
	schemaOverrides: Record<string, unknown> = {},
): AgentExecutionThread {
	return makeThread({
		id: 'thread-1',
		title: 'Refund status',
		updatedAt: new Date('2025-01-02T00:00:00Z'),
		agent: {
			id: 'agent-1',
			name: 'Support',
			projectId: 'project-1',
			activeVersion: {
				schema: { name: 'Support', model: 'm', instructions: 'i', ...schemaOverrides },
			},
		},
		...overrides,
	} as never);
}

function makeMessageRecord(overrides: Partial<MessageRecord> = {}): MessageRecord {
	return {
		assistantResponse: 'Done',
		model: null,
		finishReason: 'stop',
		usage: null,
		totalCost: null,
		cacheReadTokens: null,
		cacheWriteTokens: null,
		timeline: [],
		startTime: 0,
		duration: 1,
		error: null,
		guardrailCode: null,
		...overrides,
	};
}

const projectDeletion = mock<AgentProjectDeletionRepository>();
const executionMetrics = mock<AgentExecutionMetrics>();
const traceCollection = mock<AgentTraceCollectionService>();
const eventService = mock<EventService>();
const agentsConfig = { turnTimeoutSeconds: 0 } as AgentsConfig;
projectDeletion.withWritableProject.mockImplementation(
	async (_projectId, write, ctx = {}) => await write(ctx),
);

describe('AgentExecutionService', () => {
	let service: AgentExecutionService;
	let agentExecutionRepository: Mocked<AgentExecutionRepository>;
	let agentExecutionThreadRepository: Mocked<AgentExecutionThreadRepository>;
	let n8nMemory: Mocked<N8nMemory>;
	let memoryBackend: Mocked<N8nMemoryImplementation>;
	let telemetry: Mocked<AgentUsageTelemetryService>;
	let goalBasedTelemetry: Mocked<AgentGoalBasedTelemetryService>;
	let agentExecutionLogStore: Mocked<AgentExecutionLogStore>;
	let storageConfig: Mocked<StorageConfig>;
	let errorReporter: Mocked<ErrorReporter>;
	let agentChatAttachmentService: Mocked<AgentChatAttachmentService>;
	const checkpointStorage = mock<N8NCheckpointStorage>();
	let executionUpdateBroadcaster: Mocked<AgentExecutionUpdateBroadcaster>;
	let integrationMessageContext: Mocked<IntegrationMessageContextService>;
	const txRunner = mock<TransactionRunner>();
	const queueRepository = mock<AgentMessageQueueRepository>();
	const messageRepository = mock<AgentMessageRepository>();
	const attentionFlags = mock<AgentAttentionFlagRepository>();
	const agentErrorWorkflowService = mock<AgentErrorWorkflowService>();
	let systemAgentRegistry: SystemAgentRegistry;

	beforeEach(() => {
		vi.clearAllMocks();
		systemAgentRegistry = new SystemAgentRegistry();
		messageRepository.createInput.mockResolvedValue(mock<AgentMessageEntity>({ id: 'message-1' }));
		messageRepository.findExecutionInputs.mockResolvedValue(new Map());
		messageRepository.copyExecutionInputs.mockResolvedValue([]);

		agentExecutionRepository = mock<AgentExecutionRepository>();
		agentExecutionRepository.findRunningByThread.mockResolvedValue([]);
		agentExecutionRepository.touchRunning.mockResolvedValue({ owned: true, stopRequest: null });
		queueRepository.findActive.mockResolvedValue(null);
		queueRepository.findHead.mockResolvedValue(null);
		checkpointStorage.findSuspendedForThread.mockResolvedValue(null);
		agentExecutionRepository.updateIfRunning.mockResolvedValue(true);
		agentExecutionRepository.updateTimelineIfRunning.mockResolvedValue(true);
		agentExecutionThreadRepository = mock<AgentExecutionThreadRepository>();
		agentExecutionThreadRepository.lockById.mockResolvedValue(makeThread());
		n8nMemory = mock<N8nMemory>();
		memoryBackend = mock<N8nMemoryImplementation>();
		n8nMemory.getImplementation.mockReturnValue(memoryBackend);
		telemetry = mock<AgentUsageTelemetryService>();
		goalBasedTelemetry = mock<AgentGoalBasedTelemetryService>();
		agentExecutionLogStore = mock<AgentExecutionLogStore>();
		storageConfig = mock<StorageConfig>({ modeTag: 'db' });
		errorReporter = mock<ErrorReporter>();
		agentChatAttachmentService = mock<AgentChatAttachmentService>();
		executionUpdateBroadcaster = mock<AgentExecutionUpdateBroadcaster>();
		integrationMessageContext = mock<IntegrationMessageContextService>();
		integrationMessageContext.findBoundThreadIds.mockResolvedValue([]);
		txRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));

		service = new AgentExecutionService(
			mockLogger(),
			agentExecutionRepository,
			agentExecutionThreadRepository,
			n8nMemory,
			telemetry,
			agentChatAttachmentService,
			agentExecutionLogStore,
			storageConfig,
			errorReporter,
			executionUpdateBroadcaster,
			checkpointStorage,
			txRunner,
			queueRepository,
			messageRepository,
			systemAgentRegistry,
			projectDeletion,
			attentionFlags,
			integrationMessageContext,
			executionMetrics,
			goalBasedTelemetry,
			traceCollection,
			eventService,
			testCluster({ instanceKey: 'instance-a' }),
			new AgentQueueMetrics(),
			agentsConfig,
			agentErrorWorkflowService,
		);
	});

	async function recordExecution(
		params: RecordMessageParams,
		access: AgentThreadAccess = previewAccess,
	): Promise<string> {
		const { record, ...startParams } = params;
		const { executionId } = await service.startExecutionRecording(
			{ ...startParams, access, resourceId: 'user-1' },
			new Date(record.startTime),
		);
		return await service.finalizeExecution(executionId, params);
	}

	it.each([
		['a finished run', undefined, 'stop', [['agent-run-ended', { threadId: 'thread-1' }]]],
		['a resumed run', 'resumed' as const, 'stop', [['agent-run-ended', { threadId: 'thread-1' }]]],
		// A suspended or paused run continues later, so it has not ended.
		['a suspended run', 'suspended' as const, 'tool-calls', []],
		['a paused run', undefined, 'paused', []],
	])('tells if the run of the thread ended: %s', async (_, hitlStatus, finishReason, events) => {
		agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
			thread: makeThread(),
			created: false,
		});
		agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
		agentExecutionRepository.saveInContext.mockResolvedValue({
			id: 'execution-1',
		} as AgentExecution);

		await recordExecution({
			threadId: 'thread-1',
			agentId: 'agent-1',
			agentName: 'Agent',
			projectId: 'project-1',
			userMessage: 'Run',
			record: makeMessageRecord({ finishReason }),
			hitlStatus,
		});

		expect(eventService.emit.mock.calls).toEqual(events);
	});

	it('tells that the run ended when the execution cannot be stored', async () => {
		agentExecutionRepository.updateIfRunning.mockResolvedValue(false);

		await expect(
			service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord(),
			}),
		).rejects.toThrow('no longer running');

		expect(eventService.emit).toHaveBeenCalledWith('agent-run-ended', { threadId: 'thread-1' });
	});

	it.each([
		['the sweep interrupted', true, [['agent-run-ended', { threadId: 'thread-1' }]]],
		['another process settled first', false, []],
	])('tells if a run that no process runs ended, when %s', async (_, finalized, events) => {
		agentExecutionRepository.updateIfRunning.mockResolvedValue(finalized);

		await service.finalizeInterruptedExecution(
			{
				id: 'execution-1',
				threadId: 'thread-1',
				startedAt: new Date(0),
				updatedAt: new Date(0),
				timeline: null,
				source: null,
				ownerKey: null,
			},
			{ staleBefore: new Date() },
		);

		expect(eventService.emit.mock.calls).toEqual(events);
	});

	it('broadcasts public usage fields without changing saved totals', () => {
		const context = {
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			executionId: 'execution-1',
		};
		const usage = {
			promptTokens: 10,
			completionTokens: 5,
			totalTokens: 15,
			cost: 0.01,
			inputTokenDetails: { cacheRead: 4 },
		};
		service.reportUsage(context, usage, 2300);
		expect(executionUpdateBroadcaster.notify).toHaveBeenCalledWith({
			...context,
			duration: 2300,
			usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: 0.01 },
		});
		expect(agentExecutionThreadRepository.incrementUsage).not.toHaveBeenCalled();
	});

	describe('applyGeneratedTitle', () => {
		const context = { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' };

		it('stores the title and tells the open lists', async () => {
			agentExecutionThreadRepository.setGeneratedTitle.mockResolvedValue(true);

			await service.applyGeneratedTitle(context, 'Berlin rain alert', '🌧️');

			expect(agentExecutionThreadRepository.setGeneratedTitle).toHaveBeenCalledWith(
				'thread-1',
				'Berlin rain alert',
				'🌧️',
			);
			expect(executionUpdateBroadcaster.notifyThreadTitleUpdated).toHaveBeenCalledWith({
				...context,
				title: 'Berlin rain alert',
				emoji: '🌧️',
			});
		});

		it('sends no push when the thread already has a title', async () => {
			agentExecutionThreadRepository.setGeneratedTitle.mockResolvedValue(false);

			await service.applyGeneratedTitle(context, 'Berlin rain alert', null);

			expect(executionUpdateBroadcaster.notifyThreadTitleUpdated).not.toHaveBeenCalled();
		});

		it('does not throw when the title cannot be stored', async () => {
			agentExecutionThreadRepository.setGeneratedTitle.mockRejectedValue(new Error('db down'));

			await expect(
				service.applyGeneratedTitle(context, 'Berlin rain alert', null),
			).resolves.toBeUndefined();
			expect(executionUpdateBroadcaster.notifyThreadTitleUpdated).not.toHaveBeenCalled();
		});
	});

	describe('recordSideCallUsage', () => {
		it('increments the execution cost and thread totalCost by the report cost in one transaction', async () => {
			await service.recordSideCallUsage('execution-1', 'thread-1', {
				task: 'title',
				model: 'openai/gpt-4o',
				cost: 0.00125,
				reportId: 'report-1',
			});

			expect(txRunner.run).toHaveBeenCalledTimes(1);
			// Both increments run inside the same transaction context.
			const txCtx = txRunner.run.mock.calls[0][0];
			expect(agentExecutionRepository.incrementCost).toHaveBeenCalledWith(
				'execution-1',
				0.00125,
				txCtx,
			);
			expect(agentExecutionThreadRepository.incrementUsage).toHaveBeenCalledWith(
				'thread-1',
				0,
				0,
				0.00125,
				0,
				txCtx,
			);
		});

		it('changes no totals for a report without cost', async () => {
			await service.recordSideCallUsage('execution-1', 'thread-1', {
				task: 'title',
				model: 'unknown/model',
				reportId: 'report-1',
			});

			expect(txRunner.run).not.toHaveBeenCalled();
			expect(agentExecutionRepository.incrementCost).not.toHaveBeenCalled();
			expect(agentExecutionThreadRepository.incrementUsage).not.toHaveBeenCalled();
		});

		it('claims the reportId only after the transaction commits', async () => {
			// A failed transaction must not claim the reportId, so a later
			// replay can reapply both totals atomically instead of being
			// suppressed while one total already diverged.
			agentExecutionRepository.incrementCost.mockRejectedValueOnce(new Error('db down'));
			const report = { task: 'title', model: 'openai/gpt-4o', cost: 0.001, reportId: 'retry-1' };

			await expect(
				service.recordSideCallUsage('execution-1', 'thread-1', report),
			).resolves.toBeUndefined();

			// Not claimed: the failed transaction is replayable. The replay runs
			// both increments again — `incrementCost` is retried (2 calls); the
			// first attempt threw before reaching `incrementUsage`, so it runs
			// only on the successful replay (1 call).
			await service.recordSideCallUsage('execution-1', 'thread-1', report);
			expect(agentExecutionRepository.incrementCost).toHaveBeenCalledTimes(2);
			expect(agentExecutionThreadRepository.incrementUsage).toHaveBeenCalledTimes(1);
		});

		it('re-applies a sequentially replayed reportId (no process-local dedup)', async () => {
			// The SDK calls `onSideCallUsage` once per model call with a fresh
			// `reportId`, so a sequential replay is not expected. The in-flight
			// map only coalesces concurrent deliveries; once it clears, a later
			// delivery with the same id re-applies.
			const report = { task: 'observer', model: 'openai/gpt-4o', cost: 0.0007, reportId: 'dup-1' };

			await service.recordSideCallUsage('execution-1', 'thread-1', report);
			await service.recordSideCallUsage('execution-1', 'thread-1', report);

			expect(agentExecutionRepository.incrementCost).toHaveBeenCalledTimes(2);
			expect(agentExecutionThreadRepository.incrementUsage).toHaveBeenCalledTimes(2);
		});

		it('coalesces concurrent deliveries of the same reportId onto one transaction', async () => {
			// Two deliveries of the same reportId racing past the duplicate
			// check must not double-count: the second delivery awaits the
			// in-flight attempt instead of starting its own transaction.
			let resolveIncrement!: () => void;
			agentExecutionRepository.incrementCost.mockImplementationOnce(async () => {
				await new Promise<void>((resolve) => {
					resolveIncrement = resolve;
				});
			});
			const report = {
				task: 'observer',
				model: 'openai/gpt-4o',
				cost: 0.0007,
				reportId: 'race-1',
			};

			const a = service.recordSideCallUsage('execution-1', 'thread-1', report);
			const b = service.recordSideCallUsage('execution-1', 'thread-1', report);
			// The first transaction is in flight; release it so both settle.
			resolveIncrement();
			await Promise.all([a, b]);

			expect(txRunner.run).toHaveBeenCalledTimes(1);
			expect(agentExecutionRepository.incrementCost).toHaveBeenCalledTimes(1);
			expect(agentExecutionThreadRepository.incrementUsage).toHaveBeenCalledTimes(1);
		});

		it('applies two different reportIds separately', async () => {
			await service.recordSideCallUsage('execution-1', 'thread-1', {
				task: 'title',
				model: 'openai/gpt-4o',
				cost: 0.001,
				reportId: 'report-a',
			});
			await service.recordSideCallUsage('execution-1', 'thread-1', {
				task: 'observer',
				model: 'openai/gpt-4o',
				cost: 0.002,
				reportId: 'report-b',
			});

			expect(agentExecutionRepository.incrementCost).toHaveBeenCalledTimes(2);
			expect(agentExecutionThreadRepository.incrementUsage).toHaveBeenCalledTimes(2);
		});

		it('swallows repository errors so a side-call cost failure never breaks the run', async () => {
			agentExecutionRepository.incrementCost.mockRejectedValueOnce(new Error('db down'));

			await expect(
				service.recordSideCallUsage('execution-1', 'thread-1', {
					task: 'title',
					model: 'openai/gpt-4o',
					cost: 0.001,
					reportId: 'report-err',
				}),
			).resolves.toBeUndefined();
		});

		it('drains pending side-call usage recordings before the terminal write so a crash after finalization does not lose cost', async () => {
			// `onSideCallUsage` dispatches `recordSideCallUsage` fire-and-forget
			// (`void` in `agent-turn-execution.service.ts`). Without a drain at
			// finalization, a side-call `incrementCost` still in flight when the
			// process exits after the terminal UPDATE would be lost. The terminal
			// write drains this execution's pending recordings first, so the
			// side-call cost settles before the row is finalized.
			const gate = createDeferredPromise();
			agentExecutionRepository.incrementCost.mockImplementationOnce(async () => {
				await gate.promise;
			});

			// Fire-and-forget a side call (do not await), simulating the SDK path.
			void service.recordSideCallUsage('execution-1', 'thread-1', {
				task: 'title',
				model: 'openai/gpt-4o',
				cost: 0.001,
				reportId: 'drain-1',
			});

			const record = makeMessageRecord({ totalCost: 0.05 });
			// Start finalization (do not await): it blocks on the drain, so the
			// terminal write must not have run yet.
			const finalize = service
				.finalizeExecution('execution-1', {
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record,
				})
				.catch((error: unknown) => error);

			// `recordSideCallUsage` invokes `incrementCost` synchronously (before
			// its first await), so it has already been called. Finalization blocks
			// on the drain, so the terminal write has not run yet.
			await Promise.resolve();
			expect(agentExecutionRepository.incrementCost).toHaveBeenCalledTimes(1);
			expect(agentExecutionRepository.updateIfRunning).not.toHaveBeenCalled();

			gate.resolve();
			const result = await finalize;
			expect(result).toBe('execution-1');

			// The side-call cost settled before the terminal write committed.
			expect(agentExecutionRepository.incrementCost).toHaveBeenCalledTimes(1);
			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledTimes(1);
			expect(agentExecutionRepository.incrementCost.mock.invocationCallOrder[0]).toBeLessThan(
				agentExecutionRepository.updateIfRunning.mock.invocationCallOrder[0],
			);
		});
	});

	describe('startExecutionRecording', () => {
		it('stores the signal before publishing the execution update', async () => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			const execution = mock<AgentExecution>({ id: 'execution-1' });
			agentExecutionRepository.create.mockReturnValue(execution);
			agentExecutionRepository.saveInContext.mockResolvedValue(execution);
			const initialTimeline: TimelineEvent[] = [
				{
					type: 'background-task-signal',
					timestamp: 100,
					signal: {
						tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
					},
				},
			];
			const params = {
				access: previewAccess,
				resourceId: 'user-1',
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: null,
				initialTimeline,
			};
			executionUpdateBroadcaster.notify.mockImplementation(() => {
				expect(agentExecutionRepository.saveInContext).toHaveBeenCalled();
				expect(agentExecutionRepository.create).toHaveBeenCalledWith(
					expect.objectContaining({
						timeline: initialTimeline,
						userMessage: null,
						status: 'running',
					}),
				);
			});
			const { executionId: id } = await service.startExecutionRecording(params, new Date(100));
			expect(executionUpdateBroadcaster.notify).toHaveBeenCalledOnce();
			await service.finalizeExecution(id, {
				...params,
				record: makeMessageRecord({ timeline: initialTimeline }),
			});
			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				id,
				expect.objectContaining({ timeline: initialTimeline }),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
				undefined,
			);
		});

		it('derives acceptsSteering from the explicit flag, not from previewChat', async () => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			const execution = mock<AgentExecution>({ id: 'execution-1' });
			agentExecutionRepository.create.mockReturnValue(execution);
			agentExecutionRepository.saveInContext.mockResolvedValue(execution);

			await service.startExecutionRecording(
				{
					access: previewAccess,
					resourceId: 'user-1',
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					previewChat: false,
					acceptsSteering: true,
				},
				new Date(100),
			);

			expect(agentExecutionRepository.create).toHaveBeenCalledWith(
				expect.objectContaining({ acceptsSteering: true }),
			);
		});

		it.each([
			{
				name: 'stores the parent link of a delegated run',
				executionLinks: { parentExecutionId: 'turn-1' },
				expected: { parentExecutionId: 'turn-1' },
			},
			{
				name: 'stores no parent link for a top-level turn',
				executionLinks: undefined,
				expected: { parentExecutionId: null },
			},
		])('$name', async ({ executionLinks, expected }) => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			const execution = mock<AgentExecution>({ id: 'execution-1' });
			agentExecutionRepository.create.mockReturnValue(execution);
			agentExecutionRepository.saveInContext.mockResolvedValue(execution);

			await service.startExecutionRecording(
				{
					access: previewAccess,
					resourceId: 'user-1',
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: null,
					...(executionLinks !== undefined ? { executionLinks } : {}),
				},
				new Date(100),
			);

			expect(agentExecutionRepository.create).toHaveBeenCalledWith(
				expect.objectContaining({ ...expected, cacheReadTokens: null, cacheWriteTokens: null }),
			);
		});

		it('keeps an execution alive until finalization starts', async () => {
			vi.useFakeTimers();
			const terminalWriteStarted = createDeferredPromise();
			const terminalWrite = createDeferredPromise<boolean>();
			try {
				agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
					thread: makeThread(),
					created: false,
				});
				agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
				agentExecutionRepository.saveInContext.mockResolvedValue({
					id: 'execution-1',
				} as AgentExecution);
				agentExecutionRepository.touchRunning.mockResolvedValue({ owned: true, stopRequest: null });
				agentExecutionRepository.updateIfRunning.mockImplementation(async () => {
					terminalWriteStarted.resolve();
					return await terminalWrite.promise;
				});

				const recording = service.startExecutionRecording(
					{
						access: previewAccess,
						resourceId: 'user-1',
						threadId: 'thread-1',
						agentId: 'agent-1',
						agentName: 'Agent',
						projectId: 'project-1',
						userMessage: 'Run',
					},
					new Date(),
				);
				const { executionId } = await recording;
				await vi.advanceTimersByTimeAsync(30_000);
				expect(agentExecutionRepository.touchRunning).toHaveBeenCalledWith(
					'execution-1',
					'instance-a',
				);

				expect(executionUpdateBroadcaster.notify).toHaveBeenCalledWith({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					executionId,
				});
				expect(agentExecutionRepository.create).toHaveBeenCalledWith(
					expect.objectContaining({ status: 'running' }),
				);
				expect(agentExecutionRepository.touchRunning).toHaveBeenCalledWith(
					executionId,
					'instance-a',
				);

				const finalization = service.finalizeExecution(executionId, {
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record: makeMessageRecord(),
				});
				await terminalWriteStarted.promise;
				await vi.advanceTimersByTimeAsync(30_000);
				expect(agentExecutionRepository.touchRunning).toHaveBeenCalledOnce();
				terminalWrite.resolve(true);
				await finalization;
			} finally {
				terminalWrite.resolve(true);
				vi.useRealTimers();
			}
		});
	});

	async function startSnapshotExecution(executionId = 'execution-1') {
		agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
			thread: makeThread(),
			created: false,
		});
		agentExecutionRepository.saveInContext.mockResolvedValue(
			mock<AgentExecution>({ id: executionId }),
		);
		const params = {
			access: previewAccess,
			resourceId: 'user-1',
			threadId: 'thread-1',
			agentId: 'agent-1',
			agentName: 'Agent',
			projectId: 'project-1',
			userMessage: 'Run',
		};
		await service.startExecutionRecording(params, new Date());
		executionUpdateBroadcaster.notify.mockClear();
		return params;
	}

	it('stops only the selected execution through its runtime signal', async () => {
		await startSnapshotExecution();
		const signal = service.getAbortSignal('execution-1');

		expect(service.stopExecution('other-execution')).toBe(false);
		expect(signal.aborted).toBe(false);

		expect(service.stopExecution('execution-1')).toBe(true);
		expect(signal.aborted).toBe(true);
		expect(signal.reason).toBe(SESSION_STOPPED_REASON);
		expect(agentExecutionRepository.updateIfRunning).not.toHaveBeenCalled();
	});

	it('retries failed heartbeats and aborts only after confirmed ownership loss', async () => {
		vi.useFakeTimers();
		try {
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			agentExecutionRepository.touchRunning
				.mockRejectedValueOnce(new Error('temporarily unavailable'))
				.mockResolvedValueOnce({ owned: true, stopRequest: null })
				.mockResolvedValue({ owned: false });
			await vi.advanceTimersByTimeAsync(30_000);
			expect(signal.aborted).toBe(false);

			const timeline: TimelineEvent[] = [{ type: 'text', content: 'Working', timestamp: 1 }];
			service.recordTimelineSnapshot({
				executionId: 'execution-1',
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				timeline,
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(agentExecutionRepository.updateTimelineIfRunning).toHaveBeenCalledWith(
				'execution-1',
				timeline,
			);

			await vi.advanceTimersByTimeAsync(30_000);
			expect(agentExecutionRepository.touchRunning).toHaveBeenCalledTimes(2);
			expect(signal.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(signal.aborted).toBe(true);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(agentExecutionRepository.touchRunning).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('records this process as the owner and heartbeats with its key', async () => {
		vi.useFakeTimers();
		try {
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			await startSnapshotExecution();
			expect(agentExecutionRepository.create).toHaveBeenCalledWith(
				expect.objectContaining({ ownerKey: 'instance-a', stopRequest: null }),
			);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(agentExecutionRepository.touchRunning).toHaveBeenCalledWith(
				'execution-1',
				'instance-a',
			);
		} finally {
			vi.useRealTimers();
		}
	});

	describe('fail closed', () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());

		it('aborts the turn at the failure limit, before the sweeper may settle its row', async () => {
			// The row was written when the turn started. No heartbeat reaches the database after that.
			const lastWrite = Date.now();
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			agentExecutionRepository.touchRunning.mockRejectedValue(new Error('database down'));

			await vi.advanceTimersByTimeAsync(AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS - 1);
			expect(signal.aborted).toBe(false);

			await vi.advanceTimersByTimeAsync(1);
			expect(signal.aborted).toBe(true);
			expect(String(signal.reason)).toContain('could not reach the database');
			// No sweeper grace has passed yet, so no other process can have settled the row.
			const rowAge = Date.now() - lastWrite;
			expect(rowAge).toBeLessThan(AGENT_EXECUTION_LIVENESS_GRACE_MS);
			expect(rowAge).toBeLessThan(AGENT_EXECUTION_OWNER_GONE_GRACE_MS);

			// The aborted turn stops heartbeating.
			await vi.advanceTimersByTimeAsync(AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS * 2);
			expect(agentExecutionRepository.touchRunning).toHaveBeenCalledTimes(2);
		});

		it('treats a hanging heartbeat as failed and still aborts before any sweeper grace', async () => {
			const lastWrite = Date.now();
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			agentExecutionRepository.touchRunning.mockReturnValue(new Promise(() => {}));

			await vi.advanceTimersByTimeAsync(AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS - 1);
			expect(signal.aborted).toBe(false);

			await vi.advanceTimersByTimeAsync(1);
			expect(signal.aborted).toBe(true);
			expect(String(signal.reason)).toContain('could not reach the database');
			const rowAge = Date.now() - lastWrite;
			expect(rowAge).toBeLessThan(AGENT_EXECUTION_OWNER_GONE_GRACE_MS);
			expect(rowAge).toBeLessThan(AGENT_EXECUTION_LIVENESS_GRACE_MS);
		});

		it('counts a turn it aborted as local when its own sweep settles the row later', async () => {
			const running = {
				id: 'execution-1',
				threadId: 'thread-1',
				startedAt: new Date(),
				updatedAt: new Date(),
				timeline: null,
				ownerKey: 'instance-a',
				source: 'slack',
			};
			const listener = vi.fn().mockResolvedValue(undefined);
			service.onExecutionInterrupted(listener);
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			await startSnapshotExecution();
			agentExecutionRepository.touchRunning.mockRejectedValue(new Error('database down'));
			await vi.advanceTimersByTimeAsync(AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS);
			expect(service.localExecutionIds()).toEqual([]);

			// The turn's final write failed too, so the sweep in this process settles the row.
			await service.finalizeInterruptedExecution(running, { staleBefore: new Date() });
			await vi.advanceTimersByTimeAsync(0);
			expect(listener).toHaveBeenCalledWith(expect.objectContaining({ local: true }));

			// The sweep used the entry up, so the set does not grow.
			listener.mockClear();
			await service.finalizeInterruptedExecution(running, { staleBefore: new Date() });
			await vi.advanceTimersByTimeAsync(0);
			expect(listener).toHaveBeenCalledWith(expect.objectContaining({ local: false }));
		});

		it('tolerates one failed heartbeat when the next one gets through', async () => {
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			agentExecutionRepository.touchRunning
				.mockRejectedValueOnce(new Error('database down'))
				.mockResolvedValue({ owned: true, stopRequest: null });

			await vi.advanceTimersByTimeAsync(AGENT_EXECUTION_LIVENESS_GRACE_MS * 2);
			expect(signal.aborted).toBe(false);
		});

		it('counts the limit from the last heartbeat that reached the database', async () => {
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			agentExecutionRepository.touchRunning
				.mockRejectedValueOnce(new Error('database down'))
				.mockResolvedValueOnce({ owned: true, stopRequest: null })
				.mockRejectedValue(new Error('database down'));

			// Heartbeats at 30 s (fails) and 60 s (succeeds).
			await vi.advanceTimersByTimeAsync(2 * AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS);
			await vi.advanceTimersByTimeAsync(AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS - 1);
			expect(signal.aborted).toBe(false);

			await vi.advanceTimersByTimeAsync(1);
			expect(signal.aborted).toBe(true);
		});
	});

	it('applies a durable stop request once through the registered handler', async () => {
		vi.useFakeTimers();
		try {
			const handler = vi.fn();
			service.onDurableStopRequest(handler);
			await startSnapshotExecution();
			agentExecutionRepository.touchRunning.mockResolvedValue({
				owned: true,
				stopRequest: 'session',
			});

			await vi.advanceTimersByTimeAsync(60_000);

			expect(handler).toHaveBeenCalledTimes(1);
			expect(handler).toHaveBeenCalledWith({
				executionId: 'execution-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				stopRequest: 'session',
			});
		} finally {
			vi.useRealTimers();
		}
	});

	describe('shutdown', () => {
		it('refuses new turns after shutdown begins', async () => {
			service.beginShutdown();

			await expect(startSnapshotExecution()).rejects.toThrow(AgentInstanceShuttingDownError);
			expect(agentExecutionRepository.saveInContext).not.toHaveBeenCalled();
		});

		it('interrupts only the turns of agent turn jobs when asked to', async () => {
			// A turn of a workflow job, then a turn of an `agent-turns` job.
			await startSnapshotExecution();
			await runAsAgentTurnJob(async () => {
				await startSnapshotExecution('execution-2');
			});
			const workflowJobSignal = service.getAbortSignal('execution-1');
			agentExecutionRepository.findRunningByIds.mockResolvedValue([]);

			expect(service.localExecutionIds({ agentTurnJobsOnly: true })).toEqual(['execution-2']);

			await service.interruptLocalExecutions({ agentTurnJobsOnly: true });

			expect(agentExecutionRepository.findRunningByIds).toHaveBeenCalledWith(['execution-2']);
			expect(workflowJobSignal.aborted).toBe(false);
			expect(service.localExecutionIds()).toEqual(['execution-1']);
		});

		it('interrupts a turn whose reservation passed the check just before shutdown began', async () => {
			agentExecutionRepository.findRunningByIds.mockResolvedValue([
				{
					id: 'execution-1',
					threadId: 'thread-1',
					startedAt: new Date(),
					updatedAt: new Date(),
					timeline: null,
					ownerKey: 'instance-a',
					source: null,
				},
			]);
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);
			// Shutdown begins while the reservation transaction runs, so the drain finds no local turn.
			agentExecutionRepository.saveInContext.mockImplementation(async () => {
				service.beginShutdown();
				expect(await service.interruptLocalExecutions()).toBe(0);
				return mock<AgentExecution>({ id: 'execution-1' });
			});
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});

			await service.startExecutionRecording(
				{
					access: previewAccess,
					resourceId: 'user-1',
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
				},
				new Date(),
			);
			const signal = service.getAbortSignal('execution-1');

			await vi.waitFor(() => expect(signal.aborted).toBe(true));
			expect(signal.reason).toBeInstanceOf(AgentExecutionInterruptedError);
			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({ status: 'interrupted' }),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
			);
			expect(service.localExecutionIds()).toEqual([]);
		});

		it('marks local turns interrupted as their owner, then stops them', async () => {
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			const running = {
				id: 'execution-1',
				threadId: 'thread-1',
				startedAt: new Date(),
				updatedAt: new Date(),
				timeline: null,
				ownerKey: 'instance-a',
				source: null,
			};
			agentExecutionRepository.findRunningByIds.mockResolvedValue([running]);
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

			expect(await service.interruptLocalExecutions()).toBe(1);

			expect(agentExecutionRepository.findRunningByIds).toHaveBeenCalledWith(['execution-1']);
			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({ status: 'interrupted' }),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
			);
			expect(signal.aborted).toBe(true);
			expect(String(signal.reason)).toContain('n8n shut down');
			expect(service.localExecutionIds()).toEqual([]);
		});

		it('tells the interrupted listener about each turn before it returns', async () => {
			await startSnapshotExecution();
			const listener = vi.fn().mockResolvedValue(undefined);
			service.onExecutionInterrupted(listener);
			agentExecutionRepository.findRunningByIds.mockResolvedValue([
				{
					id: 'execution-1',
					threadId: 'thread-1',
					startedAt: new Date(),
					updatedAt: new Date(),
					timeline: null,
					ownerKey: 'instance-a',
					source: 'slack',
				},
			]);
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());

			await service.interruptLocalExecutions();

			expect(listener).toHaveBeenCalledWith({
				executionId: 'execution-1',
				agentId: makeThread().agentId,
				threadId: 'thread-1',
				source: 'slack',
				local: true,
			});
		});

		it('records a turn that the time limit stopped as an error, not a cancel', async () => {
			vi.useFakeTimers();
			agentsConfig.turnTimeoutSeconds = 5;
			try {
				await startSnapshotExecution();
				const signal = service.getAbortSignal('execution-1');
				agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

				vi.advanceTimersByTime(5_000);
				expect(signal.aborted).toBe(true);

				await service.finalizeExecution('execution-1', {
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record: makeMessageRecord({ finishReason: 'cancelled' }),
				});

				expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
					'execution-1',
					expect.objectContaining({
						status: 'error',
						error: expect.stringContaining('limit of 5 seconds'),
					}),
					{ ownerKey: 'instance-a' },
					expect.anything(),
					undefined,
				);
			} finally {
				agentsConfig.turnTimeoutSeconds = 0;
				vi.useRealTimers();
			}
		});

		it('keeps the outcome of a turn that finished just before the time limit fired', async () => {
			vi.useFakeTimers();
			agentsConfig.turnTimeoutSeconds = 5;
			try {
				await startSnapshotExecution();
				agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

				// The turn sent its finish chunk, then the limit fired during finalization.
				vi.advanceTimersByTime(5_000);
				expect(service.getAbortSignal('execution-1').aborted).toBe(true);

				await service.finalizeExecution('execution-1', {
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record: makeMessageRecord({ finishReason: 'stop' }),
				});

				expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
					'execution-1',
					expect.objectContaining({ status: 'success', error: null }),
					{ ownerKey: 'instance-a' },
					expect.anything(),
					undefined,
				);
			} finally {
				agentsConfig.turnTimeoutSeconds = 0;
				vi.useRealTimers();
			}
		});

		it('stops local turns with an interrupted error', async () => {
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			agentExecutionRepository.findRunningByIds.mockResolvedValue([]);

			await service.interruptLocalExecutions();

			expect(signal.reason).toBeInstanceOf(AgentExecutionInterruptedError);
		});

		it('still stops local turns when the database is unreachable', async () => {
			await startSnapshotExecution();
			const signal = service.getAbortSignal('execution-1');
			agentExecutionRepository.findRunningByIds.mockRejectedValue(new Error('database down'));

			expect(await service.interruptLocalExecutions()).toBe(0);

			expect(signal.aborted).toBe(true);
			expect(service.localExecutionIds()).toEqual([]);
		});

		it('aborts each interrupted turn before writing the next turn on shutdown', async () => {
			await startSnapshotExecution();
			agentExecutionRepository.saveInContext.mockResolvedValueOnce(
				mock<AgentExecution>({ id: 'execution-2' }),
			);
			agentExecutionThreadRepository.findOrCreate.mockResolvedValueOnce({
				thread: makeThread({ id: 'thread-2' }),
				created: false,
			});
			await service.startExecutionRecording(
				{
					access: previewAccess,
					resourceId: 'user-1',
					threadId: 'thread-2',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run 2',
				},
				new Date(),
			);

			const firstSignal = service.getAbortSignal('execution-1');
			const secondSignal = service.getAbortSignal('execution-2');
			const secondWrite = createDeferredPromise<boolean>();
			const now = new Date();

			agentExecutionRepository.findRunningByIds.mockResolvedValue([
				{
					id: 'execution-1',
					threadId: 'thread-1',
					startedAt: now,
					updatedAt: now,
					timeline: null,
					ownerKey: 'instance-a',
					source: null,
				},
				{
					id: 'execution-2',
					threadId: 'thread-2',
					startedAt: now,
					updatedAt: now,
					timeline: null,
					ownerKey: 'instance-a',
					source: null,
				},
			]);
			agentExecutionRepository.updateIfRunning
				.mockResolvedValueOnce(true)
				.mockImplementationOnce(async () => await secondWrite.promise);

			const interruptPromise = service.interruptLocalExecutions();

			await vi.waitFor(() =>
				expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledTimes(2),
			);

			expect(firstSignal.aborted).toBe(true);
			expect(firstSignal.reason).toBeInstanceOf(AgentExecutionInterruptedError);
			expect(secondSignal.aborted).toBe(false);

			secondWrite.resolve(true);

			expect(await interruptPromise).toBe(2);
			expect(secondSignal.aborted).toBe(true);
			expect(service.localExecutionIds()).toEqual([]);
		});
	});

	it.each([false, true])(
		'drains paused snapshots after an input check (consumed: %s)',
		async (consumed) => {
			const params = await startSnapshotExecution();
			let releaseFirstWrite!: () => void;
			agentExecutionRepository.updateTimelineIfRunning
				.mockImplementationOnce(
					async () =>
						await new Promise<boolean>((resolve) => {
							releaseFirstWrite = () => resolve(true);
						}),
				)
				.mockResolvedValue(true);
			const first: TimelineEvent[] = [{ type: 'text', content: 'First', timestamp: 1 }];
			const second: TimelineEvent[] = [{ type: 'text', content: 'Second', timestamp: 1 }];
			const withInput: TimelineEvent[] = [
				...second,
				{
					type: 'input',
					timestamp: 2,
					messageId: 'input-1',
				},
			];

			service.recordTimelineSnapshot({
				executionId: 'execution-1',
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				timeline: first,
			});
			service.recordTimelineSnapshot({
				executionId: 'execution-1',
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				timeline: second,
			});
			await vi.waitFor(() =>
				expect(agentExecutionRepository.updateTimelineIfRunning).toHaveBeenCalledTimes(1),
			);
			const check = service.withTimelineWritesPaused('execution-1', async () => {
				if (consumed) {
					service.recordTimelineSnapshot({
						...params,
						executionId: 'execution-1',
						timeline: withInput,
					});
				}
			});
			releaseFirstWrite();
			await check;
			await vi.waitFor(() =>
				expect(agentExecutionRepository.updateTimelineIfRunning).toHaveBeenCalledTimes(2),
			);

			expect(agentExecutionRepository.updateTimelineIfRunning).toHaveBeenLastCalledWith(
				'execution-1',
				consumed ? withInput : second,
			);
			await service.finalizeExecution('execution-1', { ...params, record: makeMessageRecord() });
		},
	);

	it('notifies only after a timeline snapshot retry persists', async () => {
		vi.useFakeTimers();
		try {
			const params = await startSnapshotExecution();
			agentExecutionRepository.updateTimelineIfRunning
				.mockRejectedValueOnce(new Error('temporarily unavailable'))
				.mockResolvedValueOnce(true);

			service.recordTimelineSnapshot({
				executionId: 'execution-1',
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				timeline: [{ type: 'text', content: 'Working', timestamp: 1 }],
			});
			await vi.advanceTimersByTimeAsync(0);

			expect(agentExecutionRepository.updateTimelineIfRunning).toHaveBeenCalledTimes(1);
			expect(executionUpdateBroadcaster.notify).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1_000);

			expect(executionUpdateBroadcaster.notify).toHaveBeenCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'execution-1',
			});
			await service.finalizeExecution('execution-1', { ...params, record: makeMessageRecord() });
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not notify when a late timeline snapshot is rejected', async () => {
		const params = await startSnapshotExecution();
		agentExecutionRepository.updateTimelineIfRunning.mockResolvedValue(false);

		service.recordTimelineSnapshot({
			executionId: 'execution-1',
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			timeline: [{ type: 'text', content: 'Too late', timestamp: 1 }],
		});
		await vi.waitFor(() =>
			expect(agentExecutionRepository.updateTimelineIfRunning).toHaveBeenCalled(),
		);

		expect(executionUpdateBroadcaster.notify).not.toHaveBeenCalled();
		await service.finalizeExecution('execution-1', { ...params, record: makeMessageRecord() });
	});

	it('rejects completion when the terminal update loses the running-state race', async () => {
		agentExecutionRepository.updateIfRunning.mockResolvedValue(false);
		Object.defineProperty(storageConfig, 'modeTag', { value: 'fs' });

		await expect(
			service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord({
					timeline: [{ type: 'text', content: 'Late output', timestamp: 1 }],
				}),
			}),
		).rejects.toThrow('no longer running');

		expect(executionUpdateBroadcaster.notify).not.toHaveBeenCalled();
		expect(agentExecutionLogStore.write).not.toHaveBeenCalled();
	});

	it.each(['in flight', 'retry queued'])(
		'stops liveness writes after finalization fails with a snapshot %s',
		async (snapshotState) => {
			vi.useFakeTimers();
			try {
				const params = await startSnapshotExecution();
				const snapshot = createDeferredPromise<boolean>();
				agentExecutionRepository.updateTimelineIfRunning.mockReturnValueOnce(snapshot.promise);
				const cause = new Error('terminal write failed');
				agentExecutionRepository.updateIfRunning.mockRejectedValue(cause);
				const update = {
					...params,
					executionId: 'execution-1',
					timeline: [{ type: 'text' as const, content: 'Partial', timestamp: 1 }],
				};
				service.recordTimelineSnapshot(update);
				if (snapshotState === 'retry queued') {
					snapshot.reject(new Error('snapshot unavailable'));
					await vi.advanceTimersByTimeAsync(0);
				}
				const finished = service
					.finalizeExecution('execution-1', { ...params, record: makeMessageRecord() })
					.catch((error: unknown) => error);
				expect(agentExecutionRepository.updateIfRunning).not.toHaveBeenCalled();
				if (snapshotState === 'in flight') snapshot.reject(new Error('snapshot unavailable'));
				// The snapshot retry timer fires at 1s; `writeTerminalExecution`
				// then runs its bounded retry (100ms + 200ms backoff) before
				// rethrowing `cause`, so advance past all of it.
				await vi.advanceTimersByTimeAsync(2_000);
				expect(await finished).toBe(cause);
				service.recordTimelineSnapshot(update);
				await vi.advanceTimersByTimeAsync(180_000);
				expect(agentExecutionRepository.updateTimelineIfRunning).toHaveBeenCalledOnce();
				expect(agentExecutionRepository.touchRunning).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it('stores the finish reason and guardrail code on the execution row', async () => {
		await service.finalizeExecution('execution-1', {
			threadId: 'thread-1',
			agentId: 'agent-1',
			agentName: 'Agent',
			projectId: 'project-1',
			userMessage: null,
			record: makeMessageRecord({ finishReason: 'guardrail', guardrailCode: 'budget.monthly' }),
		});

		expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({ finishReason: 'guardrail', guardrailCode: 'budget.monthly' }),
			{ ownerKey: 'instance-a' },
			expect.any(Object),
			undefined,
		);
	});

	it('publishes completion after the thread totals are saved', async () => {
		const totalsWriteStarted = createDeferredPromise();
		const totalsWrite = createDeferredPromise();
		agentExecutionThreadRepository.incrementUsage.mockImplementationOnce(async () => {
			totalsWriteStarted.resolve();
			await totalsWrite.promise;
		});
		const finalized = service.finalizeExecution('execution-1', {
			threadId: 'thread-1',
			agentId: 'agent-1',
			agentName: 'Agent',
			projectId: 'project-1',
			userMessage: null,
			record: makeMessageRecord({
				usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
				totalCost: 0.01,
				duration: 1500,
			}),
		});
		try {
			await totalsWriteStarted.promise;
			expect(executionUpdateBroadcaster.notify).not.toHaveBeenCalled();
		} finally {
			totalsWrite.resolve();
			await finalized;
		}
		expect(executionUpdateBroadcaster.notify).toHaveBeenCalledExactlyOnceWith({
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			executionId: 'execution-1',
			duration: 1500,
			complete: true,
		});
	});

	it('keeps terminal persistence successful when usage totals and model backfill fail', async () => {
		agentExecutionThreadRepository.incrementUsage.mockRejectedValue(
			new Error('usage update failed'),
		);
		agentExecutionRepository.findSuspendedWithoutModel.mockRejectedValue(
			new Error('model backfill failed'),
		);
		await expect(
			service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: null,
				hitlStatus: 'resumed',
				record: makeMessageRecord({
					model: 'mock',
					usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
				}),
			}),
		).resolves.toBe('execution-1');
		expect(agentExecutionThreadRepository.incrementUsage).toHaveBeenCalledWith(
			'thread-1',
			2,
			3,
			0,
			1,
		);
		expect(agentExecutionRepository.findSuspendedWithoutModel).toHaveBeenCalledWith('thread-1');
		expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({ status: 'success', totalTokens: 5, model: 'mock' }),
			{ ownerKey: 'instance-a' },
			expect.any(Object),
			undefined,
		);
		expect(executionUpdateBroadcaster.notify).toHaveBeenCalledOnce();
	});

	it('stores the prompt-cache tokens with the terminal execution and does not add them to thread totals', async () => {
		await service.finalizeExecution('execution-1', {
			threadId: 'thread-1',
			agentId: 'agent-1',
			agentName: 'Agent',
			projectId: 'project-1',
			userMessage: null,
			record: makeMessageRecord({
				model: 'mock',
				usage: { promptTokens: 10, completionTokens: 3, totalTokens: 13 },
				cacheReadTokens: 8,
				cacheWriteTokens: 2,
			}),
		});

		expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
			'execution-1',
			expect.objectContaining({
				promptTokens: 10,
				totalTokens: 13,
				cacheReadTokens: 8,
				cacheWriteTokens: 2,
			}),
			{ ownerKey: 'instance-a' },
			expect.any(Object),
			undefined,
		);
		// Cache tokens are a subset of the prompt tokens, so the counters do not change.
		expect(agentExecutionThreadRepository.incrementUsage).toHaveBeenCalledWith(
			'thread-1',
			10,
			3,
			0,
			expect.any(Number),
		);
	});

	describe('execution lifecycle', () => {
		it.each([
			['Provider failed', true],
			[null, false],
		] as const)('flags only error completions (%s)', async (error, shouldFlag) => {
			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: null,
				record: makeMessageRecord({ error }),
			});
			if (shouldFlag) {
				expect(attentionFlags.flagSession).toHaveBeenCalledWith(
					'thread-1',
					'session-error',
					expect.any(Object),
				);
			} else {
				expect(attentionFlags.flagSession).not.toHaveBeenCalled();
			}
		});

		it('does not flag an execution that another writer already finalized', async () => {
			agentExecutionRepository.updateIfRunning.mockResolvedValue(false);
			await expect(
				service.finalizeExecution('execution-1', {
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: null,
					record: makeMessageRecord({ error: 'Failed' }),
				}),
			).rejects.toThrow('Agent execution is no longer running');
			expect(attentionFlags.flagSession).not.toHaveBeenCalled();
		});
		it('writes the timeline to blob storage in non-db mode', async () => {
			storageConfig = mock<StorageConfig>({ modeTag: 'fs' });
			service = new AgentExecutionService(
				mockLogger(),
				agentExecutionRepository,
				agentExecutionThreadRepository,
				n8nMemory,
				telemetry,
				mock<AgentChatAttachmentService>(),
				agentExecutionLogStore,
				storageConfig,
				errorReporter,
				executionUpdateBroadcaster,
				checkpointStorage,
				txRunner,
				queueRepository,
				messageRepository,
				new SystemAgentRegistry(),
				projectDeletion,
				attentionFlags,
				integrationMessageContext,
				executionMetrics,
				mock<AgentGoalBasedTelemetryService>(),
				traceCollection,
				eventService,
				testCluster({ instanceKey: 'instance-a' }),
				new AgentQueueMetrics(),
				agentsConfig,
				agentErrorWorkflowService,
			);

			const record = makeMessageRecord({
				timeline: [
					{
						type: 'tool-call',
						kind: 'tool',
						name: 'lookup',
						toolCallId: 'tc1',
						input: {},
						output: {},
						startTime: 0,
						endTime: 123,
						success: false,
					},
				],
			});
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: true,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);

			await recordExecution({
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record,
			});

			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					status: 'success',
					timeline: record.timeline,
					storedAt: 'db',
					failureSummary: {
						count: 1,
						latest: {
							kind: 'tool',
							name: 'lookup',
							message: null,
							occurredAt: 123,
						},
					},
				}),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
				undefined,
			);
			expect(agentExecutionRepository.moveTimelineToBlob).toHaveBeenCalledWith(
				'execution-1',
				'fs',
				{},
			);
			expect(agentExecutionRepository.updateIfRunning.mock.invocationCallOrder[0]).toBeLessThan(
				agentExecutionLogStore.write.mock.invocationCallOrder[0],
			);

			expect(agentExecutionLogStore.write).toHaveBeenCalledWith(
				{ agentId: 'agent-1', threadId: 'thread-1', executionId: 'execution-1' },
				{ timeline: record.timeline },
				'fs',
			);
			expect(executionUpdateBroadcaster.notify).toHaveBeenLastCalledWith({
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'execution-1',
				duration: record.duration,
				complete: true,
			});
			expect(executionUpdateBroadcaster.notify).toHaveBeenCalledTimes(2);
		});

		it.each([
			['blob write', null, false],
			['storage pointer update', 'db', true],
			['storage pointer update after project deletion', null, true],
			['project deletion', null, true],
			['storage pointer acknowledgement', 'fs', false],
		] as const)(
			'handles %s errors without deleting a referenced timeline',
			async (failure, currentLocation, shouldDeleteBlob) => {
				storageConfig = mock<StorageConfig>({ modeTag: 'fs' });
				service = new AgentExecutionService(
					mockLogger(),
					agentExecutionRepository,
					agentExecutionThreadRepository,
					n8nMemory,
					telemetry,
					mock<AgentChatAttachmentService>(),
					agentExecutionLogStore,
					storageConfig,
					errorReporter,
					executionUpdateBroadcaster,
					checkpointStorage,
					txRunner,
					queueRepository,
					messageRepository,
					new SystemAgentRegistry(),
					projectDeletion,
					attentionFlags,
					integrationMessageContext,
					executionMetrics,
					mock<AgentGoalBasedTelemetryService>(),
					traceCollection,
					eventService,
					testCluster({ instanceKey: 'instance-a' }),
					new AgentQueueMetrics(),
					agentsConfig,
					agentErrorWorkflowService,
				);

				const record = makeMessageRecord({
					timeline: [
						{
							type: 'tool-call',
							kind: 'tool',
							name: 'lookup',
							toolCallId: 'tc1',
							input: {},
							output: {},
							startTime: 0,
							endTime: 123,
							success: true,
						},
					],
				});
				agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
					thread: makeThread(),
					created: true,
				});
				agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
				agentExecutionRepository.saveInContext.mockResolvedValue({
					id: 'execution-1',
				} as AgentExecution);
				const error = new Error('storage unavailable');
				if (failure === 'blob write') {
					agentExecutionLogStore.write.mockRejectedValue(error);
				} else if (failure === 'project deletion') {
					projectDeletion.withWritableProject
						.mockImplementationOnce(async (_projectId, write, ctx = {}) => await write(ctx))
						.mockRejectedValueOnce(error);
					agentExecutionRepository.findTimelineStorageLocation.mockResolvedValue(null);
				} else {
					agentExecutionRepository.moveTimelineToBlob.mockRejectedValue(error);
					agentExecutionRepository.findTimelineStorageLocation.mockResolvedValue(currentLocation);
				}

				await recordExecution({
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record,
				});

				expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
					'execution-1',
					expect.objectContaining({
						status: 'success',
						timeline: record.timeline,
						storedAt: 'db',
						failureSummary: null,
					}),
					{ ownerKey: 'instance-a' },
					expect.any(Object),
					undefined,
				);
				expect(errorReporter.error).toHaveBeenCalledWith(error);
				if (shouldDeleteBlob) {
					expect(agentExecutionLogStore.delete).toHaveBeenCalledWith([
						{
							agentId: 'agent-1',
							threadId: 'thread-1',
							executionId: 'execution-1',
							storedAt: 'fs',
						},
					]);
				} else {
					expect(agentExecutionLogStore.delete).not.toHaveBeenCalled();
				}
			},
		);

		it('passes thread metadata when creating a subagent execution session', async () => {
			const thread = makeThread({ parentThreadId: 'parent-thread-1' });
			const record: MessageRecord = {
				assistantResponse: 'Done',
				model: 'anthropic/claude-sonnet-5-5',
				finishReason: 'stop',
				usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
				totalCost: 0.01,
				cacheReadTokens: null,
				cacheWriteTokens: null,
				timeline: [],
				startTime: Date.parse('2026-05-07T10:00:00Z'),
				duration: 1234,
				error: null,
				guardrailCode: null,
			};
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({ thread, created: true });
			agentExecutionRepository.create.mockImplementation((entity) => entity as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);

			await recordExecution({
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Goal:\nResearch API behavior.',
				record,
				source: 'subagent',
				threadMetadata: {
					parentThreadId: 'parent-thread-1',
					parentAgentId: 'parent-agent-1',
				},
			});

			expect(agentExecutionThreadRepository.findOrCreate).toHaveBeenCalledWith(
				'thread-1',
				'agent-1',
				'Agent',
				'project-1',
				previewAccess,
				{},
				{
					parentThreadId: 'parent-thread-1',
					parentAgentId: 'parent-agent-1',
				},
				undefined,
				undefined,
				undefined,
			);
		});

		it('stamps the task snapshot version on newly created task sessions', async () => {
			const access: AgentThreadAccess = { accessScope: 'project', ownerId: null };
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread({ title: 'Task run', ...access }),
				created: false,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);

			await recordExecution(
				{
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run task',
					record: makeMessageRecord(),
					source: 'task',
					taskId: 'task-1',
					taskVersionId: 'version-1',
				},
				access,
			);

			expect(agentExecutionThreadRepository.findOrCreate).toHaveBeenCalledWith(
				'thread-1',
				'agent-1',
				'Agent',
				'project-1',
				access,
				{},
				undefined,
				'task-1',
				'version-1',
				undefined,
			);
		});

		it('does not copy the memory title when the execution ends', async () => {
			// Every recorded run passes `onThreadTitle`, which stores the title while the run is live.
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread({ title: null }),
				created: true,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);
			memoryBackend.getThread.mockResolvedValue({
				id: 'thread-1',
				resourceId: 'user-1',
				title: 'Workflow builder chat',
				createdAt: new Date(),
				updatedAt: new Date(),
			});

			await recordExecution({
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Hello',
				record: makeMessageRecord(),
			});

			expect(memoryBackend.getThread).not.toHaveBeenCalled();
			expect(agentExecutionThreadRepository.setGeneratedTitle).not.toHaveBeenCalled();
		});

		it('tracks succeeded turn telemetry after recording the execution', async () => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);

			await recordExecution({
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				source: 'instance-ai',
				record: makeMessageRecord({
					usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
					totalCost: 25,
					cacheReadTokens: null,
					cacheWriteTokens: null,
					timeline: [
						{
							type: 'tool-call',
							kind: 'tool',
							name: 'lookup',
							toolCallId: 'tc1',
							input: {},
							output: {},
							startTime: 0,
							endTime: 123,
							success: true,
						},
					],
					duration: 123,
				}),
				telemetry: {
					runType: 'test',
					configuration: {
						model: 'anthropic/claude-sonnet-5-5',
						channels: [],
						tool_types: ['custom'],
						tool_count: 1,
						num_skills: 0,
						memory_type: 'none',
					},
				},
			});

			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith({
				agent_id: 'agent-1',
				thread_id: 'thread-1',
				run_type: 'test',
				source: 'instance-ai',
				turn_status: 'succeeded',
				configuration: {
					model: 'anthropic/claude-sonnet-5-5',
					channels: [],
					tool_types: ['custom'],
					tool_count: 1,
					num_skills: 0,
					memory_type: 'none',
				},
				latency_ms: 123,
				cost: 25,
				token_count: 15,
				tool_call_count: 1,
				skill_load_count: 0,
				loaded_skill_ids: [],
				turn_location: 'main',
			});
		});

		it('tracks failed turn telemetry and does not reject when telemetry throws', async () => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);
			telemetry.trackAgentTurnFinished.mockImplementation(() => {
				throw new Error('telemetry failed');
			});

			await expect(
				recordExecution({
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record: makeMessageRecord({ error: 'model failed', totalCost: null, duration: 456 }),
					telemetry: {
						runType: 'production',
						configuration: {
							model: null,
							channels: [],
							tool_types: [],
							tool_count: 0,
							num_skills: 0,
							memory_type: 'none',
						},
					},
				}),
			).resolves.toBe('execution-1');

			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith(
				expect.objectContaining({
					agent_id: 'agent-1',
					thread_id: 'thread-1',
					run_type: 'production',
					turn_status: 'failed',
					latency_ms: 456,
					cost: 0,
					tool_call_count: 0,
				}),
			);
		});

		it('tracks finishReason error as a failed turn even without a recorded error', async () => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);

			await recordExecution({
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord({ finishReason: 'error', error: null }),
				telemetry: {
					runType: 'production',
					configuration: {
						model: null,
						channels: [],
						tool_types: [],
						tool_count: 0,
						num_skills: 0,
						memory_type: 'none',
					},
				},
			});

			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith(
				expect.objectContaining({
					turn_status: 'failed',
				}),
			);
		});

		it('tracks a suspended turn without an error as succeeded', async () => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);

			await recordExecution({
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord(),
				hitlStatus: 'suspended',
				telemetry: {
					runType: 'test',
					configuration: {
						model: null,
						channels: [],
						tool_types: [],
						tool_count: 0,
						num_skills: 0,
						memory_type: 'none',
					},
				},
			});

			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith(
				expect.objectContaining({
					turn_status: 'succeeded',
				}),
			);
		});

		it('tracks a max-iterations turn as failed', async () => {
			agentExecutionThreadRepository.findOrCreate.mockResolvedValue({
				thread: makeThread(),
				created: false,
			});
			agentExecutionRepository.create.mockImplementation((data) => data as AgentExecution);
			agentExecutionRepository.saveInContext.mockResolvedValue({
				id: 'execution-1',
			} as AgentExecution);

			await recordExecution({
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord({ finishReason: 'max-iterations' }),
				telemetry: {
					runType: 'test',
					configuration: {
						model: null,
						channels: [],
						tool_types: [],
						tool_count: 0,
						num_skills: 0,
						memory_type: 'none',
					},
				},
			});

			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					status: 'error',
					error: MAX_ITERATIONS_STOPPED_MESSAGE,
				}),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
				undefined,
			);
			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith(
				expect.objectContaining({
					turn_status: 'failed',
				}),
			);
		});
	});

	describe('finalizeExecution', () => {
		const approvalTimeline = [
			{
				type: 'suspension' as const,
				toolName: 'send_channel_message',
				toolCallId: 'call-1',
				timestamp: 1,
				suspendPayload: { type: 'approval', toolName: 'send_channel_message' },
			},
		];

		describe('trace collection', () => {
			const params: RecordMessageParams = {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord(),
				telemetry: {
					userId: 'user-1',
					runType: 'test',
					configuration: mock<NonNullable<RecordMessageParams['telemetry']>['configuration']>(),
				},
			};

			it('hands the stored turn to trace collection', async () => {
				await service.finalizeExecution('execution-1', params);

				expect(traceCollection.collectTurn).toHaveBeenCalledWith({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					executionId: 'execution-1',
					userId: 'user-1',
				});
			});

			it('does not wait for the trace to be sent', async () => {
				traceCollection.collectTurn.mockReturnValueOnce(new Promise(() => {}));

				await expect(service.finalizeExecution('execution-1', params)).resolves.toBe('execution-1');
			});

			it('does not collect a turn that failed to store', async () => {
				agentExecutionRepository.updateIfRunning.mockRejectedValue(new Error('db down'));

				await expect(service.finalizeExecution('execution-1', params)).rejects.toThrow('db down');

				expect(traceCollection.collectTurn).not.toHaveBeenCalled();
			});
		});

		describe('metrics', () => {
			const params: RecordMessageParams = {
				threadId: 'thread-1',
				agentId: 'child-agent',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord(),
				source: 'subagent',
				hitlStatus: 'suspended',
				threadMetadata: { parentThreadId: 'parent-thread', parentAgentId: 'root-agent' },
			};

			it('reports the stored outcome with the root agent of a delegated run', async () => {
				agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

				await service.finalizeExecution('execution-1', params);

				expect(executionMetrics.stopped).toHaveBeenCalledWith('execution-1');
				expect(executionMetrics.finished).toHaveBeenCalledWith(
					{ agentId: 'child-agent', parentAgentId: 'root-agent' },
					{ status: 'success', hitlStatus: 'suspended' },
					params.record,
				);
			});

			it('does not report an outcome that failed to store', async () => {
				agentExecutionRepository.updateIfRunning.mockRejectedValue(new Error('db down'));

				await expect(service.finalizeExecution('execution-1', params)).rejects.toThrow('db down');

				expect(executionMetrics.finished).not.toHaveBeenCalled();
			});

			it('finalizes a stored execution when the metrics report fails', async () => {
				agentExecutionRepository.updateIfRunning.mockResolvedValue(true);
				const error = new Error('metrics failed');
				executionMetrics.finished.mockImplementationOnce(() => {
					throw error;
				});

				await expect(service.finalizeExecution('execution-1', params)).resolves.toBe('execution-1');

				expect(errorReporter.error).toHaveBeenCalledWith(error);
			});

			it('reports an execution that the sweep interrupted, with the agents of its thread', async () => {
				agentExecutionThreadRepository.findOneBy.mockResolvedValue(
					makeThread({ agentId: 'child-agent', parentAgentId: 'root-agent' }),
				);

				const finalized = await service.finalizeInterruptedExecution(
					{
						id: 'execution-1',
						threadId: 'thread-1',
						startedAt: new Date(0),
						updatedAt: new Date(0),
						timeline: null,
						source: null,
						ownerKey: null,
					},
					{ staleBefore: new Date() },
				);

				expect(finalized).toBe(true);
				await vi.waitFor(() =>
					expect(executionMetrics.interrupted).toHaveBeenCalledWith({
						agentId: 'child-agent',
						parentAgentId: 'root-agent',
					}),
				);
			});
		});

		it('records a task approval suspension as awaiting and skips turn telemetry', async () => {
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);
			const record = makeMessageRecord({ timeline: approvalTimeline });

			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record,
				source: 'task',
				hitlStatus: 'suspended',
				telemetry: {
					runType: 'production',
					configuration: {
						model: null,
						channels: [],
						tool_types: [],
						tool_count: 0,
						num_skills: 0,
						memory_type: 'none',
					},
				},
			});

			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({ status: 'awaiting' }),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
				undefined,
			);
			expect(telemetry.trackAgentTurnFinished).not.toHaveBeenCalled();
		});

		it('keeps a channel approval suspension as success', async () => {
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord({ timeline: approvalTimeline }),
				source: 'slack',
				hitlStatus: 'suspended',
			});

			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({ status: 'success' }),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
				undefined,
			);
		});

		it('makes the terminal timeline authoritative', async () => {
			const record = makeMessageRecord({
				finishReason: 'cancelled',
				timeline: [{ type: 'text', content: 'Done', timestamp: 1, endTime: 2 }],
			});
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record,
				telemetry: {
					runType: 'test',
					configuration: {
						model: null,
						channels: [],
						tool_types: [],
						tool_count: 0,
						num_skills: 0,
						memory_type: 'none',
					},
				},
			});

			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					status: 'cancelled',
					timeline: record.timeline,
					storedAt: 'db',
					failureSummary: null,
				}),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
				undefined,
			);
			expect(telemetry.trackAgentTurnFinished).toHaveBeenCalledWith(
				expect.objectContaining({ turn_status: 'failed' }),
			);
		});

		it('applies the terminal main-loop cost additively so in-flight side-call increments survive', async () => {
			// A side-call `incrementCost` that lands before the terminal write must
			// not be overwritten by `cost = record.totalCost`. The terminal write
			// therefore folds the main-loop cost into `updateIfRunning` as an
			// additive `costIncrement` (`COALESCE(cost, 0) + :costIncrement`) on the
			// same column the side calls increment, so the two never race and a
			// failure leaves nothing half-applied.
			const record = makeMessageRecord({ totalCost: 0.05 });
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record,
			});

			const lastCall = agentExecutionRepository.updateIfRunning.mock.calls.at(-1)!;
			const [, terminalPayload, , , costIncrement] = lastCall;
			expect(terminalPayload).not.toHaveProperty('cost');
			expect(costIncrement).toBe(0.05);
			// The cost is folded into the terminal UPDATE, so no separate
			// `incrementCost` call is issued for the main loop.
			expect(agentExecutionRepository.incrementCost).not.toHaveBeenCalled();
		});

		it('does not issue a cost increment when the terminal run has no priced usage', async () => {
			const record = makeMessageRecord({ totalCost: null });
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);

			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record,
			});

			const lastCall = agentExecutionRepository.updateIfRunning.mock.calls.at(-1)!;
			const [, , , , costIncrement] = lastCall;
			expect(costIncrement).toBeUndefined();
			expect(agentExecutionRepository.incrementCost).not.toHaveBeenCalled();
		});

		it('retries the terminal write when it fails transiently so the row is finalized with cost', async () => {
			// The terminal status write and the main-loop cost increment run as one
			// atomic UPDATE. A transient failure (DB blip, deadlock) leaves the row
			// `running` because nothing committed. The heartbeat is already stopped,
			// so without a retry the row would stay `running` until the sweeper
			// marks it `interrupted` and the main-loop cost would be lost.
			// `writeTerminalExecution` retries a bounded number of times with linear
			// backoff; the row is only terminal once a retry succeeds.
			vi.useFakeTimers();
			try {
				const rows = new Map<string, { status: string; cost: number }>([
					['execution-1', { status: 'running', cost: 0 }],
				]);
				agentExecutionRepository.updateIfRunning.mockImplementation(
					async (id, values, _staleBefore, _ctx, costIncrement) => {
						const row = rows.get(id);
						if (row?.status !== 'running') return false;
						row.status = values.status;
						if (typeof costIncrement === 'number' && costIncrement > 0) {
							row.cost += costIncrement;
						}
						return true;
					},
				);
				// First attempt fails before mutating any state; the retry succeeds.
				agentExecutionRepository.updateIfRunning.mockRejectedValueOnce(new Error('db down'));

				const record = makeMessageRecord({ totalCost: 0.05 });
				const finalize = service.finalizeExecution('execution-1', {
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record,
				});
				await vi.advanceTimersByTimeAsync(1000);
				await finalize;

				// After the failed attempt the row is still `running` with no cost
				// (the throw happened before any state mutation). After the retry
				// the row is `success` with the main-loop cost applied.
				expect(rows.get('execution-1')).toEqual({ status: 'success', cost: 0.05 });
				expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledTimes(2);
				expect(agentExecutionRepository.incrementCost).not.toHaveBeenCalled();
				expect(executionUpdateBroadcaster.notify).toHaveBeenCalledOnce();
			} finally {
				vi.useRealTimers();
			}
		});

		it('preserves an interrupted execution inline without overwriting blob storage', async () => {
			storageConfig = mock<StorageConfig>({ modeTag: 'fs' });
			service = new AgentExecutionService(
				mockLogger(),
				agentExecutionRepository,
				agentExecutionThreadRepository,
				n8nMemory,
				telemetry,
				agentChatAttachmentService,
				agentExecutionLogStore,
				storageConfig,
				errorReporter,
				executionUpdateBroadcaster,
				checkpointStorage,
				txRunner,
				queueRepository,
				messageRepository,
				new SystemAgentRegistry(),
				projectDeletion,
				attentionFlags,
				integrationMessageContext,
				executionMetrics,
				mock<AgentGoalBasedTelemetryService>(),
				traceCollection,
				eventService,
				testCluster({ instanceKey: 'instance-a' }),
				new AgentQueueMetrics(),
				agentsConfig,
				agentErrorWorkflowService,
			);
			const partial = [{ type: 'text', content: 'Partial', timestamp: 1, endTime: 2 }] as const;
			agentExecutionRepository.updateIfRunning.mockResolvedValue(true);
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());

			await service.finalizeInterruptedExecution(
				{
					id: 'execution-1',
					threadId: 'thread-1',
					startedAt: new Date(Date.now() - 100),
					timeline: [...partial],
					thread: makeThread(),
				} as AgentExecution,
				{ staleBefore: new Date(Date.now() - 120_000) },
			);

			await vi.waitFor(() =>
				expect(executionUpdateBroadcaster.notify).toHaveBeenCalledWith({
					projectId: 'project-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					executionId: 'execution-1',
				}),
			);
			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					status: 'interrupted',
					timeline: partial,
					storedAt: 'db',
					error: INTERRUPTED_EXECUTION_ERROR,
					failureSummary: {
						count: 1,
						latest: {
							kind: 'execution',
							name: null,
							message: INTERRUPTED_EXECUTION_ERROR,
							occurredAt: expect.any(Number),
						},
					},
				}),
				{ staleBefore: expect.any(Date) },
				{},
			);
			expect(agentExecutionLogStore.write).not.toHaveBeenCalled();
		});

		it('persists a successful mark_session_failed call as an execution error', async () => {
			const record = makeMessageRecord({
				timeline: [
					{
						type: 'tool-call',
						kind: 'tool',
						name: MARK_SESSION_FAILED_TOOL_NAME,
						toolCallId: 'tc-fail',
						input: { reason: 'Could not recover' },
						output: { marked: true },
						startTime: 0,
						endTime: 1,
						success: true,
					},
				],
			});

			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record,
			});

			expect(agentExecutionRepository.updateIfRunning).toHaveBeenCalledWith(
				'execution-1',
				expect.objectContaining({
					status: 'error',
					error: 'Could not recover',
					failureSummary: {
						count: 1,
						latest: {
							kind: 'execution',
							name: null,
							message: 'Could not recover',
							occurredAt: 1,
						},
					},
				}),
				{ ownerKey: 'instance-a' },
				expect.any(Object),
				undefined,
			);
		});

		it('starts the error workflow only after a successful error write', async () => {
			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				source: 'chat',
				record: makeMessageRecord({ finishReason: 'error', error: 'boom' }),
			});

			expect(agentErrorWorkflowService.maybeStart).toHaveBeenCalledWith(
				expect.objectContaining({
					agentId: 'agent-1',
					executionId: 'execution-1',
					status: 'error',
					error: 'boom',
				}),
			);
		});

		it('passes the evaluation-turn flag to error workflow dispatch', async () => {
			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				source: 'chat',
				evaluationTurn: true,
				record: makeMessageRecord({ finishReason: 'error', error: 'boom' }),
			});

			expect(agentErrorWorkflowService.maybeStart).toHaveBeenCalledWith(
				expect.objectContaining({
					executionId: 'execution-1',
					status: 'error',
					evaluationTurn: true,
				}),
			);
		});

		it('passes the error handling captured for the turn to dispatch', async () => {
			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				source: 'chat',
				errorHandling: { enabled: true, workflowId: 'wf-turn' },
				record: makeMessageRecord({ finishReason: 'error', error: 'boom' }),
			});

			expect(agentErrorWorkflowService.maybeStart).toHaveBeenCalledWith(
				expect.objectContaining({
					executionId: 'execution-1',
					status: 'error',
					errorHandling: { enabled: true, workflowId: 'wf-turn' },
				}),
			);
		});

		it('does not start the error workflow when the terminal write fails', async () => {
			agentExecutionRepository.updateIfRunning.mockResolvedValue(false);

			await expect(
				service.finalizeExecution('execution-1', {
					threadId: 'thread-1',
					agentId: 'agent-1',
					agentName: 'Agent',
					projectId: 'project-1',
					userMessage: 'Run',
					record: makeMessageRecord({ finishReason: 'error', error: 'boom' }),
				}),
			).rejects.toThrow('no longer running');

			expect(agentErrorWorkflowService.maybeStart).not.toHaveBeenCalled();
		});

		it('does not start the error workflow for a successful turn', async () => {
			await service.finalizeExecution('execution-1', {
				threadId: 'thread-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				projectId: 'project-1',
				userMessage: 'Run',
				record: makeMessageRecord(),
			});

			expect(agentErrorWorkflowService.maybeStart).not.toHaveBeenCalled();
		});
	});

	describe('getThreads', () => {
		it('returns composite statuses and aggregated failure summaries', async () => {
			const recoveredThread = makeThread({ id: 'thread-recovered' });
			const cleanThread = makeThread({ id: 'thread-clean', accessScope: 'project', ownerId: null });
			const runningThread = makeThread({ id: 'thread-running', parentThreadId: 'parent' });
			const emptyThread = makeThread({ id: 'thread-empty' });
			const errorThread = makeThread({ id: 'thread-error' });
			const failureSummary = {
				count: 2,
				latest: {
					kind: 'tool' as const,
					name: 'lookup',
					message: 'request failed',
					occurredAt: 20,
					executionId: 'execution-2',
				},
			};
			agentExecutionThreadRepository.findByProjectIdPaginated.mockResolvedValue({
				threads: [recoveredThread, cleanThread, runningThread, emptyThread, errorThread],
				nextCursor: null,
			});
			agentExecutionRepository.findFirstUserMessageByThreadIds.mockResolvedValue(new Map());
			agentExecutionRepository.findFirstSourceByThreadIds.mockResolvedValue(new Map());
			agentExecutionRepository.findFailureSummariesByThreadIds.mockResolvedValue(
				new Map([[recoveredThread.id, failureSummary]]),
			);
			agentExecutionRepository.findLatestStatusesByThreadIds.mockResolvedValue(
				new Map([
					[recoveredThread.id, { status: 'success', timeline: null }],
					[cleanThread.id, { status: 'success', timeline: null }],
					[
						runningThread.id,
						{
							status: 'running',
							timeline: [{ type: 'reasoning', content: 'Private reasoning', timestamp: 1 }],
						},
					],
					[errorThread.id, { status: 'error', timeline: null }],
				]),
			);

			const result = await service.getThreads('project-1', 'agent-1', 'user-1', 20);

			expect(result.threads).toEqual([
				expect.objectContaining({
					id: recoveredThread.id,
					failureSummary,
					status: 'succeeded',
					canContinueInPreview: true,
				}),
				expect.objectContaining({
					id: cleanThread.id,
					failureSummary: null,
					status: 'succeeded',
					latestActivity: null,
					canContinueInPreview: false,
				}),
				expect.objectContaining({
					id: runningThread.id,
					failureSummary: null,
					status: 'running',
					latestActivity: { type: 'reasoning' },
					canContinueInPreview: false,
				}),
				expect.objectContaining({ id: emptyThread.id, failureSummary: null, status: null }),
				expect.objectContaining({
					id: errorThread.id,
					failureSummary: null,
					status: 'error',
					canContinueInPreview: true,
				}),
			]);
		});

		it.each([
			{ previewOnly: false, latestActivity: { type: 'reasoning' } },
			{ previewOnly: true, latestActivity: null },
		])(
			'loads running timelines only for full lists (previewOnly: $previewOnly)',
			async ({ previewOnly, latestActivity }) => {
				const runningThread = makeThread({ id: 'thread-running' });
				agentExecutionThreadRepository.findByProjectIdPaginated.mockResolvedValue({
					threads: [runningThread],
					nextCursor: null,
				});
				agentExecutionRepository.findFirstUserMessageByThreadIds.mockResolvedValue(new Map());
				agentExecutionRepository.findFirstSourceByThreadIds.mockResolvedValue(new Map());
				agentExecutionRepository.findFailureSummariesByThreadIds.mockResolvedValue(new Map());
				agentExecutionRepository.findLatestStatusesByThreadIds.mockImplementation(
					async (_threadIds, { includeTimeline = true } = {}) =>
						new Map([
							[
								runningThread.id,
								{
									status: 'running',
									timeline: includeTimeline
										? [{ type: 'reasoning', content: 'Thinking', timestamp: 1 }]
										: null,
								},
							],
						]),
				);

				const result = await service.getThreads('project-1', 'agent-1', 'user-1', 20, undefined, {
					previewOnly,
				});

				expect(agentExecutionRepository.findLatestStatusesByThreadIds).toHaveBeenCalledWith(
					[runningThread.id],
					{ includeTimeline: !previewOnly },
				);
				expect(result.threads).toEqual([
					expect.objectContaining({ id: runningThread.id, status: 'running', latestActivity }),
				]);
			},
		);
	});

	describe('findFirstMessagePreviews', () => {
		it('reads the first messages of all threads in one query and shortens them', async () => {
			agentExecutionRepository.findFirstUserMessageByThreadIds.mockResolvedValue(
				new Map([
					['thread-1', '  Build a   daily\nrain alert  '],
					['thread-2', 'x'.repeat(500)],
					['thread-3', '   '],
				]),
			);

			const previews = await service.findFirstMessagePreviews([
				{ id: 'thread-1', agentName: 'Support' },
				{ id: 'thread-2', agentName: 'Support' },
				{ id: 'thread-3', agentName: 'Support' },
				{ id: 'thread-4', agentName: 'Support' },
			]);

			expect(agentExecutionRepository.findFirstUserMessageByThreadIds).toHaveBeenCalledTimes(1);
			expect(agentExecutionRepository.findFirstUserMessageByThreadIds).toHaveBeenCalledWith([
				'thread-1',
				'thread-2',
				'thread-3',
				'thread-4',
			]);
			expect(previews.get('thread-1')).toBe('Build a daily rain alert');
			expect(previews.get('thread-2')).toHaveLength(200);
			expect(previews.get('thread-2')?.endsWith('…')).toBe(true);
			expect(previews.has('thread-3')).toBe(false);
			expect(previews.has('thread-4')).toBe(false);
		});

		it('does not split an emoji at the cut', async () => {
			agentExecutionRepository.findFirstUserMessageByThreadIds.mockResolvedValue(
				new Map([['thread-1', `${'x'.repeat(198)}🌧️ rain`]]),
			);

			const previews = await service.findFirstMessagePreviews([
				{ id: 'thread-1', agentName: 'Support' },
			]);

			expect(previews.get('thread-1')).toBe(`${'x'.repeat(198)}🌧…`);
		});
	});

	describe('findN8nChatThreadsForAgents', () => {
		const userId = 'user-1';

		beforeEach(() => {
			agentExecutionRepository.findFirstUserMessageByThreadIds.mockResolvedValue(new Map());
		});

		it('forwards the agent ids and page request to the repository', async () => {
			agentExecutionThreadRepository.findN8nChatThreadsForOwner.mockResolvedValue({
				threads: [],
				nextCursor: null,
			});

			await service.findN8nChatThreadsForAgents(userId, ['agent-1'], {
				limit: 20,
				cursor: 'cursor-1',
				search: 'refund',
			});

			expect(agentExecutionThreadRepository.findN8nChatThreadsForOwner).toHaveBeenCalledWith(
				userId,
				['agent-1'],
				{ limit: 20, cursor: 'cursor-1', search: 'refund' },
			);
		});

		it('maps each thread to the narrow chat-item shape, never the agent config', async () => {
			agentExecutionThreadRepository.findN8nChatThreadsForOwner.mockResolvedValue({
				threads: [
					makeThreadWithAgent(
						{},
						{ personalisation: { icon: 'bot', gradient: { from: '#000000', to: '#FFFFFF' } } },
					),
				],
				nextCursor: 'next-cursor',
			});

			const result = await service.findN8nChatThreadsForAgents(userId, ['agent-1'], { limit: 20 });

			expect(result).toEqual({
				data: [
					{
						id: 'thread-1',
						title: 'Refund status',
						firstMessage: null,
						updatedAt: '2025-01-02T00:00:00.000Z',
						agent: {
							id: 'agent-1',
							name: 'Support',
							personalisation: { icon: 'bot', gradient: { from: '#000000', to: '#FFFFFF' } },
							projectId: 'project-1',
						},
					},
				],
				nextCursor: 'next-cursor',
			});
			expect(JSON.stringify(result)).not.toContain('schema');
		});

		it('omits personalisation when the agent has none', async () => {
			agentExecutionThreadRepository.findN8nChatThreadsForOwner.mockResolvedValue({
				threads: [
					makeThreadWithAgent({
						agent: {
							id: 'agent-2',
							name: 'Plain',
							projectId: 'project-1',
							activeVersion: { schema: { name: 'Plain', model: 'm', instructions: 'i' } },
						},
					} as never),
				],
				nextCursor: null,
			});

			const result = await service.findN8nChatThreadsForAgents(userId, ['agent-2'], { limit: 20 });

			expect(result.data[0].agent).not.toHaveProperty('personalisation');
		});
	});

	describe('findN8nChatThreadForAgents', () => {
		const userId = 'user-1';

		beforeEach(() => {
			agentExecutionRepository.findFirstUserMessageByThreadIds.mockResolvedValue(new Map());
		});

		it('forwards the agent ids and thread id to the repository', async () => {
			agentExecutionThreadRepository.findN8nChatThreadForOwner.mockResolvedValue(null);

			await service.findN8nChatThreadForAgents(userId, ['agent-1'], 'thread-1');

			expect(agentExecutionThreadRepository.findN8nChatThreadForOwner).toHaveBeenCalledWith(
				userId,
				['agent-1'],
				'thread-1',
			);
		});

		it('maps the thread to the narrow chat-item shape, never the agent config', async () => {
			agentExecutionThreadRepository.findN8nChatThreadForOwner.mockResolvedValue(
				makeThreadWithAgent(),
			);
			agentExecutionRepository.findFirstUserMessageByThreadIds.mockResolvedValue(
				new Map([['thread-1', 'Where is my refund?']]),
			);

			const result = await service.findN8nChatThreadForAgents(userId, ['agent-1'], 'thread-1');

			expect(result).toEqual({
				id: 'thread-1',
				title: 'Refund status',
				firstMessage: 'Where is my refund?',
				updatedAt: '2025-01-02T00:00:00.000Z',
				agent: { id: 'agent-1', name: 'Support', projectId: 'project-1' },
			});
		});

		it('returns null when the repository finds no matching thread', async () => {
			agentExecutionThreadRepository.findN8nChatThreadForOwner.mockResolvedValue(null);

			await expect(
				service.findN8nChatThreadForAgents(userId, ['agent-1'], 'thread-1'),
			).resolves.toBeNull();
		});
	});

	describe('canUseDraftThread', () => {
		it.each<{
			name: string;
			thread: Partial<AgentExecutionThread>;
			allowed: boolean;
		}>([
			{ name: 'owned private root', thread: {}, allowed: true },
			{ name: 'shared session', thread: { accessScope: 'project', ownerId: null }, allowed: false },
			{ name: 'sub-agent session', thread: { parentThreadId: 'parent' }, allowed: false },
			{ name: 'task session', thread: { taskId: 'task-1' }, allowed: true },
			{ name: 'other owner', thread: { ownerId: 'other-user' }, allowed: false },
			{ name: 'unresolved owner', thread: { ownerId: null }, allowed: false },
			{ name: 'other project', thread: { projectId: 'other-project' }, allowed: false },
			{ name: 'other agent', thread: { agentId: 'other-agent' }, allowed: false },
			{ name: 'owned legacy ID', thread: { id: 'test-agent-1:user-1' }, allowed: true },
			{ name: 'owned unscoped legacy ID', thread: { id: 'test-agent-1' }, allowed: true },
		])('checks an existing $name', async ({ thread: overrides, allowed }) => {
			const thread = makeThread(overrides);
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);
			expect(await service.canUseDraftThread(thread.id, 'project-1', 'agent-1', 'user-1')).toBe(
				allowed,
			);
		});

		it.each([
			{ name: 'unused ID', memoryResourceId: null, checkpointAllowed: true, allowed: true },
			{
				name: 'memory owned by another user',
				memoryResourceId: 'draft-chat:other-user',
				checkpointAllowed: true,
				allowed: false,
			},
			{
				name: 'checkpoint owned by another user',
				memoryResourceId: null,
				checkpointAllowed: false,
				allowed: false,
			},
		])('checks a new $name', async ({ memoryResourceId, checkpointAllowed, allowed }) => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(null);
			memoryBackend.getThread.mockResolvedValue(
				memoryResourceId
					? {
							id: 'new-thread',
							resourceId: memoryResourceId,
							createdAt: new Date(),
							updatedAt: new Date(),
						}
					: null,
			);
			checkpointStorage.hasNoConflictingThreadResource.mockResolvedValue(checkpointAllowed);

			await expect(
				service.canUseDraftThread('new-thread', 'project-1', 'agent-1', 'user-1'),
			).resolves.toBe(allowed);
		});
	});

	describe('classifyExistingDraftThread', () => {
		it('classifies a preview chat thread in a single thread lookup', async () => {
			const thread = makeThread();
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);
			agentExecutionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([[thread.id, 'chat']]),
			);

			await expect(
				service.classifyExistingDraftThread(thread.id, 'project-1', 'agent-1', 'user-1'),
			).resolves.toEqual({ usable: true, previewChat: true });
			expect(agentExecutionThreadRepository.findOneBy).toHaveBeenCalledTimes(1);
			expect(agentExecutionRepository.findFirstSourceByThreadIds).toHaveBeenCalledWith([thread.id]);
		});

		it('classifies a non-preview top-level draft thread as usable with previewChat false', async () => {
			const thread = makeThread();
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);
			agentExecutionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([[thread.id, 'mcp']]),
			);

			await expect(
				service.classifyExistingDraftThread(thread.id, 'project-1', 'agent-1', 'user-1'),
			).resolves.toEqual({ usable: true, previewChat: false });
			expect(agentExecutionThreadRepository.findOneBy).toHaveBeenCalledTimes(1);
			expect(agentExecutionRepository.findFirstSourceByThreadIds).toHaveBeenCalledWith([thread.id]);
		});

		it('skips the first-source query for task threads', async () => {
			const thread = makeThread({ taskId: 'task-1' });
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);

			await expect(
				service.classifyExistingDraftThread(thread.id, 'project-1', 'agent-1', 'user-1'),
			).resolves.toEqual({ usable: true, previewChat: false });
			expect(agentExecutionRepository.findFirstSourceByThreadIds).not.toHaveBeenCalled();
		});

		it.each<{ name: string; thread: AgentExecutionThread | null }>([
			{ name: 'missing thread', thread: null },
			{ name: 'other owner', thread: makeThread({ ownerId: 'other-user' }) },
			{ name: 'shared session', thread: makeThread({ accessScope: 'project', ownerId: null }) },
			{ name: 'sub-agent session', thread: makeThread({ parentThreadId: 'parent' }) },
			{ name: 'other project', thread: makeThread({ projectId: 'other-project' }) },
			{ name: 'other agent', thread: makeThread({ agentId: 'other-agent' }) },
		])('returns unusable without querying first source for $name', async ({ thread }) => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);

			await expect(
				service.classifyExistingDraftThread('thread-1', 'project-1', 'agent-1', 'user-1'),
			).resolves.toEqual({ usable: false, previewChat: false });
			expect(agentExecutionRepository.findFirstSourceByThreadIds).not.toHaveBeenCalled();
		});
	});

	describe('canUseProductionChatThread', () => {
		it.each([
			{ source: 'n8n_chat_production', allowed: true },
			{ source: 'n8n_chat', allowed: false },
			{ source: 'chat', allowed: false },
		])('checks the first source: $source', async ({ source, allowed }) => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			agentExecutionRepository.findFirstSourceByThreadIds.mockResolvedValue(
				new Map([['thread-1', source]]),
			);
			expect(
				await service.canUseProductionChatThread(
					'thread-1',
					'project-1',
					'agent-1',
					'user-1',
					'existing',
				),
			).toBe(allowed);
		});

		it('rejects a new session ID that another memory scope already uses', async () => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(null);
			memoryBackend.getThread.mockResolvedValue(mock({ resourceId: 'draft-chat:user-1' }));
			expect(
				await service.canUseProductionChatThread(
					'thread-1',
					'project-1',
					'agent-1',
					'user-1',
					'new',
				),
			).toBe(false);
		});

		it('rejects another owner and an unknown existing session', async () => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(
				makeThread({ ownerId: 'other-user' }),
			);
			expect(
				await service.canUseProductionChatThread(
					'thread-1',
					'project-1',
					'agent-1',
					'user-1',
					'existing',
				),
			).toBe(false);
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(null);
			expect(
				await service.canUseProductionChatThread(
					'thread-1',
					'project-1',
					'agent-1',
					'user-1',
					'existing',
				),
			).toBe(false);
		});
	});

	describe('getThreadDetail', () => {
		it('omits blank input text from history and keeps the attachment and original content', async () => {
			const message = Object.assign(new AgentMessageEntity(), {
				id: 'message-1',
				createdAt: new Date('2026-05-07T10:00:00Z'),
				content: {
					role: 'user',
					content: [
						{ type: 'text', text: ' \n\t ' },
						{
							type: 'file',
							mediaType: 'image/png',
							fileRef: { id: 'attachment-1', fileName: 'image.png', sizeBytes: 3 },
						},
					],
				},
			});
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			agentExecutionRepository.findByThreadIdOrdered.mockResolvedValue([
				mock<AgentExecution>({ id: 'execution-1', storedAt: 'db' }),
			]);
			messageRepository.findExecutionInputs.mockResolvedValue(
				new Map([['execution-1', [message]]]),
			);

			const result = await service.getThreadDetail('thread-1', 'project-1', 'agent-1', 'user-1');

			expect(result?.executions[0].inputMessages?.[0].content).toEqual([
				{
					type: 'file',
					fileId: 'attachment-1',
					fileName: 'image.png',
					mimeType: 'image/png',
					sizeBytes: 3,
				},
			]);
			expect(message.content).toMatchObject({
				content: [
					{ type: 'text', text: ' \n\t ' },
					{ type: 'file', fileRef: { id: 'attachment-1' } },
				],
			});
		});

		it('gives user messages the references that a system agent reads from their model input', async () => {
			const modelContent = {
				role: 'user' as const,
				content: [{ type: 'text' as const, text: '<thread-context>…</thread-context>\n\nFix it' }],
			};
			const withModelInput = Object.assign(new AgentMessageEntity(), {
				id: 'message-1',
				createdAt: new Date('2026-05-07T10:00:00Z'),
				content: { role: 'user', content: [{ type: 'text', text: 'Fix it' }] },
				modelContent,
			});
			const withoutModelInput = Object.assign(new AgentMessageEntity(), {
				id: 'message-2',
				createdAt: new Date('2026-05-07T10:01:00Z'),
				content: { role: 'user', content: [{ type: 'text', text: 'Thanks' }] },
				modelContent: null,
			});
			const readMessageReferences = vi.fn(() => [{ type: 'workflow', id: 'wf-1' }]);
			systemAgentRegistry.register(
				mock<SystemAgentProvider>({ agentId: 'agent-1', readMessageReferences }),
			);
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			agentExecutionRepository.findByThreadIdOrdered.mockResolvedValue([
				mock<AgentExecution>({ id: 'execution-1', storedAt: 'db' }),
				mock<AgentExecution>({ id: 'execution-2', storedAt: 'db' }),
			]);
			messageRepository.findExecutionInputs.mockResolvedValue(
				new Map([
					['execution-1', [withModelInput]],
					['execution-2', [withoutModelInput]],
				]),
			);

			const result = await service.getThreadDetail('thread-1', 'project-1', 'agent-1', 'user-1');

			expect(readMessageReferences).toHaveBeenCalledExactlyOnceWith(modelContent);
			expect(result?.executions[0].inputMessages?.[0].references).toEqual([
				{ type: 'workflow', id: 'wf-1' },
			]);
			expect(result?.executions[1].inputMessages?.[0].references).toBeUndefined();
		});

		it.each(['user', 'project'] as const)(
			'returns readable %s thread executions',
			async (accessScope) => {
				const thread = makeThread({
					accessScope,
					ownerId: accessScope === 'user' ? 'user-1' : null,
				});
				const executions = [{ id: 'execution-1', storedAt: 'db' }] as AgentExecution[];
				agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);
				agentExecutionRepository.findByThreadIdOrdered.mockResolvedValue(executions);

				const result = await service.getThreadDetail('thread-1', 'project-1', 'agent-1', 'user-1');

				expect(result).toEqual({ thread, executions });
			},
		);

		it('returns inline progress for running executions', async () => {
			const thread = makeThread();
			const partial = [{ type: 'text', content: 'Working', timestamp: 1, endTime: 2 }] as const;
			const execution = {
				id: 'execution-1',
				status: 'running',
				storedAt: 'db',
				timeline: [...partial],
			} as AgentExecution;
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);
			agentExecutionRepository.findByThreadIdOrdered.mockResolvedValue([execution]);

			const result = await service.getThreadDetail('thread-1', 'project-1', 'agent-1', 'user-1');

			expect(result?.executions[0]?.timeline).toEqual(partial);
		});

		it('hydrates blob-stored timelines from the log store', async () => {
			const dbEvent = {
				type: 'tool-call' as const,
				kind: 'tool' as const,
				name: 'lookup',
				toolCallId: 'tc-db',
				input: {},
				output: {},
				startTime: 0,
				endTime: 123,
				success: true,
			};
			const fsEvent = {
				type: 'tool-call' as const,
				kind: 'tool' as const,
				name: 'lookup',
				toolCallId: 'tc-fs',
				input: {},
				output: {},
				startTime: 0,
				endTime: 456,
				success: true,
			};
			const executions = [
				{ id: 'execution-1', storedAt: 'db', timeline: [dbEvent] },
				{ id: 'execution-2', storedAt: 'fs', timeline: null },
				{ id: 'execution-3', storedAt: 'fs', timeline: null },
			] as AgentExecution[];
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			agentExecutionRepository.findByThreadIdOrdered.mockResolvedValue(executions);
			agentExecutionLogStore.hasLocation.mockReturnValue(true);
			agentExecutionLogStore.readMany.mockResolvedValue(
				new Map([['execution-2', { timeline: [fsEvent], version: 1 }]]),
			);

			const result = await service.getThreadDetail('thread-1', 'project-1', 'agent-1', 'user-1');

			expect(agentExecutionLogStore.readMany).toHaveBeenCalledWith([
				{ agentId: 'agent-1', threadId: 'thread-1', executionId: 'execution-2', storedAt: 'fs' },
				{ agentId: 'agent-1', threadId: 'thread-1', executionId: 'execution-3', storedAt: 'fs' },
			]);
			expect(result?.executions[0].timeline).toEqual([dbEvent]);
			expect(result?.executions[1].timeline).toEqual([fsEvent]);
			expect(result?.executions[2].timeline).toBeNull();
		});

		it('returns the thread with null timelines when the blob read fails', async () => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			agentExecutionRepository.findByThreadIdOrdered.mockResolvedValue([
				{ id: 'execution-1', storedAt: 'fs', timeline: null },
			] as AgentExecution[]);
			agentExecutionLogStore.hasLocation.mockReturnValue(true);
			agentExecutionLogStore.readMany.mockRejectedValue(new Error('fs read failed'));

			const result = await service.getThreadDetail('thread-1', 'project-1', 'agent-1', 'user-1');

			expect(result).not.toBeNull();
			expect(result!.executions[0].timeline).toBeNull();
			expect(errorReporter.error).toHaveBeenCalledWith(expect.any(Error));
		});

		it.each([
			{ name: 'project', thread: makeThread({ projectId: 'other-project' }) },
			{ name: 'agent', thread: makeThread({ agentId: 'other-agent' }) },
			{ name: 'owner', thread: makeThread({ ownerId: 'other-user' }) },
			{ name: 'unresolved owner', thread: makeThread({ ownerId: null }) },
		])('does not read executions for a thread outside the requested $name', async ({ thread }) => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(thread);

			await expect(
				service.getThreadDetail('thread-1', 'project-1', 'agent-1', 'user-1'),
			).resolves.toBeNull();
			expect(agentExecutionRepository.findByThreadIdOrdered).not.toHaveBeenCalled();
		});
	});

	describe('findExecutionTimeline', () => {
		const hostEvent = {
			type: 'host-event' as const,
			name: 'assistant-trace',
			key: 'turn',
			payload: { langsmithRunId: 'root-1' },
			timestamp: 1,
		};

		it('returns the inline timeline of an execution of the thread', async () => {
			agentExecutionRepository.findExecution.mockResolvedValue({
				id: 'execution-1',
				threadId: 'thread-1',
				storedAt: 'db',
				timeline: [hostEvent],
			} as AgentExecution);

			await expect(
				service.findExecutionTimeline('agent-1', 'thread-1', 'execution-1'),
			).resolves.toEqual([hostEvent]);
			expect(agentExecutionLogStore.readMany).not.toHaveBeenCalled();
		});

		it('reads a timeline that moved to blob storage', async () => {
			agentExecutionRepository.findExecution.mockResolvedValue({
				id: 'execution-1',
				threadId: 'thread-1',
				storedAt: 'fs',
				timeline: null,
			} as AgentExecution);
			agentExecutionLogStore.hasLocation.mockReturnValue(true);
			agentExecutionLogStore.readMany.mockResolvedValue(
				new Map([['execution-1', { timeline: [hostEvent], version: 1 }]]),
			);

			await expect(
				service.findExecutionTimeline('agent-1', 'thread-1', 'execution-1'),
			).resolves.toEqual([hostEvent]);
			expect(agentExecutionLogStore.readMany).toHaveBeenCalledWith([
				{ agentId: 'agent-1', threadId: 'thread-1', executionId: 'execution-1', storedAt: 'fs' },
			]);
		});

		it('returns null for an execution of another thread', async () => {
			agentExecutionRepository.findExecution.mockResolvedValue({
				id: 'execution-1',
				threadId: 'other-thread',
				storedAt: 'db',
				timeline: [hostEvent],
			} as AgentExecution);

			await expect(
				service.findExecutionTimeline('agent-1', 'thread-1', 'execution-1'),
			).resolves.toBeNull();
		});

		it('returns null for an unknown execution', async () => {
			agentExecutionRepository.findExecution.mockResolvedValue(null);

			await expect(
				service.findExecutionTimeline('agent-1', 'thread-1', 'execution-1'),
			).resolves.toBeNull();
		});
	});

	describe('getThreadDetailPage', () => {
		const execution = (id: string, minute: number) =>
			({
				id,
				storedAt: 'db',
				createdAt: new Date(`2026-05-07T10:${String(minute).padStart(2, '0')}:00Z`),
			}) as AgentExecution;

		beforeEach(() => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			messageRepository.continuesExecution.mockResolvedValue(false);
		});

		it('returns the newest turns oldest first, and reports older turns', async () => {
			agentExecutionRepository.findByThreadIdNewestFirst.mockResolvedValue([
				execution('execution-4', 4),
				execution('execution-3', 3),
				execution('execution-2', 2),
			]);

			const result = await service.getThreadDetailPage(
				'thread-1',
				'project-1',
				'agent-1',
				'user-1',
				{ limit: 2 },
			);

			expect(agentExecutionRepository.findByThreadIdNewestFirst).toHaveBeenCalledWith(
				'thread-1',
				3,
				undefined,
			);
			expect(result?.executions.map(({ id }) => id)).toEqual(['execution-3', 'execution-4']);
			expect(result?.hasOlder).toBe(true);
		});

		it('reports no older turns on the last page', async () => {
			const before = { createdAt: new Date('2026-05-07T10:03:00Z'), id: 'execution-3' };
			agentExecutionRepository.findByThreadIdNewestFirst.mockResolvedValue([
				execution('execution-2', 2),
				execution('execution-1', 1),
			]);

			const result = await service.getThreadDetailPage(
				'thread-1',
				'project-1',
				'agent-1',
				'user-1',
				{ limit: 2, before },
			);

			expect(agentExecutionRepository.findByThreadIdNewestFirst).toHaveBeenCalledWith(
				'thread-1',
				3,
				before,
			);
			expect(result?.executions.map(({ id }) => id)).toEqual(['execution-1', 'execution-2']);
			expect(result?.hasOlder).toBe(false);
		});

		it('keeps a resumed turn on the page of the execution that it continues', async () => {
			const suspended = execution('execution-2', 2);
			const first = execution('execution-1', 1);
			agentExecutionRepository.findByThreadIdNewestFirst
				.mockResolvedValueOnce([
					execution('execution-4', 4),
					execution('execution-3', 3),
					suspended,
				])
				.mockResolvedValueOnce([first]);
			messageRepository.continuesExecution.mockImplementation(
				async (executionId, predecessorId) =>
					executionId === 'execution-3' && predecessorId === 'execution-2',
			);

			const result = await service.getThreadDetailPage(
				'thread-1',
				'project-1',
				'agent-1',
				'user-1',
				{ limit: 2 },
			);

			expect(agentExecutionRepository.findByThreadIdNewestFirst).toHaveBeenLastCalledWith(
				'thread-1',
				1,
				suspended,
			);
			expect(result?.executions.map(({ id }) => id)).toEqual([
				'execution-2',
				'execution-3',
				'execution-4',
			]);
			expect(result?.hasOlder).toBe(true);
		});

		it('keeps a resume without input links on the page of the execution before it', async () => {
			// Resumes from before input messages were linked have only their status.
			const resumed = { ...execution('execution-3', 3), hitlStatus: 'resumed' } as AgentExecution;
			const suspended = execution('execution-2', 2);
			agentExecutionRepository.findByThreadIdNewestFirst
				.mockResolvedValueOnce([execution('execution-4', 4), resumed, suspended])
				.mockResolvedValueOnce([]);

			const result = await service.getThreadDetailPage(
				'thread-1',
				'project-1',
				'agent-1',
				'user-1',
				{ limit: 2 },
			);

			expect(messageRepository.continuesExecution).not.toHaveBeenCalled();
			expect(result?.executions.map(({ id }) => id)).toEqual([
				'execution-2',
				'execution-3',
				'execution-4',
			]);
			expect(result?.hasOlder).toBe(false);
		});

		it('does not read executions for a thread outside the requested owner', async () => {
			agentExecutionThreadRepository.findOneBy.mockResolvedValue(
				makeThread({ ownerId: 'other-user' }),
			);

			await expect(
				service.getThreadDetailPage('thread-1', 'project-1', 'agent-1', 'user-1', { limit: 2 }),
			).resolves.toBeNull();
			expect(agentExecutionRepository.findByThreadIdNewestFirst).not.toHaveBeenCalled();
		});
	});

	describe('findLatestSuspendedRun', () => {
		it('delegates to the repository and returns its result', async () => {
			const suspended = { id: 'execution-1', source: 'telegram' } as AgentExecution;
			agentExecutionRepository.findLatestSuspendedByThreadId.mockResolvedValue(suspended);

			const result = await service.findLatestSuspendedRun('thread-1');

			expect(agentExecutionRepository.findLatestSuspendedByThreadId).toHaveBeenCalledWith(
				'thread-1',
			);
			expect(result).toBe(suspended);
		});

		it('returns null when there is no suspended execution in the thread', async () => {
			agentExecutionRepository.findLatestSuspendedByThreadId.mockResolvedValue(null);

			const result = await service.findLatestSuspendedRun('thread-1');

			expect(result).toBeNull();
		});
	});

	describe('deleteThread', () => {
		const wakeupTimerService = mockInstance(AgentWakeupTimerService);

		it('deletes thread memory, attachments, and the execution thread, and ends its run', async () => {
			agentExecutionThreadRepository.deleteSession.mockResolvedValue({
				status: 'deleted',
				refs: [
					{
						agentId: 'agent-1',
						threadId: 'thread-1',
						attachmentBinaryDataIds: ['binary-1'],
						executionLogs: [],
					},
				],
			});

			const result = await service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1');

			expect(result).toBe(true);
			expect(agentExecutionThreadRepository.deleteSession).toHaveBeenCalledWith(
				'project-1',
				'agent-1',
				'thread-1',
				'user-1',
				{},
			);
			expect(n8nMemory.getImplementation).toHaveBeenCalledWith('agent-1');
			expect(memoryBackend.deleteThread).toHaveBeenCalledWith('thread-1', {});
			expect(agentChatAttachmentService.deleteStoredData).toHaveBeenCalledWith(['binary-1'], {
				threadId: 'thread-1',
			});
			// A suspended run can still hold a cloud browser session. This event releases it.
			expect(eventService.emit).toHaveBeenCalledWith('agent-run-ended', { threadId: 'thread-1' });
		});

		it('deletes blob-stored logs when deleting a thread', async () => {
			agentExecutionThreadRepository.deleteSession.mockResolvedValue({
				status: 'deleted',
				refs: [
					{
						agentId: 'agent-1',
						threadId: 'thread-1',
						attachmentBinaryDataIds: [],
						executionLogs: [{ id: 'execution-1', storedAt: 'fs' }],
					},
				],
			});

			const result = await service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1');

			expect(result).toBe(true);
			expect(agentExecutionLogStore.delete).toHaveBeenCalledWith([
				{ agentId: 'agent-1', threadId: 'thread-1', executionId: 'execution-1', storedAt: 'fs' },
			]);
		});

		it('uses the descendant agent and thread for memory and external cleanup', async () => {
			const childMemory = mock<N8nMemoryImplementation>();
			n8nMemory.getImplementation.mockImplementation((agentId) =>
				agentId === 'agent-2' ? childMemory : memoryBackend,
			);
			agentExecutionThreadRepository.deleteSession.mockResolvedValue({
				status: 'deleted',
				refs: [
					{
						agentId: 'agent-1',
						threadId: 'thread-1',
						attachmentBinaryDataIds: ['binary-1'],
						executionLogs: [{ id: 'execution-1', storedAt: 'fs' }],
					},
					{
						agentId: 'agent-2',
						threadId: 'thread-2',
						attachmentBinaryDataIds: ['binary-2'],
						executionLogs: [{ id: 'execution-2', storedAt: 's3' }],
					},
				],
			});

			expect(await service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1')).toBe(true);

			expect(memoryBackend.deleteThread).toHaveBeenCalledExactlyOnceWith('thread-1', {});
			expect(childMemory.deleteThread).toHaveBeenCalledExactlyOnceWith('thread-2', {});
			expect(wakeupTimerService.cleanupDeletedThread).toHaveBeenCalledWith('thread-1');
			expect(wakeupTimerService.cleanupDeletedThread).toHaveBeenCalledWith('thread-2');
			expect(agentChatAttachmentService.deleteStoredData).toHaveBeenCalledWith(['binary-2'], {
				threadId: 'thread-2',
			});
			expect(agentExecutionLogStore.delete).toHaveBeenCalledWith([
				{ agentId: 'agent-2', threadId: 'thread-2', executionId: 'execution-2', storedAt: 's3' },
			]);
			expect(eventService.emit.mock.calls).toEqual([
				['agent-run-ended', { threadId: 'thread-1' }],
				['agent-run-ended', { threadId: 'thread-2' }],
			]);
		});

		it.each(['thread-1', 'thread-2'])(
			'reports session deletion when the logs for %s fail to delete',
			async (failedThreadId) => {
				agentExecutionThreadRepository.deleteSession.mockResolvedValue({
					status: 'deleted',
					refs: [
						{
							agentId: 'agent-1',
							threadId: 'thread-1',
							attachmentBinaryDataIds: ['binary-1'],
							executionLogs: [{ id: 'execution-1', storedAt: 'fs' }],
						},
						{
							agentId: 'agent-2',
							threadId: 'thread-2',
							attachmentBinaryDataIds: ['binary-2'],
							executionLogs: [{ id: 'execution-2', storedAt: 's3' }],
						},
					],
				});
				agentExecutionLogStore.delete.mockImplementation(async (refs) => {
					if (refs.some(({ threadId }) => threadId === failedThreadId)) {
						throw new Error('store down');
					}
				});

				await expect(
					service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1'),
				).resolves.toBe(true);
				expect(agentExecutionLogStore.delete).toHaveBeenCalledTimes(2);
				expect(agentExecutionLogStore.delete).toHaveBeenCalledWith([
					{ agentId: 'agent-1', threadId: 'thread-1', executionId: 'execution-1', storedAt: 'fs' },
				]);
				expect(agentExecutionLogStore.delete).toHaveBeenCalledWith([
					{ agentId: 'agent-2', threadId: 'thread-2', executionId: 'execution-2', storedAt: 's3' },
				]);
				expect(agentChatAttachmentService.deleteStoredData).toHaveBeenCalledTimes(2);
				expect(agentChatAttachmentService.deleteStoredData).toHaveBeenCalledWith(['binary-1'], {
					threadId: 'thread-1',
				});
				expect(agentChatAttachmentService.deleteStoredData).toHaveBeenCalledWith(['binary-2'], {
					threadId: 'thread-2',
				});
			},
		);

		it('does not clean SDK memory when the execution thread is not found', async () => {
			agentExecutionThreadRepository.deleteSession.mockResolvedValue(null);

			const result = await service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1');

			expect(result).toBe(false);
			expect(n8nMemory.getImplementation).not.toHaveBeenCalled();
			expect(memoryBackend.deleteThread).not.toHaveBeenCalled();
			expect(agentChatAttachmentService.deleteStoredData).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalledWith('agent-run-ended', expect.anything());
		});

		it('clears the session bindings of the deleted thread after the delete', async () => {
			agentExecutionThreadRepository.deleteSession.mockResolvedValue({
				status: 'deleted',
				refs: [
					{
						agentId: 'agent-1',
						threadId: 'thread-1',
						attachmentBinaryDataIds: [],
						executionLogs: [],
					},
				],
			});
			integrationMessageContext.findBoundThreadIds.mockResolvedValue(['agent-1:whatsapp:1']);

			const result = await service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1');

			expect(result).toBe(true);
			expect(integrationMessageContext.findBoundThreadIds).toHaveBeenCalledWith('thread-1', {});
			expect(integrationMessageContext.findBoundThreadIds.mock.invocationCallOrder[0]).toBeLessThan(
				memoryBackend.deleteThread.mock.invocationCallOrder[0],
			);
			expect(integrationMessageContext.clearSessionBindings).toHaveBeenCalledWith('thread-1', [
				'agent-1:whatsapp:1',
			]);
			expect(memoryBackend.deleteThread.mock.invocationCallOrder[0]).toBeLessThan(
				integrationMessageContext.clearSessionBindings.mock.invocationCallOrder[0],
			);
		});

		it('keeps the session bindings when the session is busy', async () => {
			agentExecutionThreadRepository.deleteSession.mockResolvedValue({ status: 'busy' });

			await expect(
				service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1'),
			).rejects.toThrow('The session has active work and cannot be deleted');

			expect(integrationMessageContext.findBoundThreadIds).not.toHaveBeenCalled();
			expect(integrationMessageContext.clearSessionBindings).not.toHaveBeenCalled();
			// The running turn still uses its session.
			expect(eventService.emit).not.toHaveBeenCalledWith('agent-run-ended', expect.anything());
		});

		it('reports the deletion when the session bindings fail to clear', async () => {
			agentExecutionThreadRepository.deleteSession.mockResolvedValue({
				status: 'deleted',
				refs: [
					{
						agentId: 'agent-1',
						threadId: 'thread-1',
						attachmentBinaryDataIds: [],
						executionLogs: [],
					},
				],
			});
			integrationMessageContext.findBoundThreadIds.mockResolvedValue(['agent-1:whatsapp:1']);
			integrationMessageContext.clearSessionBindings.mockRejectedValue(new Error('db down'));

			await expect(
				service.deleteThread('project-1', 'agent-1', 'thread-1', 'user-1'),
			).resolves.toBe(true);
		});
	});

	describe('deleteMemoryThreadsForAgent', () => {
		it('deletes the memory threads of the agent sessions in bulk', async () => {
			agentExecutionThreadRepository.findIdsByAgentId.mockResolvedValue(['thread-1', 'thread-2']);

			await service.deleteMemoryThreadsForAgent('agent-1');

			expect(agentExecutionThreadRepository.findIdsByAgentId).toHaveBeenCalledWith('agent-1');
			expect(n8nMemory.getImplementation).toHaveBeenCalledWith('agent-1');
			expect(memoryBackend.deleteThreads).toHaveBeenCalledWith(['thread-1', 'thread-2']);
		});
	});

	describe('deleteMemoryThreadsForProject', () => {
		it('cleans project sessions grouped by agent, including instance agents', async () => {
			agentExecutionThreadRepository.findMemoryThreadsForProject.mockResolvedValue([
				{ id: 'thread-1', agentId: 'agent-1' },
				{ id: 'thread-2', agentId: 'instance-agent' },
			]);

			await service.deleteMemoryThreadsForProject('project-1');

			expect(agentExecutionThreadRepository.findMemoryThreadsForProject).toHaveBeenCalledWith(
				'project-1',
			);
			expect(n8nMemory.getImplementation.mock.calls).toEqual([['agent-1'], ['instance-agent']]);
			expect(memoryBackend.deleteThreads.mock.calls).toEqual([[['thread-1']], [['thread-2']]]);
		});
	});

	describe('deleteExecutionLogsForProject', () => {
		it('deletes project log blobs with their owning agent and storage location', async () => {
			agentExecutionRepository.findBlobRefsByProjectId.mockResolvedValue([
				{ id: 'exec-1', threadId: 'thread-1', agentId: 'project-agent', storedAt: 'fs' },
				{ id: 'exec-2', threadId: 'thread-2', agentId: 'instance-agent', storedAt: 's3' },
				{ id: 'exec-3', threadId: 'thread-3', agentId: 'instance-agent', storedAt: 'db' },
			]);

			await service.deleteExecutionLogsForProject('project-1');

			expect(agentExecutionRepository.findBlobRefsByProjectId).toHaveBeenCalledWith('project-1');
			expect(agentExecutionLogStore.delete).toHaveBeenCalledExactlyOnceWith([
				{ executionId: 'exec-1', threadId: 'thread-1', agentId: 'project-agent', storedAt: 'fs' },
				{ executionId: 'exec-2', threadId: 'thread-2', agentId: 'instance-agent', storedAt: 's3' },
			]);
		});
	});

	describe('deleteExecutionLogsForAgent', () => {
		it('deletes all blob-stored logs for an agent', async () => {
			agentExecutionRepository.findBlobRefsByAgentId.mockResolvedValue([
				{ id: 'execution-1', threadId: 'thread-1', storedAt: 'fs' },
				{ id: 'execution-2', threadId: 'thread-2', storedAt: 's3' },
			]);

			await service.deleteExecutionLogsForAgent('agent-1');

			expect(agentExecutionLogStore.delete).toHaveBeenCalledWith([
				{ agentId: 'agent-1', threadId: 'thread-1', executionId: 'execution-1', storedAt: 'fs' },
				{ agentId: 'agent-1', threadId: 'thread-2', executionId: 'execution-2', storedAt: 's3' },
			]);
		});
	});

	describe('activateExecution goal-based session start telemetry', () => {
		const baseParams = {
			projectId: 'project-1',
			agentId: 'agent-1',
			agentName: 'Researcher',
			threadId: 'thread-1',
			resourceId: 'user-1',
			userMessage: 'Hello',
			access: previewAccess,
			source: 'task',
			telemetry: {
				userId: 'user-1',
				runType: 'production' as const,
				configuration: {
					model: 'openai/gpt-4o',
					channels: [],
					tool_types: [],
					tool_count: 0,
					num_skills: 0,
					memory_type: 'none' as const,
				},
			},
		};

		it('tracks session start for a newly created top-level project agent thread', () => {
			vi.useFakeTimers();
			try {
				const execution = mock<AgentExecution>({ id: 'exec-1' });
				service.activateExecution(
					{ execution, threadCreated: true, inputMessageIds: [] },
					baseParams,
				);

				expect(goalBasedTelemetry.trackSessionStarted).toHaveBeenCalledExactlyOnceWith({
					agentId: 'agent-1',
					threadId: 'thread-1',
					userId: 'user-1',
					runType: 'production',
					source: 'task',
				});
			} finally {
				vi.useRealTimers();
			}
		});

		it('does not track session start for an existing thread, delegated child thread, or system agent', () => {
			vi.useFakeTimers();
			try {
				const execution = mock<AgentExecution>({ id: 'exec-2' });
				systemAgentRegistry.register({ agentId: 'assistant', name: 'n8n Assistant' } as never);

				service.activateExecution(
					{ execution, threadCreated: false, inputMessageIds: [] },
					baseParams,
				);
				service.activateExecution(
					{ execution, threadCreated: true, inputMessageIds: [] },
					{
						...baseParams,
						threadMetadata: { parentThreadId: 'parent-1', parentAgentId: 'agent-0' },
					},
				);
				service.activateExecution(
					{ execution, threadCreated: true, inputMessageIds: [] },
					{ ...baseParams, agentId: 'assistant' },
				);

				expect(goalBasedTelemetry.trackSessionStarted).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('toSessionStatus with pending wakeups', () => {
		it.each([
			['running', true, 'running'],
			['error', true, 'error'],
			['awaiting', true, 'awaiting'],
			['success', true, 'awaiting'],
			['cancelled', true, 'awaiting'],
			[undefined, true, 'awaiting'],
			['success', false, 'succeeded'],
			['cancelled', false, 'cancelled'],
			[undefined, false, null],
		] as const)(
			'derives status for latest=%s hasPendingWakeup=%s -> %s',
			(latestStatus, hasPendingWakeup, expected) => {
				expect(toSessionStatus(latestStatus, hasPendingWakeup)).toBe(expected);
			},
		);
	});

	describe('getThreadDetail wakeup timers', () => {
		it('maps pending and fired wakeup timers into thread detail with targetThreadId for new_session', async () => {
			const wakeupTimerRepository = mock<AgentWakeupTimerRepository>();
			const createdAt = new Date('2026-12-15T10:00:00.000Z');
			const wakeAt = new Date('2026-12-15T11:00:00.000Z');
			const firedAt = new Date('2026-12-15T11:00:02.000Z');

			wakeupTimerRepository.findPendingByThread.mockResolvedValue([
				{
					id: 'timer-pending',
					agentId: 'agent-1',
					projectId: 'project-1',
					threadId: 'thread-1',
					resourceId: 'draft-chat:user-1',
					principalHash: null,
					executionId: null,
					wakeAt,
					reason: 'Check build',
					mode: 'same_session',
					status: 'pending',
					metadata: { source_app: 'calendar' },
					firedAt: null,
					cancelledAt: null,
					createdAt,
					updatedAt: createdAt,
				} as unknown as AgentWakeupTimer,
			]);
			wakeupTimerRepository.findFiredByThread.mockResolvedValue([
				{
					id: 'timer-fired',
					agentId: 'agent-1',
					projectId: 'project-1',
					threadId: 'thread-1',
					resourceId: 'draft-chat:user-1',
					principalHash: null,
					executionId: null,
					wakeAt,
					reason: 'Run fresh follow-up',
					mode: 'new_session',
					status: 'fired',
					metadata: null,
					firedAt,
					cancelledAt: null,
					createdAt,
					updatedAt: firedAt,
				} as unknown as AgentWakeupTimer,
			]);

			const serviceWithTimers = new AgentExecutionService(
				mockLogger(),
				agentExecutionRepository,
				agentExecutionThreadRepository,
				n8nMemory,
				telemetry,
				agentChatAttachmentService,
				agentExecutionLogStore,
				storageConfig,
				errorReporter,
				executionUpdateBroadcaster,
				checkpointStorage,
				txRunner,
				queueRepository,
				messageRepository,
				systemAgentRegistry,
				projectDeletion,
				attentionFlags,
				integrationMessageContext,
				executionMetrics,
				goalBasedTelemetry,
				traceCollection,
				eventService,
				testCluster({ instanceKey: 'instance-a' }),
				new AgentQueueMetrics(),
				agentsConfig,
				agentErrorWorkflowService,
				wakeupTimerRepository,
			);

			agentExecutionThreadRepository.findOneBy.mockResolvedValue(makeThread());
			agentExecutionRepository.findByThreadIdOrdered.mockResolvedValue([]);

			const detail = await serviceWithTimers.getThreadDetail(
				'thread-1',
				'project-1',
				'agent-1',
				'user-1',
			);

			expect(detail?.pendingWakeups).toEqual([
				expect.objectContaining({
					id: 'timer-pending',
					agentId: 'agent-1',
					projectId: 'project-1',
					threadId: 'thread-1',
					status: 'pending',
					mode: 'same_session',
					reason: 'Check build',
					metadata: { source_app: 'calendar' },
					wakeAt: wakeAt.toISOString(),
					createdAt: createdAt.toISOString(),
				}),
			]);
			expect(detail?.firedWakeups).toEqual([
				expect.objectContaining({
					id: 'timer-fired',
					status: 'fired',
					mode: 'new_session',
					targetThreadId: 'wakeup-timer-fired',
					firedAt: firedAt.toISOString(),
				}),
			]);
		});
	});
});
