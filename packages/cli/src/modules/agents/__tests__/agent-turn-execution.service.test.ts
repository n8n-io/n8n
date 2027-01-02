import type { EventService } from '@n8n/backend-services';
import { getModelCallContext, type ModelCallContext } from '@n8n/ai-utilities/model-usage';
import type {
	AgentDbMessage,
	Agent as RuntimeAgent,
	ExecutionOptions,
	SideCallUsageReport,
	StreamChunk,
	ThreadTitleUpdate,
	Workspace,
} from '@n8n/agents';
import type { AgentSseEvent, ToolCallSimulation } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { OperationContext } from '@n8n/db';
import type { Principal } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { AgentKnowledgeUsageTracker } from '../agent-knowledge-usage-tracker';
import type { AgentChatExecutionService } from '../agent-chat-execution.service';
import { AgentExecutionInterruptedError } from '../agent-execution-interrupted.error';
import type { AgentExecutionService, RecordMessageParams } from '../agent-execution.service';
import type { AgentMessageQueueService } from '../agent-message-queue.service';
import type { AgentMessageSteeringService } from '../agent-message-steering.service';
import type { AgentToolApprovalService } from '../agent-tool-approval.service';
import { AgentTurnExecutionService, type AgentTurnRequest } from '../agent-turn-execution.service';
import { AgentTurnTimeoutError } from '../agent-turn-timeout.error';
import { SESSION_STOPPED_REASON } from '../agent-session-stop-reason';
import type { ExecutionRecorder, TimelineEvent } from '../execution-recorder';
import { EXECUTION_METADATA_KEY } from '../types/agent-queued-message';
import { emitChunkEvents } from '../agent-sse-stream';
import type { AgentExecutionStreamChunk } from '../types/agent-steering';
import type { AgentTurnFinalizeOutcome } from '../types/agent-turn-outcome';
import type { AgentSandboxFilesService } from '../agent-sandbox-files.service';
import type { AgentChatSurface } from '../utils/agent-thread-access';

it('ends a preview turn stopped during preparation without recording an error', async () => {
	const executions = mock<AgentExecutionService>();
	const chatExecutions = mock<AgentChatExecutionService>();
	chatExecutions.withTurnLock.mockImplementation(
		async (_threadId, action) => await action(new AbortController().signal),
	);
	const service = new AgentTurnExecutionService(
		mock<Logger>(),
		executions,
		chatExecutions,
		mock<AgentMessageQueueService>(),
		mock<AgentMessageSteeringService>(),
		mock<AgentToolApprovalService>(),
		mock<AgentKnowledgeUsageTracker>(),
		mock<AgentSandboxFilesService>(),
		mock<EventService>(),
	);
	const controller = new AbortController();
	const turn: AgentTurnRequest = {
		type: 'start',
		input: 'Continue',
		options: { abortSignal: controller.signal },
		recording: {
			projectId: 'project',
			agentId: 'agent',
			agentName: 'Agent',
			threadId: 'thread',
			resourceId: 'draft-chat:user',
			userMessage: 'Continue',
			source: 'chat',
			access: { accessScope: 'user', ownerId: 'user' },
		},
	};
	const chunks = [];
	for await (const chunk of service.execute({
		agentInstance: mock(),
		toolRegistry: new Map(),
		mcpServerAttributions: new Map(),
		context: turn.recording,
		chatSurface: 'preview',
		prepare: async () => {
			controller.abort();
			return turn;
		},
	}))
		chunks.push(chunk);
	expect(chunks).toEqual([]);
	expect(executions.startExecutionRecording).not.toHaveBeenCalled();
});

