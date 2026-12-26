/**
 * Durable-log RFC (resilience phase) harness: per-step checkpoints and
 * crash-resume at the SDK level, with a mocked model. Proves:
 * - stepCheckpoints persists a `running` checkpoint at every step boundary,
 * - a fresh runtime resumes from that checkpoint via crashResume() and
 *   continues to completion under the SAME runId,
 * - contextNotes (interrupted-tool and correction notes recovered by the
 *   host from its durable log) reach the resumed model context,
 * - crashResume rejects suspended checkpoints (those belong to resume()).
 */
import * as aiModule from 'ai';
import type { Mock } from 'vitest';
import { z } from 'zod/v3';

import type { CheckpointStore, SerializableAgentState } from '../../types';
import type { StreamChunk } from '../../types/sdk/agent';
import type { BuiltFileStore } from '../../types/sdk/file-store';
import type { AgentDbMessage } from '../../types/sdk/message';
import type { BuiltTool, InterruptibleToolContext } from '../../types/sdk/tool';
import { AgentRuntime } from '../loop/agent-runtime';
import { AgentEventBus } from '../state/event-bus';

// Mock provider packages so createModel() doesn't fail when no API key is set
vi.mock('@ai-sdk/openai', () => ({
	createOpenAI: () =>
		Object.assign(() => ({ provider: 'openai', modelId: 'mock', specificationVersion: 'v3' }), {
			embeddingModel: () => ({ provider: 'openai', modelId: 'mock', specificationVersion: 'v2' }),
		}),
}));

vi.mock('@ai-sdk/anthropic', () => ({
	createAnthropic: () => () => ({
		provider: 'anthropic',
		modelId: 'mock',
		specificationVersion: 'v3',
	}),
}));

// eslint-disable-next-line @typescript-eslint/consistent-type-imports
type AiImport = typeof import('ai');

vi.mock('ai', async () => {
	const actual = await vi.importActual<AiImport>('ai');
	return {
		...actual,
		embed: vi.fn(),
		embedMany: vi.fn(),
		generateText: vi.fn(),
		streamText: vi.fn(),
		tool: vi.fn((config: unknown) => config),
		jsonSchema: vi.fn((schema: unknown) => ({ _type: 'jsonSchema', schema })),
		Output: {
			object: vi.fn(({ schema }: { schema: unknown }) => ({ _type: 'object', schema })),
		},
	};
});

const { streamText } = aiModule as unknown as { streamText: Mock };

function* makeChunkStream(
	chunks: Array<Record<string, unknown>>,
): Generator<Record<string, unknown>> {
	for (const c of chunks) {
		yield c;
	}
}