describe('onBeforeFinalize', () => {
	function streamOf(chunks: StreamChunk[]): ReadableStream<StreamChunk> {
		return new ReadableStream({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(chunk);
				controller.close();
			},
		});
	}

	/** Run one admitted turn that streams `chunks`, and return what the hook got. */
	async function runTurn(
		chunks: StreamChunk[],
		options: {
			chatSurface?: AgentChatSurface;
			abortController?: AbortController;
			onBeforeFinalize?: (outcome: AgentTurnFinalizeOutcome) => Promise<void>;
			onRecorderCreated?: (recorder: ExecutionRecorder) => void;
			beforeStream?: () => void;
			streamError?: Error;
			expectedError?: Error;
			workspace?: Workspace;
			fileResourceId?: string;
			getToolSimulation?: (toolCallId: string) => ToolCallSimulation | undefined;
		} = {},
	) {
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		const chatExecutions = mock<AgentChatExecutionService>();
		chatExecutions.withTurnLock.mockImplementation(
			async (_threadId, action) => await action(new AbortController().signal),
		);
		chatExecutions.settle.mockImplementation(async (_executionId, finalize) => await finalize());
		const sandboxFiles = mock<AgentSandboxFilesService>();
		const service = new AgentTurnExecutionService(
			mock<Logger>(),
			executions,
			chatExecutions,
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			sandboxFiles,
			mock<EventService>(),
		);
		const agentInstance = mock<RuntimeAgent>();
		agentInstance.getWorkspace.mockReturnValue(options.workspace);
		agentInstance.stream.mockImplementation(async () => {
			options.beforeStream?.();
			if (options.streamError) throw options.streamError;
			return { stream: streamOf(chunks) } as never;
		});
		const abortController = options.abortController ?? new AbortController();
		const turn = {
			type: 'start',
			input: 'hello',
			options: { abortSignal: abortController.signal },
			recording: {
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				access: { accessScope: 'user', ownerId: 'user-1' },
			},
		} as unknown as AgentTurnRequest;
		const onBeforeFinalize = vi.fn(options.onBeforeFinalize ?? (async () => {}));
		const outputChunks: AgentExecutionStreamChunk[] = [];
		const collect = async () => {
			for await (const chunk of service.execute({
				admittedExecution: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: [] },
				agentInstance,
				toolRegistry: new Map(),
				mcpServerAttributions: new Map(),
				context: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
				...(options.fileResourceId ? { fileResourceId: options.fileResourceId } : {}),
				chatSurface: options.chatSurface,
				onBeforeFinalize,
				onRecorderCreated: options.onRecorderCreated,
				...(options.getToolSimulation ? { getToolSimulation: options.getToolSimulation } : {}),
				prepare: async () => turn,
			})) {
				outputChunks.push(chunk);
			}
		};
		if (options.expectedError) await expect(collect()).rejects.toBe(options.expectedError);
		else await collect();
		return { onBeforeFinalize, executions, chatExecutions, sandboxFiles, chunks: outputChunks };
	}

	function skillUpdate(change: 'updated' | 'restored'): StreamChunk {
		return {
			type: 'message',
			message: {
				type: 'custom',
				data: {
					type: 'n8n:runtime-skill-update',
					skillUpdate: {
						skillId: 'word',
						name: 'Word',
						version: 'v2',
						change,
						content: 'Return CHEESE.',
					},
				},
			},
		};
	}

	it.each([
		['system', 'updated'],
		['preview', 'restored'],
	] as const)(
		'keeps %s skill notices for %s out of preview activity',
		async (chatSurface, change) => {
			const { chunks, executions } = await runTurn(
				[skillUpdate(change), { type: 'finish', finishReason: 'stop' }],
				{ chatSurface },
			);
			expect(chunks.map((chunk) => chunk.type)).not.toContain('host-event');
			expect(executions.finalizeExecution.mock.calls[0][1].record.timeline).toEqual([]);
		},
	);

	it('shows the refreshed skill before the preview reply in the stream and history', async () => {
		const { chunks, executions } = await runTurn(
			[
				skillUpdate('updated'),
				{ type: 'text-delta', id: 't-1', delta: 'CHEESE' },
				{ type: 'finish', finishReason: 'stop' },
			],
			{ chatSurface: 'preview' },
		);

		const events: AgentSseEvent[] = [];
		for (const chunk of chunks) emitChunkEvents(chunk, (event) => events.push(event));
		const hint = { type: 'host-event', name: 'skill-updated', key: 'word', payload: 'Word' };
		expect(events).toEqual([
			hint,
			{ type: 'text-delta', id: 't-1', delta: 'CHEESE' },
			{ type: 'finish', finishReason: 'stop' },
		]);
		const { record } = executions.finalizeExecution.mock.calls[0][1];
		expect(record.timeline).toMatchObject([hint, { type: 'text', content: 'CHEESE' }]);
	});

	it('records how each tool call ran in a test run on the timeline', async () => {
		const simulation: ToolCallSimulation = {
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_write'],
		};
		let recorder: ExecutionRecorder | undefined;
		const getToolSimulation = vi.fn((toolCallId: string) =>
			toolCallId === 'call-sim' ? simulation : undefined,
		);

		await runTurn(
			[
				{ type: 'tool-call', toolCallId: 'call-sim', toolName: 'gmail_send', input: {} },
				{ type: 'tool-result', toolCallId: 'call-sim', toolName: 'gmail_send', output: 'ok' },
				{ type: 'tool-call', toolCallId: 'call-local', toolName: 'read_file', input: {} },
				{ type: 'tool-result', toolCallId: 'call-local', toolName: 'read_file', output: 'ok' },
				{ type: 'finish', finishReason: 'stop' },
			],
			{
				getToolSimulation,
				onRecorderCreated: (created) => {
					recorder = created;
				},
			},
		);

		const toolCalls = (recorder?.getMessageRecord().timeline ?? []).filter(
			(event) => event.type === 'tool-call',
		);
		expect(getToolSimulation.mock.calls).toEqual([['call-sim'], ['call-local']]);
		expect(toolCalls).toHaveLength(2);
		expect(toolCalls[0]).toMatchObject({ toolCallId: 'call-sim', simulation });
		expect(toolCalls[1]).toMatchObject({ toolCallId: 'call-local' });
		expect(toolCalls[1]).not.toHaveProperty('simulation');
	});

	describe('sandbox outputs', () => {
		const toolChunks = (toolName: string): StreamChunk[] => [
			{ type: 'tool-call', toolCallId: 'call-1', toolName, input: {} },
			{ type: 'tool-result', toolCallId: 'call-1', toolName, output: 'ok' },
			{ type: 'finish', finishReason: 'stop' },
		];

		it('stores the outputs of a turn that used the workspace before the hook runs', async () => {
			const workspace = mock<Workspace>();
			const { sandboxFiles, onBeforeFinalize } = await runTurn(
				toolChunks('workspace_execute_command'),
				{
					workspace,
				},
			);

			expect(sandboxFiles.syncOutputs).toHaveBeenCalledWith(workspace, {
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
			});
			expect(sandboxFiles.syncOutputs.mock.invocationCallOrder[0]).toBeLessThan(
				onBeforeFinalize.mock.invocationCallOrder[0],
			);
		});

		it('stores the outputs under the file resource of the turn', async () => {
			const workspace = mock<Workspace>();
			const { sandboxFiles } = await runTurn(toolChunks('workspace_write_file'), {
				workspace,
				fileResourceId: 'system-chat:user-1',
			});

			expect(sandboxFiles.syncOutputs).toHaveBeenCalledWith(workspace, {
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				resourceId: 'system-chat:user-1',
			});
		});

		it('does not sync a turn that did not use the workspace', async () => {
			const { sandboxFiles } = await runTurn(toolChunks('read_binary_data'), {
				workspace: mock<Workspace>(),
			});

			expect(sandboxFiles.syncOutputs).not.toHaveBeenCalled();
		});
	});

	it('broadcasts server duration with each model turn before finalization', async () => {
		vi.useFakeTimers();
		const start = Date.parse('2026-10-26T10:00:00Z');
		vi.setSystemTime(start);
		try {
			const first = { promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: 0.01 };
			const second = { promptTokens: 20, completionTokens: 10, totalTokens: 30, cost: 0.02 };
			const { executions } = await runTurn(
				[
					{ type: 'usage', model: 'test-model', usage: first },
					{ type: 'usage', model: 'test-model', usage: second },
					{ type: 'finish', finishReason: 'stop', usage: second },
				],
				{ beforeStream: () => vi.setSystemTime(start + 2300) },
			);
			expect(executions.reportUsage.mock.calls).toEqual([
				[
					{
						projectId: 'project-1',
						agentId: 'agent-1',
						threadId: 'thread-1',
						executionId: 'exec-1',
					},
					first,
					2300,
				],
				[
					{
						projectId: 'project-1',
						agentId: 'agent-1',
						threadId: 'thread-1',
						executionId: 'exec-1',
					},
					second,
					2300,
				],
			]);
			expect(executions.reportUsage.mock.invocationCallOrder[1]).toBeLessThan(
				executions.finalizeExecution.mock.invocationCallOrder[0],
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('reports a completed turn once, before the record is stored', async () => {
		const { onBeforeFinalize, executions } = await runTurn([
			{ type: 'text-delta', id: 't-1', delta: 'Hello' },
			{ type: 'finish', finishReason: 'stop' },
		]);

		expect(onBeforeFinalize).toHaveBeenCalledTimes(1);
		expect(onBeforeFinalize).toHaveBeenCalledWith({ executionId: 'exec-1', status: 'completed' });
		const [hookCall] = onBeforeFinalize.mock.invocationCallOrder;
		const [finalizeCall] = executions.finalizeExecution.mock.invocationCallOrder;
		expect(hookCall).toBeLessThan(finalizeCall);
	});

	it('stores events that the hook records with the turn', async () => {
		let recorder: ExecutionRecorder | undefined;
		const { executions } = await runTurn(
			[
				{ type: 'text-delta', id: 't-1', delta: 'Hello' },
				{ type: 'finish', finishReason: 'stop' },
			],
			{
				onRecorderCreated: (created) => {
					recorder = created;
				},
				onBeforeFinalize: async () => {
					recorder?.recordHostEvent('test.summary', { ok: true });
				},
			},
		);

		const params = executions.finalizeExecution.mock.calls[0][1] as RecordMessageParams;
		expect(params.record.timeline.map((event) => event.type)).toEqual(['text', 'host-event']);
	});

	it('reports an errored turn with the error that the stream reported', async () => {
		const failure = new Error('model failed');
		const { onBeforeFinalize } = await runTurn([
			{ type: 'error', error: failure },
			{ type: 'finish', finishReason: 'error' },
		]);

		// The same error object, not a copy or a normalized message.
		expect(onBeforeFinalize).toHaveBeenCalledWith({
			executionId: 'exec-1',
			status: 'errored',
			error: failure,
		});
	});

	it('reports a session stop', async () => {
		const abortController = new AbortController();
		const { onBeforeFinalize, chunks, executions, chatExecutions } = await runTurn([], {
			abortController,
			beforeStream: () => abortController.abort(SESSION_STOPPED_REASON),
		});

		expect(onBeforeFinalize).toHaveBeenCalledWith({ executionId: 'exec-1', status: 'cancelled' });
		expect(chunks).toEqual([{ type: 'finish', finishReason: 'cancelled' }]);
		expect(chatExecutions.cancelSessionSuspension).toHaveBeenCalledExactlyOnceWith(
			'agent-1',
			'thread-1',
			'exec-1',
		);
		expect(executions.finalizeExecution.mock.invocationCallOrder[0]).toBeLessThan(
			chatExecutions.cancelSessionSuspension.mock.invocationCallOrder[0],
		);
	});

	it.each(['throw', 'error-chunks'] as const)(
		'preserves a real failure after Stop through %s',
		async (mode) => {
			const controller = new AbortController();
			const error = new Error('Model request failed');
			const { onBeforeFinalize, executions, chunks } = await runTurn(
				mode === 'throw'
					? []
					: [
							{ type: 'error', error },
							{ type: 'finish', finishReason: 'error' },
						],
				{
					abortController: controller,
					beforeStream: () => controller.abort(SESSION_STOPPED_REASON),
					streamError: mode === 'throw' ? error : undefined,
					expectedError: mode === 'throw' ? error : undefined,
				},
			);
			expect(onBeforeFinalize).toHaveBeenCalledWith({
				executionId: 'exec-1',
				status: 'errored',
				error,
			});
			expect(executions.finalizeExecution.mock.calls[0][1].record).toMatchObject({
				finishReason: 'error',
				error: 'Model request failed',
			});
			expect(chunks).not.toContainEqual({ type: 'finish', finishReason: 'cancelled' });
		},
	);

	it('throws why this process interrupted the turn, not the plain abort of the runtime', async () => {
		const controller = new AbortController();
		const interrupted = new AgentExecutionInterruptedError(
			'Agent execution stopped because n8n shut down',
		);
		const { executions } = await runTurn([], {
			abortController: controller,
			beforeStream: () => controller.abort(interrupted),
			streamError: new DOMException('This operation was aborted', 'AbortError'),
			expectedError: interrupted,
		});

		// The reason is for the reply text only. The turn still ends as cancelled.
		expect(executions.finalizeExecution.mock.calls[0][1].record).toMatchObject({
			finishReason: 'cancelled',
			error: null,
		});
	});

	it('records a caller cancellation without emitting a chat stop event', async () => {
		const controller = new AbortController();
		const { onBeforeFinalize, chunks } = await runTurn([], {
			abortController: controller,
			beforeStream: () => controller.abort(),
		});

		expect(onBeforeFinalize).toHaveBeenCalledWith({ executionId: 'exec-1', status: 'cancelled' });
		expect(chunks).toEqual([]);
	});

	it('keeps a stream failure when Stop races with an ending that has no finish event', async () => {
		const controller = new AbortController();
		const error = new Error('Model request failed');
		const { chunks, executions, onBeforeFinalize } = await runTurn([{ type: 'error', error }], {
			abortController: controller,
			beforeStream: () => controller.abort(SESSION_STOPPED_REASON),
		});
		expect(chunks).toEqual([{ type: 'error', error }]);
		expect(executions.finalizeExecution.mock.calls[0][1].record.error).toBe('Model request failed');
		expect(onBeforeFinalize).toHaveBeenCalledWith({
			executionId: 'exec-1',
			status: 'errored',
			error,
		});
	});

	it.each(['throw', 'error-chunks'] as const)(
		'reports an integration stop through %s without a failure message',
		async (mode) => {
			const controller = new AbortController();
			const error = new DOMException('Execution stopped', 'AbortError');
			const { chunks, executions } = await runTurn(
				mode === 'throw'
					? []
					: [
							{ type: 'error', error },
							{ type: 'finish', finishReason: 'error' },
						],
				{
					abortController: controller,
					beforeStream: () => controller.abort(SESSION_STOPPED_REASON),
					streamError: mode === 'throw' ? error : undefined,
				},
			);

			expect(chunks).toEqual([{ type: 'finish', finishReason: 'cancelled' }]);
			expect(executions.finalizeExecution.mock.calls[0][1].record).toMatchObject({
				finishReason: 'cancelled',
				error: null,
			});
		},
	);

	it('reports the interrupt reason instead of the abort chunk of a turn cut off mid-stream', async () => {
		const controller = new AbortController();
		const interrupted = new AgentExecutionInterruptedError('Shutting down');
		const abortChunk = new Error('Agent run was aborted');
		abortChunk.name = 'AbortError';
		const { chunks } = await runTurn(
			[
				{ type: 'error', error: abortChunk },
				{ type: 'finish', finishReason: 'error' },
			],
			{ abortController: controller, beforeStream: () => controller.abort(interrupted) },
		);

		expect(chunks).toContainEqual({ type: 'error', error: interrupted });
	});

	describe('a turn interrupted mid-stream keeps its cancelled outcome', () => {
		async function runInterruptedTurn() {
			const controller = new AbortController();
			const abortChunk = new Error('Agent run was aborted');
			abortChunk.name = 'AbortError';
			return await runTurn(
				[
					{ type: 'error', error: abortChunk },
					{ type: 'finish', finishReason: 'error' },
				],
				{
					abortController: controller,
					beforeStream: () => controller.abort(new AgentExecutionInterruptedError('Shutting down')),
				},
			);
		}

		it('gives the host a cancelled outcome on shutdown, not an error', async () => {
			const { onBeforeFinalize } = await runInterruptedTurn();

			expect(onBeforeFinalize).toHaveBeenCalledExactlyOnceWith({
				executionId: 'exec-1',
				status: 'cancelled',
			});
		});

		it('stores the turn as cancelled without an error when its final write gets through', async () => {
			const { executions } = await runInterruptedTurn();

			expect(executions.finalizeExecution.mock.calls[0][1].record).toMatchObject({
				finishReason: 'cancelled',
				error: null,
			});
		});
	});

	it('keeps a real failure that arrives after an interrupt', async () => {
		const controller = new AbortController();
		const failure = new Error('model failed');
		const { chunks } = await runTurn(
			[
				{ type: 'error', error: failure },
				{ type: 'finish', finishReason: 'error' },
			],
			{
				abortController: controller,
				beforeStream: () => controller.abort(new AgentExecutionInterruptedError('Shutting down')),
			},
		);

		expect(chunks).toContainEqual({ type: 'error', error: failure });
	});

	it('stores the turn when the hook fails', async () => {
		const { executions } = await runTurn([{ type: 'finish', finishReason: 'stop' }], {
			onBeforeFinalize: async () => {
				throw new Error('hook failed');
			},
		});

		expect(executions.finalizeExecution).toHaveBeenCalledTimes(1);
	});

	it('keeps a completed turn outcome when the turn time limit fires after finish', async () => {
		const controller = new AbortController();
		const { executions, onBeforeFinalize } = await runTurn(
			[{ type: 'finish', finishReason: 'stop' }],
			{
				abortController: controller,
				beforeStream: () => controller.abort(new AgentTurnTimeoutError(60)),
			},
		);

		expect(onBeforeFinalize).toHaveBeenCalledExactlyOnceWith({
			executionId: 'exec-1',
			status: 'completed',
		});
		expect(executions.finalizeExecution.mock.calls[0][1].record).toMatchObject({
			finishReason: 'stop',
			error: null,
		});
	});

	it('keeps a suspended turn outcome when the turn time limit fires after suspension', async () => {
		const controller = new AbortController();
		const { executions, onBeforeFinalize } = await runTurn(
			[
				{
					type: 'tool-call-suspended',
					runId: 'run-1',
					toolCallId: 'call-1',
					toolName: 'send_email',
					suspendPayload: { type: 'approval' },
				},
			],
			{
				abortController: controller,
				beforeStream: () => controller.abort(new AgentTurnTimeoutError(60)),
			},
		);

		expect(onBeforeFinalize).toHaveBeenCalledExactlyOnceWith({
			executionId: 'exec-1',
			status: 'suspended',
		});
		expect(executions.finalizeExecution.mock.calls[0][1]).toMatchObject({
			hitlStatus: 'suspended',
			record: {
				finishReason: 'unknown',
				error: null,
			},
		});
	});
});

describe('onThreadTitle', () => {
	const update: ThreadTitleUpdate = {
		threadId: 'thread-1',
		title: 'Berlin rain alert',
		emoji: '🌧️',
	};

	/** Run one admitted turn whose fake runtime reports a stored title while it runs. */
	async function runTurn(callerOnThreadTitle?: (update: ThreadTitleUpdate) => void) {
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		executions.applyGeneratedTitle.mockResolvedValue();
		const service = new AgentTurnExecutionService(
			mock<Logger>(),
			executions,
			mock<AgentChatExecutionService>(),
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		);
		const agentInstance = mock<RuntimeAgent>();
		agentInstance.stream.mockImplementation(async (_input, options) => {
			await options?.onThreadTitle?.(update);
			return {
				stream: new ReadableStream<StreamChunk>({
					start(controller) {
						controller.enqueue({ type: 'finish', finishReason: 'stop' });
						controller.close();
					},
				}),
			} as never;
		});
		const recording = { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' };
		const options = {
			abortSignal: new AbortController().signal,
			...(callerOnThreadTitle ? { onThreadTitle: callerOnThreadTitle } : {}),
		};
		const turn = {
			type: 'start',
			input: 'hello',
			options,
			recording,
		} as unknown as AgentTurnRequest;
		for await (const _chunk of service.execute({
			admittedExecution: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: [] },
			agentInstance,
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			context: recording,
			prepare: async () => turn,
		})) {
			// Read the stream to the end.
		}
		return executions;
	}

	it('stores the title on the thread list and forwards it to the caller', async () => {
		const callerOnThreadTitle = vi.fn();

		const executions = await runTurn(callerOnThreadTitle);

		expect(executions.applyGeneratedTitle).toHaveBeenCalledWith(
			{ projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
			'Berlin rain alert',
			'🌧️',
		);
		expect(callerOnThreadTitle).toHaveBeenCalledWith(update);
	});

	it('stores the title when the caller passes no callback', async () => {
		const executions = await runTurn();

		expect(executions.applyGeneratedTitle).toHaveBeenCalledTimes(1);
	});
});

describe('onSideCallUsage', () => {
	const report: SideCallUsageReport = {
		task: 'observer',
		model: 'anthropic/claude-haiku-5-5',
		usage: { promptTokens: 1200, completionTokens: 80, totalTokens: 1280 },
		cost: 0.0021,
		reportId: 'report-1',
	};

	/**
	 * Run one admitted turn. The fake runtime reports one side call while the
	 * turn runs, through the callback that the host passes to the SDK.
	 */
	async function runTurn(
		type: 'start' | 'resume',
		callerOnSideCallUsage?: (report: SideCallUsageReport) => void | Promise<void>,
	) {
		const logger = mock<Logger>();
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		executions.recordSideCallUsage.mockResolvedValue();
		const service = new AgentTurnExecutionService(
			logger,
			executions,
			mock<AgentChatExecutionService>(),
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		);
		const emptyStream = () =>
			new ReadableStream<StreamChunk>({
				start(controller) {
					controller.enqueue({ type: 'finish', finishReason: 'stop' });
					controller.close();
				},
			});
		const agentInstance = mock<RuntimeAgent>();
		// The outcome of what the SDK awaits after it reports the side call.
		let delivered: Promise<{ error?: unknown }> = Promise.resolve({});
		const reportSideCall = (options: { onSideCallUsage?: (r: SideCallUsageReport) => unknown }) => {
			delivered = Promise.resolve(options.onSideCallUsage?.(report)).then(
				() => ({}),
				(error: unknown) => ({ error }),
			);
		};
		agentInstance.stream.mockImplementation(async (_input, options) => {
			reportSideCall(options ?? {});
			return { stream: emptyStream() } as never;
		});
		agentInstance.resume.mockImplementation(async (_mode, _data, options) => {
			reportSideCall(options ?? {});
			return { stream: emptyStream() } as never;
		});
		const options = {
			abortSignal: new AbortController().signal,
			...(callerOnSideCallUsage ? { onSideCallUsage: callerOnSideCallUsage } : {}),
		};
		const recording = { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' };
		const turn = (type === 'start'
			? { type, input: 'hello', options, recording }
			: {
					type,
					resumeData: {},
					options: { ...options, runId: 'run-1', toolCallId: 'tc-1' },
					recording,
				}) as unknown as AgentTurnRequest;
		for await (const _chunk of service.execute({
			admittedExecution: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: [] },
			agentInstance,
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			context: recording,
			prepare: async () => turn,
		})) {
			// Read the stream to the end.
		}
		return { executions, delivered };
	}

	it.each(['start', 'resume'] as const)(
		'records the cost and forwards the report to the caller on a %s turn',
		async (type) => {
			const callerOnSideCallUsage = vi.fn();

			const { executions } = await runTurn(type, callerOnSideCallUsage);

			expect(executions.recordSideCallUsage).toHaveBeenCalledWith('exec-1', 'thread-1', report);
			expect(callerOnSideCallUsage).toHaveBeenCalledTimes(1);
			expect(callerOnSideCallUsage).toHaveBeenCalledWith(report);
		},
	);

	it('records the cost when the caller passes no callback', async () => {
		const { executions } = await runTurn('start');

		expect(executions.recordSideCallUsage).toHaveBeenCalledWith('exec-1', 'thread-1', report);
	});

	it('returns the caller callback promise to the SDK', async () => {
		let finishClaim!: () => void;
		const callerOnSideCallUsage = vi.fn(
			async () => await new Promise<void>((resolve) => (finishClaim = resolve)),
		);
		let settled = false;

		const { delivered } = await runTurn('start', callerOnSideCallUsage);
		void delivered.then(() => (settled = true));
		await new Promise((resolve) => setImmediate(resolve));

		expect(settled).toBe(false);
		finishClaim();
		await delivered;
		expect(settled).toBe(true);
	});

	it.each([
		[
			'throws',
			() => {
				throw new Error('claim failed');
			},
		],
		['rejects', async () => await Promise.reject(new Error('claim failed'))],
	])(
		'records the cost and passes the error to the SDK when the caller callback %s',
		async (_, onUsage) => {
			const { executions, delivered } = await runTurn('start', onUsage);

			expect(executions.recordSideCallUsage).toHaveBeenCalledWith('exec-1', 'thread-1', report);
			expect(executions.finalizeExecution).toHaveBeenCalled();
			expect((await delivered).error).toEqual(new Error('claim failed'));
		},
	);
});

describe('admitted start turns', () => {
	async function startTurn(persistence: { threadId: string; resourceId: string }) {
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		const service = new AgentTurnExecutionService(
			mock<Logger>(),
			executions,
			mock<AgentChatExecutionService>(),
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		);
		const agentInstance = mock<RuntimeAgent>();
		agentInstance.stream.mockResolvedValue({
			stream: new ReadableStream<StreamChunk>({
				start(controller) {
					controller.enqueue({ type: 'finish', finishReason: 'stop' });
					controller.close();
				},
			}),
		} as never);
		const recording = { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' };
		const turn = {
			type: 'start',
			input: 'hello',
			options: { abortSignal: new AbortController().signal, persistence },
			recording,
		} as unknown as AgentTurnRequest;
		for await (const _chunk of service.execute({
			admittedExecution: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: [] },
			agentInstance,
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			context: recording,
			prepare: async () => turn,
		})) {
			// Read the stream to the end.
		}
		return agentInstance;
	}

	it('lets the runtime write back abandoned tool calls that it settles in history', async () => {
		const agentInstance = await startTurn({ threadId: 'thread-1', resourceId: 'user-1' });

		expect(agentInstance.stream).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				persistence: expect.objectContaining({
					threadId: 'thread-1',
					persistSettledSuspensions: true,
					hostMetadata: expect.objectContaining({ [EXECUTION_METADATA_KEY]: 'exec-1' }),
				}),
			}),
		);
	});
});

describe('host instructions at the completing boundary', () => {
	type Boundary = Parameters<NonNullable<ExecutionOptions['onInputBoundary']>>[0];

	const instruction = { reason: 'workflow_setup', content: 'Open the setup card.' };

	async function captureBoundaryHandler(options: {
		onCompletingBoundary?: () => Promise<typeof instruction | undefined>;
		steered?: (boundary: Boundary) => AgentDbMessage[];
	}) {
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		const chatExecutions = mock<AgentChatExecutionService>();
		chatExecutions.withTurnLock.mockImplementation(
			async (_threadId, action) => await action(new AbortController().signal),
		);
		const steering = mock<AgentMessageSteeringService>();
		steering.consume.mockImplementation(async (_context, boundary) => ({
			messages: options.steered?.(boundary) ?? [],
			events: [],
			stopped: false,
		}));
		const service = new AgentTurnExecutionService(
			mock<Logger>(),
			executions,
			chatExecutions,
			mock<AgentMessageQueueService>(),
			steering,
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		);
		let handler: ExecutionOptions['onInputBoundary'];
		const agentInstance = mock<RuntimeAgent>();
		agentInstance.stream.mockImplementation(async (_input, runOptions) => {
			handler = runOptions?.onInputBoundary;
			return {
				stream: new ReadableStream<StreamChunk>({
					start(controller) {
						controller.enqueue({ type: 'finish', finishReason: 'stop' });
						controller.close();
					},
				}),
			} as never;
		});
		const recording = {
			projectId: 'project-1',
			agentId: 'agent-1',
			agentName: 'Agent',
			threadId: 'thread-1',
			resourceId: 'user-1',
			userMessage: 'hello',
			source: 'chat',
			access: { accessScope: 'user' as const, ownerId: 'user-1' },
		};
		const turn: AgentTurnRequest = {
			type: 'start',
			input: 'hello',
			options: { abortSignal: new AbortController().signal },
			recording,
		};
		for await (const _chunk of service.execute({
			admittedExecution: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: [] },
			agentInstance,
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			context: recording,
			chatSurface: 'system',
			...(options.onCompletingBoundary
				? { onCompletingBoundary: options.onCompletingBoundary }
				: {}),
			prepare: async () => turn,
		})) {
			// Read the stream to the end.
		}
		if (!handler) throw new Error('The turn has no input boundary handler');
		return { handler, steering };
	}

	const boundary = (overrides: Partial<Boundary> = {}): Boundary => ({
		messages: [],
		lastCreatedAt: 1_000,
		completing: true,
		canContinue: true,
		...overrides,
	});

	it('adds the instruction once per turn and closes steering at the next stop', async () => {
		const hook = vi.fn().mockResolvedValue(instruction);
		const { handler, steering } = await captureBoundaryHandler({ onCompletingBoundary: hook });

		const first = await handler(boundary());
		const second = await handler(boundary({ lastCreatedAt: 2_000 }));

		expect(first).toEqual([
			expect.objectContaining({
				type: 'custom',
				data: { type: 'n8n:host-instruction', ...instruction },
			}),
		]);
		expect(first[0].createdAt.getTime()).toBeGreaterThan(1_000);
		expect(second).toEqual([]);
		expect(hook).toHaveBeenCalledTimes(1);
		// The first stop keeps steering open; only the real end of the turn closes it.
		expect(steering.consume.mock.calls.map(([, b]) => b.completing)).toEqual([false, true]);
	});

	it('lets steered input go first and asks the hook again at the next stop', async () => {
		const steeredMessage: AgentDbMessage = {
			id: 'steered-1',
			createdAt: new Date(),
			role: 'user',
			content: [{ type: 'text', text: 'Also add Slack' }],
		};
		let steeredOnce = false;
		const hook = vi.fn().mockResolvedValue(instruction);
		const { handler } = await captureBoundaryHandler({
			onCompletingBoundary: hook,
			steered: () => {
				if (steeredOnce) return [];
				steeredOnce = true;
				return [steeredMessage];
			},
		});

		expect(await handler(boundary())).toEqual([steeredMessage]);
		expect(hook).not.toHaveBeenCalled();
		expect(await handler(boundary())).toHaveLength(1);
		expect(hook).toHaveBeenCalledTimes(1);
	});

	it.each([
		['the stop is not a completing one', { completing: false }],
		['the turn cannot continue', { canContinue: false }],
	])('does not ask the hook when %s', async (_name, overrides) => {
		const hook = vi.fn().mockResolvedValue(instruction);
		const { handler } = await captureBoundaryHandler({ onCompletingBoundary: hook });

		expect(await handler(boundary(overrides))).toEqual([]);
		expect(hook).not.toHaveBeenCalled();
	});

	it('ends the turn when the hook fails', async () => {
		const hook = vi.fn().mockRejectedValue(new Error('storage down'));
		const { handler, steering } = await captureBoundaryHandler({ onCompletingBoundary: hook });

		expect(await handler(boundary())).toEqual([]);
		expect(steering.consume).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ completing: true }),
			expect.anything(),
			expect.anything(),
		);
	});
});