function makeStreamSuccess(text = 'Hello') {
	return {
		stream: makeChunkStream([{ type: 'text-delta', id: 'text-1', text }]),
		finishReason: Promise.resolve('stop'),
		usage: Promise.resolve({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
		responseMessages: Promise.resolve([{ role: 'assistant', content: [{ type: 'text', text }] }]),
		finalStep: Promise.resolve({ providerMetadata: undefined }),
		toolCalls: Promise.resolve([]),
	};
}

function makeStreamWithToolCall(toolCallId: string, args: Record<string, unknown>) {
	return {
		stream: makeChunkStream([{ type: 'text-delta', id: 'text-1', text: 'working...' }]),
		finishReason: Promise.resolve('tool-calls'),
		usage: Promise.resolve({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
		responseMessages: Promise.resolve([
			{
				role: 'assistant',
				content: [{ type: 'tool-call', toolCallId, toolName: 'lookup', input: args }],
			},
		]),
		finalStep: Promise.resolve({ providerMetadata: undefined }),
		toolCalls: Promise.resolve([{ toolCallId, toolName: 'lookup', input: args }]),
	};
}

async function collectChunks(stream: ReadableStream<unknown>): Promise<StreamChunk[]> {
	const chunks: StreamChunk[] = [];
	const reader = stream.getReader();
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value as StreamChunk);
	}
	return chunks;
}

/** In-memory CheckpointStore that also records every save for inspection. */
class RecordingCheckpointStore implements CheckpointStore {
	map = new Map<string, SerializableAgentState>();

	saves: Array<{ key: string; state: SerializableAgentState }> = [];

	deletes: string[] = [];

	async save(key: string, state: SerializableAgentState): Promise<void> {
		this.saves.push({ key, state: structuredClone(state) });
		this.map.set(key, state);
		await Promise.resolve();
	}

	async load(key: string): Promise<SerializableAgentState | undefined> {
		return await Promise.resolve(this.map.get(key));
	}

	async delete(key: string): Promise<void> {
		this.deletes.push(key);
		this.map.delete(key);
		await Promise.resolve();
	}
}

/** Interruptible tool: suspends on first call (HITL), returns on resume. */
const approveTool: BuiltTool = {
	name: 'approve',
	description: 'Requires approval',
	inputSchema: z.object({ question: z.string().optional() }),
	suspendSchema: z.object({ question: z.string() }),
	resumeSchema: z.object({ approved: z.boolean() }),
	handler: async (_input: unknown, ctx: unknown) => {
		const { suspend, resumeData } = ctx as InterruptibleToolContext;
		if (!resumeData) {
			return await suspend({ question: 'approve?' });
		}
		return { approved: true };
	},
};

const lookupTool: BuiltTool = {
	name: 'lookup',
	description: 'Mock lookup tool',
	inputSchema: z.object({ value: z.string().optional() }),
	handler: async (input) =>
		await Promise.resolve({ found: (input as { value?: string }).value ?? 'nothing' }),
};

function createRuntime(store: CheckpointStore, tools: BuiltTool[] = [lookupTool]) {
	const bus = new AgentEventBus();
	const runtime = new AgentRuntime({
		name: 'crash-test',
		model: 'openai/gpt-4o-mini',
		instructions: 'You are a test assistant.',
		tools,
		eventBus: bus,
		checkpointStorage: store,
	});
	return runtime;
}

describe('step checkpoints + crash resume (durable-log RFC)', () => {
	beforeEach(() => {
		streamText.mockReset();
	});

	it('writes no step checkpoint for a tool call that ends the turn', async () => {
		const store = new RecordingCheckpointStore();
		const runtime = createRuntime(store, [{ ...lookupTool, endsTurn: () => true }]);
		streamText.mockReturnValueOnce(makeStreamWithToolCall('tc-1', { value: 'first' }));

		const result = await runtime.stream('find things', { stepCheckpoints: true });
		await collectChunks(result.stream);

		expect(streamText).toHaveBeenCalledTimes(1);
		expect(store.saves.filter((s) => s.state.status === 'running')).toEqual([]);
	});

	it('persists a running checkpoint at every step boundary and resumes after a crash', async () => {
		const store = new RecordingCheckpointStore();
		const runtime = createRuntime(store);

		streamText
			.mockReturnValueOnce(makeStreamWithToolCall('tc-1', { value: 'first' }))
			.mockReturnValueOnce(makeStreamWithToolCall('tc-2', { value: 'second' }))
			.mockReturnValueOnce(makeStreamSuccess('all done'));

		const result = await runtime.stream('find things', { stepCheckpoints: true });
		const chunks = await collectChunks(result.stream);
		const finish = chunks.filter((c) => c.type === 'finish').at(-1) as
			| (StreamChunk & { type: 'finish'; finishReason: string })
			| undefined;
		expect(finish?.finishReason).toBe('stop');

		// One checkpoint per completed tool step, all with status 'running' and
		// no pending tool calls (step boundary), under the run's id.
		const stepSaves = store.saves.filter((s) => s.state.status === 'running');
		expect(stepSaves).toHaveLength(2);
		for (const save of stepSaves) {
			expect(save.key).toBe(result.runId);
			expect(save.state.pendingToolCalls).toEqual({});
			expect(save.state.messageList).toBeDefined();
		}
		// The second checkpoint contains both settled tool calls.
		const secondJson = JSON.stringify(stepSaves[1].state.messageList);
		expect(secondJson).toContain('tc-1');
		expect(secondJson).toContain('tc-2');
		for (const [toolCallId, value] of [
			['tc-1', 'first'],
			['tc-2', 'second'],
		]) {
			expect(stepSaves[1].state.messageList.messages).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						content: expect.arrayContaining([
							expect.objectContaining({ toolCallId, input: { value } }),
						]),
					}),
				]),
			);
		}
		// The completed run deleted its checkpoint (no leak).
		expect(store.deletes).toContain(result.runId);

		// CRASH SIMULATION: the process died after step 2's checkpoint and
		// before the run finished, so the store still holds that checkpoint.
		store.map.set(result.runId, stepSaves[1].state);

		const runtime2 = createRuntime(store);
		streamText.mockReset();
		streamText.mockReturnValueOnce(makeStreamSuccess('resumed and done'));

		const resumed = await runtime2.crashResume({
			runId: result.runId,
			contextNotes: [
				'Your previous "lookup" tool call was interrupted by a restart. Verify before retrying.',
			],
		});
		expect(resumed.runId).toBe(result.runId);
		const resumedChunks = await collectChunks(resumed.stream);
		const resumedFinish = resumedChunks.filter((c) => c.type === 'finish').at(-1) as
			| (StreamChunk & { type: 'finish'; finishReason: string })
			| undefined;
		expect(resumedFinish?.finishReason).toBe('stop');
		const checkpointUsage = stepSaves[1].state.usage;
		expect(checkpointUsage?.promptTokens).toBeGreaterThan(0);
		expect(resumedFinish?.usage?.promptTokens).toBe((checkpointUsage?.promptTokens ?? 0) + 10);

		// The resumed model call saw the checkpointed history AND the note.
		expect(streamText).toHaveBeenCalledTimes(1);
		const callArgs = streamText.mock.calls[0][0] as { messages: unknown };
		const contextJson = JSON.stringify(callArgs.messages);
		expect(contextJson).toContain('tc-1');
		expect(contextJson).toContain('tc-2');
		expect(contextJson).toContain('interrupted by a restart');
	});

	it('a crash-resumed run that suspends at HITL persists a resumable suspended checkpoint', async () => {
		const store = new RecordingCheckpointStore();

		// Original run: one completed tool step (writes the step checkpoint),
		// then the crash.
		const runtime = createRuntime(store, [lookupTool, approveTool]);
		streamText
			.mockReturnValueOnce(makeStreamWithToolCall('tc-1', { value: 'first' }))
			.mockReturnValueOnce(makeStreamSuccess('done'));
		const result = await runtime.stream('find things', { stepCheckpoints: true });
		await collectChunks(result.stream);
		const stepCheckpoint = store.saves.find((s) => s.state.status === 'running');
		expect(stepCheckpoint).toBeDefined();
		store.map.set(result.runId, stepCheckpoint!.state); // crash before completion

		// Crash-resume: the next model turn calls the HITL tool, which suspends.
		const runtime2 = createRuntime(store, [lookupTool, approveTool]);
		streamText.mockReset();
		streamText.mockReturnValueOnce({
			stream: makeChunkStream([{ type: 'text-delta', id: 'text-1', text: 'asking...' }]),
			finishReason: Promise.resolve('tool-calls'),
			usage: Promise.resolve({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
			responseMessages: Promise.resolve([
				{
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolCallId: 'tc-hitl',
							toolName: 'approve',
							input: { question: 'ok?' },
						},
					],
				},
			]),
			finalStep: Promise.resolve({ providerMetadata: undefined }),
			toolCalls: Promise.resolve([
				{ toolCallId: 'tc-hitl', toolName: 'approve', input: { question: 'ok?' } },
			]),
		});

		const resumed = await runtime2.crashResume({ runId: result.runId, stepCheckpoints: true });
		const chunks = await collectChunks(resumed.stream);
		expect(chunks.some((c) => c.type === 'tool-call-suspended')).toBe(true);

		// The suspension checkpoint is persisted under the same runId with the
		// pending HITL call, so the normal resume() path can pick it up.
		const suspended = store.map.get(result.runId);
		expect(suspended?.status).toBe('suspended');
		expect(Object.keys(suspended?.pendingToolCalls ?? {})).toEqual(['tc-hitl']);
	});

	it('rejects crashResume on a suspended checkpoint (resume() owns those)', async () => {
		const store = new RecordingCheckpointStore();
		store.map.set('run_suspended', {
			status: 'suspended',
			messageList: { messages: [] } as never,
			pendingToolCalls: {},
		});
		const runtime = createRuntime(store);
		await expect(runtime.crashResume({ runId: 'run_suspended' })).rejects.toThrow(
			/crashResume only accepts step checkpoints/,
		);
	});

	it('throws when no checkpoint exists for the runId', async () => {
		const runtime = createRuntime(new RecordingCheckpointStore());
		await expect(runtime.crashResume({ runId: 'run_missing' })).rejects.toThrow(
			/No checkpoint found/,
		);
	});

	it('rejects a running checkpoint that still has pending tool calls (claimed HITL resume)', async () => {
		const store = new RecordingCheckpointStore();
		// The state claimResume() leaves behind if the process dies mid-resume:
		// status flipped to 'running', pending HITL calls not yet settled.
		store.map.set('run_claimed', {
			status: 'running',
			messageList: { messages: [] } as never,
			pendingToolCalls: {
				'tc-hitl': {
					suspended: true,
					toolCallId: 'tc-hitl',
					toolName: 'approve',
					input: {},
					suspendPayload: { question: 'approve?' },
					resumeSchema: {},
					runId: 'run_claimed',
				},
			},
		});
		const runtime = createRuntime(store);
		await expect(runtime.crashResume({ runId: 'run_claimed' })).rejects.toThrow(
			/pending tool calls/,
		);
	});

	describe('file-part rehydration on resume', () => {
		const fileBytes = new Uint8Array([1, 2, 3]);

		/** A user message whose file part is reference-only, as checkpoints persist it. */
		function referenceOnlyUserMessage(): AgentDbMessage {
			return {
				id: 'm-user',
				createdAt: new Date('2026-01-01T00:00:00Z'),
				role: 'user',
				content: [
					{ type: 'text', text: 'look at this' },
					{
						type: 'file',
						mediaType: 'image/png',
						fileRef: { id: 'att-1', fileName: 'photo.png', sizeBytes: 3 },
					},
				],
			};
		}

		function createFileStoreRuntime(store: CheckpointStore, fileStore: BuiltFileStore) {
			return new AgentRuntime({
				name: 'crash-test',
				model: 'openai/gpt-4o-mini',
				instructions: 'You are a test assistant.',
				tools: [lookupTool, approveTool],
				eventBus: new AgentEventBus(),
				checkpointStorage: store,
				fileStore,
			});
		}

		/** The hydrated file part as the AI SDK receives it from the resumed model call. */
		function findFilePart(callArgs: unknown) {
			const { messages } = callArgs as {
				messages: Array<{ role: string; content: unknown }>;
			};
			return messages
				.flatMap((m) => (Array.isArray(m.content) ? (m.content as Array<{ type: string }>) : []))
				.find((part) => part.type === 'file') as { type: string; data?: Uint8Array } | undefined;
		}

		it('crashResume() rehydrates reference-only file parts before the model call', async () => {
			const store = new RecordingCheckpointStore();
			store.map.set('run_files', {
				status: 'running',
				messageList: {
					messages: [referenceOnlyUserMessage()],
					historyIds: [],
					inputIds: ['m-user'],
					responseIds: [],
				},
				pendingToolCalls: {},
				persistence: { threadId: 'thread-files', resourceId: 'user-1' },
			});
			const fileStore: BuiltFileStore = { load: vi.fn().mockResolvedValue(fileBytes) };
			const runtime = createFileStoreRuntime(store, fileStore);
			streamText.mockReset();
			streamText.mockReturnValueOnce(makeStreamSuccess('resumed'));

			const result = await runtime.crashResume({ runId: 'run_files' });
			await collectChunks(result.stream);

			expect(fileStore.load).toHaveBeenCalledWith(expect.objectContaining({ id: 'att-1' }), {
				threadId: 'thread-files',
			});
			expect(findFilePart(streamText.mock.calls[0][0])?.data).toBe(fileBytes);
		});

		it('resume() rehydrates reference-only file parts before the model call', async () => {
			const store = new RecordingCheckpointStore();
			store.map.set('run_files', {
				status: 'suspended',
				messageList: {
					messages: [
						referenceOnlyUserMessage(),
						{
							id: 'm-assistant',
							createdAt: new Date('2026-01-01T00:00:01Z'),
							role: 'assistant',
							content: [
								{
									type: 'tool-call',
									toolCallId: 'tc-hitl',
									toolName: 'approve',
									input: { question: 'ok?' },
									state: 'pending',
								},
							],
						},
					],
					historyIds: [],
					inputIds: ['m-user'],
					responseIds: ['m-assistant'],
				},
				pendingToolCalls: {
					'tc-hitl': {
						suspended: true,
						toolCallId: 'tc-hitl',
						toolName: 'approve',
						input: { question: 'ok?' },
						suspendPayload: { question: 'approve?' },
						resumeSchema: {},
						runId: 'run_files',
					},
				},
				persistence: { threadId: 'thread-files', resourceId: 'user-1' },
			});
			const fileStore: BuiltFileStore = { load: vi.fn().mockResolvedValue(fileBytes) };
			const runtime = createFileStoreRuntime(store, fileStore);
			streamText.mockReset();
			streamText.mockReturnValueOnce(makeStreamSuccess('approved'));

			const result = await runtime.resume(
				'stream',
				{ approved: true },
				{ runId: 'run_files', toolCallId: 'tc-hitl' },
			);
			await collectChunks((result as { stream: ReadableStream<unknown> }).stream);

			expect(fileStore.load).toHaveBeenCalledWith(expect.objectContaining({ id: 'att-1' }), {
				threadId: 'thread-files',
			});
			expect(findFilePart(streamText.mock.calls[0][0])?.data).toBe(fileBytes);
		});
	});

	it('surfaces an error when maxIterations is decreased on crashResume (parity with resume)', async () => {
		const store = new RecordingCheckpointStore();
		store.map.set('run_max', {
			status: 'running',
			messageList: { messages: [], historyIds: [], inputIds: [], responseIds: [] },
			pendingToolCalls: {},
			executionOptions: { maxIterations: 5 },
		});
		const runtime = createRuntime(store);
		const result = await runtime.crashResume({ runId: 'run_max', maxIterations: 2 });
		const chunks = await collectChunks(result.stream);
		const errorChunk = chunks.find((c) => c.type === 'error') as
			| (StreamChunk & { type: 'error'; error: unknown })
			| undefined;
		expect(String(errorChunk?.error)).toContain('Cannot decrease maxIterations');
	});
});