describe('run identity', () => {
	const agentAccount = {
		id: 'agent-account-1',
		type: 'service',
		role: { slug: 'global:agent' },
	} as unknown as Principal;
	const requester = { id: 'user-1', type: 'person' } as unknown as Principal;

	function finishedStream() {
		return new ReadableStream<StreamChunk>({
			start(controller) {
				controller.enqueue({ type: 'finish', finishReason: 'stop' });
				controller.close();
			},
		});
	}

	async function runTurn(
		turn: { type: 'start' | 'resume'; options: Record<string, unknown> },
		config: { agentAccount?: Principal; ctx?: OperationContext },
		recordingExtra: Record<string, unknown> = {},
		eventService = mock<EventService>(),
	) {
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		const service = new AgentTurnExecutionService(
			mock<Logger>(),
			executions,
			mock<AgentChatExecutionService>(),
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			mock<AgentSandboxFilesService>(),
			eventService,
		);
		const agentInstance = mock<RuntimeAgent>();
		agentInstance.stream.mockResolvedValue({ stream: finishedStream(), runId: 'sdk-run' } as never);
		agentInstance.resume.mockResolvedValue({ stream: finishedStream(), runId: 'run-1' } as never);
		const recording = {
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			...recordingExtra,
		};
		const request = {
			...turn,
			input: 'hello',
			resumeData: {},
			options: {
				abortSignal: new AbortController().signal,
				persistence: { threadId: 'thread-1', resourceId: 'user-1' },
				...turn.options,
			},
			recording,
		} as unknown as AgentTurnRequest;
		for await (const _chunk of service.execute({
			...config,
			admittedExecution: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: [] },
			agentInstance,
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			context: recording,
			prepare: async () => request,
		})) {
			// Read the stream to the end.
		}
		const call =
			turn.type === 'start'
				? agentInstance.stream.mock.calls[0][1]
				: agentInstance.resume.mock.calls[0][2];
		return call as ExecutionOptions & { runId?: string; hostContext?: OperationContext };
	}

	it('runs a published turn as the agent account, with no sub-identity', async () => {
		const options = await runTurn(
			{ type: 'start', options: {} },
			{ agentAccount, ctx: { requester } },
		);

		expect(options.hostContext).toEqual({
			requester,
			security: { subject: agentAccount, authMethod: 'agent-run' },
		});
	});

	it('runs a resumed turn as the agent account', async () => {
		const options = await runTurn(
			{ type: 'resume', options: { runId: 'run-1', toolCallId: 'call-1' } },
			{ agentAccount },
		);

		expect(options.hostContext).toEqual({
			security: { subject: agentAccount, authMethod: 'agent-run' },
		});
	});

	it('audits the start of a published run as the agent account', async () => {
		const eventService = mock<EventService>();

		await runTurn(
			{ type: 'start', options: {} },
			{ agentAccount, ctx: { requester } },
			{ source: 'slack' },
			eventService,
		);

		expect(eventService.emit).toHaveBeenCalledTimes(1);
		expect(eventService.emit).toHaveBeenCalledWith('agent-run-started', {
			serviceAccountId: 'agent-account-1',
			agentId: 'agent-1',
			projectId: 'project-1',
			runId: 'sdk-run',
			executionId: 'exec-1',
			source: 'slack',
			requesterId: 'user-1',
		});
	});

	it('audits a task run with its task and no person who asked', async () => {
		const eventService = mock<EventService>();

		await runTurn(
			{ type: 'start', options: {} },
			{ agentAccount },
			{ source: 'task', taskId: 'task-1' },
			eventService,
		);

		const [, payload] = eventService.emit.mock.calls[0];
		expect(payload).toMatchObject({ source: 'task', taskId: 'task-1' });
		expect(payload).not.toHaveProperty('requesterId');
	});

	it('does not audit a resumed turn again', async () => {
		const eventService = mock<EventService>();

		await runTurn(
			{ type: 'resume', options: { runId: 'run-1', toolCallId: 'call-1' } },
			{ agentAccount },
			{},
			eventService,
		);

		expect(eventService.emit).not.toHaveBeenCalled();
	});

	it('does not audit a turn without an agent account', async () => {
		const eventService = mock<EventService>();

		await runTurn({ type: 'start', options: {} }, { ctx: { requester } }, {}, eventService);

		expect(eventService.emit).not.toHaveBeenCalled();
	});

	it('leaves the ctx of a turn without an agent account unchanged', async () => {
		const ctx = { requester };

		const options = await runTurn({ type: 'start', options: {} }, { ctx });

		expect(options.hostContext).toBe(ctx);
	});
});

describe('model usage call scope', () => {
	/** Runs one turn to its end and returns the model call context its model saw. */
	async function modelCallContextOfTurn(
		chatSurface?: AgentChatSurface,
		modelCallContext?: { workflowId: string; executionId: string },
	) {
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		// A chat turn runs under the turn lock of its thread.
		const chatExecutions = mock<AgentChatExecutionService>();
		chatExecutions.withTurnLock.mockImplementation(
			async (_threadId, action) => await action(new AbortController().signal),
		);
		const service = new AgentTurnExecutionService(
			mock<Logger>(),
			executions,
			chatExecutions,
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		);
		let callContext: ModelCallContext | undefined;
		const agentInstance = mock<RuntimeAgent>();
		agentInstance.stream.mockImplementation(async () => {
			callContext = getModelCallContext();
			return {
				stream: new ReadableStream<StreamChunk>({
					start(controller) {
						controller.enqueue({ type: 'finish', finishReason: 'stop' });
						controller.close();
					},
				}),
			} as never;
		});
		const context = { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' };
		const turn = {
			type: 'start',
			input: 'hello',
			options: { abortSignal: new AbortController().signal },
			recording: {
				...context,
				telemetry: { userId: 'user-1' },
				access: { accessScope: 'user', ownerId: 'user-1' },
			},
		} as unknown as AgentTurnRequest;

		for await (const _chunk of service.execute({
			admittedExecution: { executionId: 'exec-1', startedAt: new Date(), inputMessageIds: [] },
			agentInstance,
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			context,
			...(chatSurface ? { chatSurface } : {}),
			...(modelCallContext ? { modelCallContext } : {}),
			prepare: async () => turn,
		})) {
			// Read the stream to the end.
		}
		return callContext;
	}

	it('runs the turn in a scope with the agent, thread, project, execution and user', async () => {
		expect(await modelCallContextOfTurn()).toEqual({
			callerType: 'agent',
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			executionId: 'exec-1',
			userId: 'user-1',
		});
	});

	it('records a turn of the system chat as an Assistant call of its system agent', async () => {
		expect(await modelCallContextOfTurn('system')).toEqual({
			callerType: 'instance-ai',
			credential: { managedBy: 'assistant' },
			projectId: 'project-1',
			agentId: 'agent-1',
			threadId: 'thread-1',
			executionId: 'exec-1',
			userId: 'user-1',
		});
	});

	it('records the workflow execution that the host gives for the turn', async () => {
		expect(
			await modelCallContextOfTurn('system', {
				workflowId: 'workflow-1',
				executionId: 'workflow-execution-1',
			}),
		).toMatchObject({
			callerType: 'instance-ai',
			agentId: 'agent-1',
			workflowId: 'workflow-1',
			executionId: 'workflow-execution-1',
		});
	});
});

describe('step checkpoints and crash resume', () => {
	const recording = {
		projectId: 'project-1',
		agentId: 'agent-1',
		agentName: 'Agent',
		threadId: 'thread-1',
		resourceId: 'resource-1',
		userMessage: 'hello',
		source: 'chat',
		access: { accessScope: 'user' as const, ownerId: 'user-1' },
		sessionMode: 'existing' as const,
	};
	const contextNote =
		'n8n restarted while a step was still running, for example after a crash or an update. That step may not have finished. Check its result before you try it again.';

	function finishedStream() {
		return new ReadableStream<StreamChunk>({
			start(controller) {
				controller.enqueue({ type: 'finish', finishReason: 'stop' });
				controller.close();
			},
		});
	}

	function harness() {
		const executions = mock<AgentExecutionService>();
		executions.finalizeExecution.mockResolvedValue('exec-1');
		executions.getAbortSignal.mockReturnValue(new AbortController().signal);
		const service = new AgentTurnExecutionService(
			mock<Logger>(),
			executions,
			mock<AgentChatExecutionService>(),
			mock<AgentMessageQueueService>(),
			mock<AgentMessageSteeringService>(),
			mock<AgentToolApprovalService>(),
			mock<AgentKnowledgeUsageTracker>(),
			mock<AgentSandboxFilesService>(),
			mock<EventService>(),
		);
		const agentInstance = mock<RuntimeAgent>();
		agentInstance.stream.mockResolvedValue({ stream: finishedStream(), runId: 'run-1' } as never);
		agentInstance.crashResume.mockResolvedValue({
			stream: finishedStream(),
			runId: 'run-1',
		} as never);
		return { executions, service, agentInstance };
	}

	async function drain(
		service: AgentTurnExecutionService,
		agentInstance: RuntimeAgent,
		turn: AgentTurnRequest,
		seedTimeline?: TimelineEvent[],
	) {
		for await (const _chunk of service.execute({
			admittedExecution: { executionId: 'exec-1', startedAt: new Date(5_000), inputMessageIds: [] },
			agentInstance,
			toolRegistry: new Map(),
			mcpServerAttributions: new Map(),
			context: recording,
			seedTimeline,
			prepare: async () => turn,
		})) {
			// Read the stream to the end.
		}
	}

	it('writes a step checkpoint on a start turn', async () => {
		const { service, agentInstance } = harness();

		await drain(service, agentInstance, {
			type: 'start',
			input: 'hello',
			options: {},
			recording,
		});

		expect(agentInstance.stream).toHaveBeenCalledWith(
			'hello',
			expect.objectContaining({ stepCheckpoints: true }),
		);
	});

	it('continues a crash-resume turn on the same execution', async () => {
		const { executions, service, agentInstance } = harness();

		await drain(
			service,
			agentInstance,
			{
				type: 'crash-resume',
				runId: 'run-1',
				contextNotes: [contextNote],
				options: {},
				recording,
			},
			[
				{
					type: 'tool-call',
					kind: 'tool',
					name: 'Search',
					toolCallId: 'tc-1',
					input: {},
					output: null,
					startTime: 1,
					endTime: 0,
					success: false,
				},
			],
		);

		expect(agentInstance.crashResume).toHaveBeenCalledWith(
			expect.objectContaining({
				runId: 'run-1',
				stepCheckpoints: true,
				contextNotes: [contextNote],
			}),
		);
		expect(agentInstance.stream).not.toHaveBeenCalled();
		expect(agentInstance.resume).not.toHaveBeenCalled();
		expect(executions.startExecutionRecording).not.toHaveBeenCalled();
		expect(executions.finalizeExecution).toHaveBeenCalledWith(
			'exec-1',
			expect.objectContaining({
				record: expect.objectContaining({
					timeline: expect.arrayContaining([
						expect.objectContaining({
							type: 'tool-call',
							toolCallId: 'tc-1',
							success: false,
							output: 'n8n restarted before this step finished.',
						}),
					]),
				}),
			}),
		);
	});
});
