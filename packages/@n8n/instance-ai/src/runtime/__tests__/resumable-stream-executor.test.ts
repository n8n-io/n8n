import type { InstanceAiEvent } from '@n8n/api-types';

import type { SuspensionInfo } from '../../utils/stream-helpers';
import { executeResumableStream, normalizeStreamSource } from '../resumable-stream-executor';

function createEventBus() {
	return {
		publish: vi.fn(),
		subscribe: vi.fn(),
		getEventsAfter: vi.fn(),
		getEventsForRun: vi.fn().mockReturnValue([]),
		getEventsForRuns: vi.fn().mockReturnValue([]),
	};
}

function createLogger() {
	return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

async function* fromChunks(chunks: unknown[]) {
	for (const chunk of chunks) {
		await Promise.resolve();
		yield chunk;
	}
}

function readableFromChunks(chunks: unknown[]) {
	return new ReadableStream<unknown>({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(chunk);
			}
			controller.close();
		},
	});
}

function textChunk(text: string) {
	return { type: 'text-delta', delta: text };
}

function errorChunk(error: unknown) {
	return { type: 'error', error };
}

function suspensionChunk(input: {
	toolCallId: string;
	toolName?: string;
	suspendPayload?: Record<string, unknown>;
	input?: Record<string, unknown>;
}) {
	return {
		type: 'tool-call-suspended',
		toolCallId: input.toolCallId,
		...(input.toolName ? { toolName: input.toolName } : {}),
		...(input.input ? { input: input.input } : {}),
		suspendPayload: input.suspendPayload ?? {},
	};
}

function createDeferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});

	return { promise, resolve, reject };
}

interface PublishedEvent {
	type: string;
	responseId?: string;
	payload?: {
		requestId?: string;
		toolCallId?: string;
		text?: string;
	};
}

describe('normalizeStreamSource', () => {
	it('normalizes native @n8n/agents streams', async () => {
		const source = normalizeStreamSource({
			runId: 'agent-run-1',
			stream: readableFromChunks([
				textChunk('Hello'),
				{
					type: 'message',
					message: {
						role: 'assistant',
						content: [{ type: 'text', text: ' world' }],
					},
				},
			]),
			getState: vi.fn(),
		});

		expect(source.runId).toBe('agent-run-1');
		await expect(source.text).resolves.toBe('Hello');
	});

	it('keeps the text of each native step apart', async () => {
		const source = normalizeStreamSource({
			runId: 'agent-run-1',
			stream: readableFromChunks([
				textChunk('Saving the fix now.'),
				{ type: 'finish-step' },
				{ type: 'start-step' },
				textChunk('The fix is saved.'),
			]),
			getState: vi.fn(),
		});

		await expect(source.text).resolves.toBe('Saving the fix now.\n\nThe fix is saved.');
	});

	it('handles native stream errors when the caller does not read text', async () => {
		const error = new Error('Connection closed');
		const source = normalizeStreamSource({
			runId: 'agent-run-1',
			stream: new ReadableStream<unknown>({
				start(controller) {
					controller.error(error);
				},
			}),
		});

		await expect(
			executeResumableStream({
				agent: {},
				stream: source,
				context: {
					threadId: 'thread-1',
					runId: 'run-1',
					agentId: 'agent-1',
					eventBus: createEventBus(),
					signal: new AbortController().signal,
					logger: createLogger(),
				},
				control: { mode: 'manual' },
			}),
		).rejects.toBe(error);
	});
});

describe('executeResumableStream', () => {
	it.each([
		{ finishReason: 'stop', status: 'completed' },
		{ finishReason: 'max-iterations', status: 'completed' },
		{ finishReason: 'error', status: 'completed' },
	])('preserves SDK terminal details for $finishReason', async ({ finishReason, status }) => {
		const structuredOutput = { summary: 'Finished checking the candidate.' };
		const result = await executeResumableStream({
			agent: {},
			stream: normalizeStreamSource({
				runId: 'agent-run-1',
				stream: readableFromChunks([
					textChunk('Working...'),
					{ type: 'finish-step', structuredOutput: { summary: 'Partial output' } },
					{
						type: 'finish',
						finishReason,
						structuredOutput,
					},
				]),
			}),
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus: createEventBus(),
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});

		expect(result.status).toBe(status);
		expect(result.finishReason).toBe(finishReason);
		expect(result.structuredOutput).toEqual(structuredOutput);
		expect(result.stepCount).toBeUndefined();
		await expect(result.text).resolves.toBe('Working...');
	});

	it.each([false, true])('propagates read failures after finish: %s', async (afterFinish) => {
		const streamError = new Error('Connection closed');
		const eventBus = createEventBus();
		async function* failingStream() {
			if (afterFinish) {
				yield {
					type: 'finish',
					finishReason: 'stop',
					structuredOutput: { summary: 'Candidate checked' },
					model: 'test-model',
					usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
				};
			}
			throw streamError;
		}
		await expect(
			executeResumableStream({
				agent: {},
				stream: { runId: 'agent-run-1', fullStream: failingStream() },
				context: {
					threadId: 'thread-1',
					runId: 'run-1',
					agentId: 'agent-1',
					eventBus,
					signal: new AbortController().signal,
					logger: createLogger(),
				},
				control: { mode: 'manual' },
			}),
		).rejects.toBe(streamError);
		expect(eventBus.publish).not.toHaveBeenCalledWith(
			'thread-1',
			expect.objectContaining({ type: 'error' }),
		);
	});

	it('retains usage when the cancellation drain fails', async () => {
		const controller = new AbortController();
		const eventBus = createEventBus();
		async function* failingStream() {
			controller.abort();
			yield {
				type: 'finish',
				finishReason: 'error',
				model: 'test-model',
				usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
			};
			throw new Error('Connection closed');
		}
		const result = await executeResumableStream({
			agent: {},
			stream: { runId: 'agent-run-1', fullStream: failingStream() },
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: controller.signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});
		expect(result.status).toBe('cancelled');
		expect(result.finishReason).toBeUndefined();
		expect(result.structuredOutput).toBeUndefined();
		expect(result.usage?.totalTokens).toBe(15);
		expect(eventBus.publish).not.toHaveBeenCalled();
	});

	it.each(['activity', 'publish', 'cleanup'] as const)(
		'propagates %s failures and closes the stream',
		async (source) => {
			const failure = new Error('Processing failed');
			const closed = vi.fn();
			const eventBus = createEventBus();
			const fail = () => {
				throw failure;
			};
			if (source === 'publish') eventBus.publish.mockImplementationOnce(fail);
			if (source === 'cleanup') closed.mockImplementationOnce(fail);
			async function* stream() {
				try {
					yield textChunk('Working...');
					yield textChunk('More work');
				} finally {
					closed();
				}
			}

			await expect(
				executeResumableStream({
					agent: {},
					stream: { runId: 'agent-run-1', fullStream: stream() },
					context: {
						threadId: 'thread-1',
						runId: 'run-1',
						agentId: 'agent-1',
						eventBus,
						signal: new AbortController().signal,
						logger: createLogger(),
						onActivity: source === 'activity' ? fail : undefined,
						stopSignal: () =>
							source === 'cleanup' ? { reason: 'planned-tasks-scheduled' } : undefined,
					},
					control: { mode: 'manual' },
				}),
			).rejects.toBe(failure);
			expect(closed).toHaveBeenCalledTimes(1);
			expect(eventBus.publish).toHaveBeenCalledTimes(source === 'activity' ? 0 : 1);
		},
	);

	it('buffers the confirmation event in manual mode', async () => {
		const eventBus = createEventBus();

		const result = await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					textChunk('Working...'),
					suspensionChunk({
						toolCallId: 'tool-call-1',
						toolName: 'ask_user',
						suspendPayload: {
							requestId: 'request-1',
							message: 'Need approval',
						},
					}),
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});

		expect(result).toEqual(
			expect.objectContaining({
				status: 'suspended',
				agentRunId: 'agent-run-1',
				suspension: {
					toolCallId: 'tool-call-1',
					requestId: 'request-1',
					toolName: 'ask_user',
					suspendPayload: { requestId: 'request-1', message: 'Need approval' },
				},
			}),
		);
		expect(eventBus.publish).toHaveBeenCalledWith(
			'thread-1',
			expect.objectContaining({ type: 'text-delta', runId: 'run-1', agentId: 'agent-1' }),
		);
		expect(eventBus.publish).not.toHaveBeenCalledWith(
			'thread-1',
			expect.objectContaining({ type: 'confirmation-request' }),
		);
		expect(result.confirmationEvent?.type).toBe('confirmation-request');
		expect(result.confirmationEvent?.payload.requestId).toBe('request-1');
	});

	it.each([false, true])(
		'reports SDK errors with available terminal usage (finish: %s)',
		async (withFinish) => {
			const error = new Error('Not Found');
			const result = await executeResumableStream({
				agent: {},
				stream: {
					runId: 'agent-run-1',
					fullStream: fromChunks([
						textChunk('Working...'),
						errorChunk(error),
						...(withFinish
							? [
									{
										type: 'finish',
										finishReason: 'error',
										model: 'test-model',
										usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
									},
								]
							: []),
					]),
				},
				context: {
					threadId: 'thread-1',
					runId: 'run-1',
					agentId: 'agent-1',
					eventBus: createEventBus(),
					signal: new AbortController().signal,
					logger: createLogger(),
				},
				control: { mode: 'manual' },
			});

			expect(result.status).toBe('errored');
			expect(result.agentRunId).toBe('agent-run-1');
			expect(result.error).toBe(error);
			expect(result.usage?.totalTokens).toBe(withFinish ? 15 : undefined);
		},
	);

	it('reports the finish reason of the resumed stream, not the suspended one', async () => {
		const resume = vi.fn().mockResolvedValue({
			runId: 'agent-run-2',
			stream: readableFromChunks([
				textChunk('Done.'),
				{ type: 'finish', finishReason: 'max-iterations' },
			]),
		});

		const result = await executeResumableStream({
			agent: { resume },
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					suspensionChunk({
						toolCallId: 'tool-call-1',
						toolName: 'pause-for-user',
						suspendPayload: { requestId: 'request-1', message: 'Please confirm' },
					}),
					{ type: 'finish', finishReason: 'tool-calls' },
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus: createEventBus(),
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'auto', waitForConfirmation: vi.fn().mockResolvedValue({ approved: true }) },
		});

		expect(result.status).toBe('completed');
		expect(result.finishReason).toBe('max-iterations');
	});

	it('publishes only the quota error when a follow-on error chunk arrives', async () => {
		const eventBus = createEventBus();
		const quotaError = Object.assign(new Error('Have reached end of quota'), {
			statusCode: 403,
			errorCode: 'quota_exhausted',
		});
		const followOn = new Error('No output generated. Check the stream for errors.');

		const result = await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([errorChunk(quotaError), errorChunk(followOn)]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});

		const errorEvents = eventBus.publish.mock.calls
			.map(([, event]) => event as InstanceAiEvent)
			.filter((event) => event.type === 'error');

		expect(errorEvents).toHaveLength(1);
		expect(errorEvents[0].payload).toMatchObject({ code: 'quota_exhausted' });
		// The swallowed follow-on chunk must not overwrite result.error, or telemetry
		// would log the generic "No output generated" while the user saw the quota error.
		expect(result.error).toBe(quotaError);
	});

	it.each([false, true])(
		'captures cancellation usage without output (abort after finish: %s)',
		async (afterFinish) => {
			const controller = new AbortController();
			const eventBus = createEventBus();
			const structuredOutput = { outcome: 'needs_you' };

			// Yield a text chunk, abort mid-stream (as a user "stop" does), then let
			// the agent emit its terminal finish chunk carrying the run's usage.
			async function* abortingStream() {
				await Promise.resolve();
				yield textChunk('partial');
				if (!afterFinish) controller.abort();
				yield textChunk('after partial');
				yield {
					type: 'finish',
					finishReason: 'error',
					structuredOutput,
					model: 'test-model',
					usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
				};
				if (afterFinish) controller.abort();
			}

			const result = await executeResumableStream({
				agent: {},
				stream: { runId: 'agent-run-1', fullStream: abortingStream() },
				context: {
					threadId: 'thread-1',
					runId: 'run-1',
					agentId: 'agent-1',
					eventBus,
					signal: controller.signal,
					logger: createLogger(),
				},
				control: { mode: 'manual' },
			});

			expect(result.status).toBe('cancelled');
			expect(result.finishReason).toBeUndefined();
			expect(result.structuredOutput).toBeUndefined();
			expect(result.usage).toMatchObject({
				promptTokens: 10,
				completionTokens: 5,
				totalTokens: 15,
			});
			expect(result.usage?.usage).toEqual([
				{
					type: 'llmTokens',
					model: 'test-model',
					uncachedInput: 10,
					cacheRead: 0,
					cacheWrite: 0,
					output: 5,
				},
			]);
			expect(eventBus.publish).toHaveBeenCalledTimes(afterFinish ? 2 : 1);
		},
	);

	it('reports liveness activity for each consumed chunk', async () => {
		const onActivity = vi.fn();

		await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([textChunk('Working...'), textChunk('Done.')]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus: createEventBus(),
				signal: new AbortController().signal,
				logger: createLogger(),
				onActivity,
			},
			control: { mode: 'manual' },
		});

		expect(onActivity).toHaveBeenCalledTimes(2);
	});

	it('acknowledges input boundaries without publishing them', async () => {
		const eventBus = createEventBus();
		const acknowledge = vi.fn();

		await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([{ type: 'input-boundary', acknowledge }, textChunk('Done.')]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});

		expect(acknowledge).toHaveBeenCalledTimes(1);
		expect(eventBus.publish.mock.calls.map(([, event]) => event.type)).toEqual(['text-delta']);
	});

	it('calls onResponseChunk for text, reasoning and tool calls, before publishing', async () => {
		const eventBus = createEventBus();
		const order: string[] = [];
		eventBus.publish.mockImplementation((_threadId: string, event: { type: string }) => {
			order.push(event.type);
		});
		const onResponseChunk = vi.fn(() => {
			order.push('callback');
		});

		await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					{ type: 'start-step' },
					{ type: 'reasoning-delta', delta: 'Thinking' },
					{ type: 'tool-input-start', toolCallId: 'call-1', toolName: 'list_workflows' },
					{ type: 'tool-call', toolCallId: 'call-2', toolName: 'list_workflows', input: {} },
					textChunk('Hi'),
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
				onResponseChunk,
			},
			control: { mode: 'manual' },
		});

		expect(order).toEqual([
			'callback',
			'reasoning-delta',
			'callback',
			'tool-input-start',
			'callback',
			'tool-call',
			'callback',
			'text-delta',
		]);
	});

	it('assigns stable response IDs from native start-step chunks', async () => {
		const eventBus = createEventBus();

		const result = await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					{ type: 'start-step' },
					textChunk('First'),
					{
						type: 'tool-call',
						toolCallId: 'tool-call-1',
						toolName: 'test-tool',
						input: {},
					},
					textChunk(' step'),
					{ type: 'finish-step' },
					{ type: 'start-step' },
					textChunk('Second step'),
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});

		const publishedEvents = eventBus.publish.mock.calls.map(([, event]) => event as PublishedEvent);
		const firstText = publishedEvents.find((event) => event.payload?.text === 'First');
		const toolCall = publishedEvents.find((event) => event.type === 'tool-call');
		const firstStepContinuation = publishedEvents.find((event) => event.payload?.text === ' step');
		const secondText = publishedEvents.find((event) => event.payload?.text === 'Second step');

		expect(firstText?.responseId).toBe('agent-run-1:step:1');
		expect(toolCall?.responseId).toBe('agent-run-1:step:1');
		expect(firstStepContinuation?.responseId).toBe('agent-run-1:step:1');
		expect(secondText?.responseId).toBe('agent-run-1:step:2');
		expect(result.stepCount).toBe(2);
	});

	it('mints a synthetic per-segment responseId when the provider supplies none', async () => {
		const eventBus = createEventBus();

		// No start-step chunks at all; some providers never emit them. Deltas
		// must still carry a responseId (segment identity keys the run reducer's
		// block replace semantics), one per contiguous delta run.
		await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					textChunk('First'),
					textChunk(' segment'),
					{
						type: 'tool-call',
						toolCallId: 'tool-call-1',
						toolName: 'test-tool',
						input: {},
					},
					textChunk('Second segment'),
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});

		const publishedEvents = eventBus.publish.mock.calls.map(([, event]) => event as PublishedEvent);
		// Match the segment's first delta by prefix; deltas publish per chunk.
		const first = publishedEvents.find((event) => event.payload?.text?.startsWith('First'));
		const toolCall = publishedEvents.find((event) => event.type === 'tool-call');
		const second = publishedEvents.find((event) => event.payload?.text === 'Second segment');

		expect(first?.responseId).toBeDefined();
		// Sticky for the whole segment (the closing structural fact inherits it,
		// mirroring provider-supplied step ids)...
		expect(toolCall?.responseId).toBe(first?.responseId);
		// ...and rolled after it, so two segments never share an id.
		expect(second?.responseId).toBeDefined();
		expect(second?.responseId).not.toBe(first?.responseId);
	});

	it('rolls the synthetic responseId at a finish-step boundary that maps to no event', async () => {
		const eventBus = createEventBus();

		// finish-step publishes nothing, but it still separates two segments; a
		// sticky synthetic id across it would let the reducer's id-keyed replace
		// pair blocks from different steps.
		await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					textChunk('First step text'),
					{ type: 'finish-step' },
					textChunk('Second step text'),
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: { mode: 'manual' },
		});

		const publishedEvents = eventBus.publish.mock.calls.map(([, event]) => event as PublishedEvent);
		// Match each segment's delta by prefix.
		const first = publishedEvents.find((event) => event.payload?.text?.startsWith('First'));
		const second = publishedEvents.find((event) => event.payload?.text?.startsWith('Second'));

		expect(first?.responseId).toBeDefined();
		expect(second?.responseId).toBeDefined();
		expect(second?.responseId).not.toBe(first?.responseId);
	});

	it('stops consuming after a requested handoff while publishing the current tool result', async () => {
		const eventBus = createEventBus();
		let shouldStop = false;
		eventBus.publish.mockImplementation((_: string, event: PublishedEvent) => {
			if (event.type === 'tool-result') {
				shouldStop = true;
			}
		});

		const result = await executeResumableStream({
			agent: {},
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					{
						type: 'tool-call',
						toolCallId: 'tool-call-1',
						toolName: 'workflow_builder_create_tasks',
						input: {},
					},
					{
						type: 'tool-result',
						toolCallId: 'tool-call-1',
						output: { result: 'Plan approved. Started 1 task.', taskCount: 1 },
					},
					textChunk('This inline continuation should not be published.'),
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
				stopSignal: () => (shouldStop ? { reason: 'planned-tasks-scheduled' } : undefined),
			},
			control: { mode: 'manual' },
		});

		const publishedEvents = eventBus.publish.mock.calls.map(([, event]) => event as PublishedEvent);

		expect(result.status).toBe('completed');
		expect(result.stopReason).toBe('planned-tasks-scheduled');
		expect(publishedEvents.some((event) => event.type === 'tool-call')).toBe(true);
		expect(publishedEvents.some((event) => event.type === 'tool-result')).toBe(true);
		expect(
			publishedEvents.some(
				(event) => event.payload?.text === 'This inline continuation should not be published.',
			),
		).toBe(false);
	});

	it('auto-resumes suspended streams and passes drained corrections to resume data', async () => {
		const eventBus = createEventBus();
		const resume = vi.fn().mockResolvedValue({
			runId: 'agent-run-2',
			stream: readableFromChunks([textChunk('Done.')]),
		});
		const waitForConfirmation = vi.fn().mockResolvedValue({ approved: true });
		let hasDrainedCorrection = false;

		const result = await executeResumableStream({
			agent: { resume },
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					suspensionChunk({
						toolCallId: 'tool-call-1',
						toolName: 'pause-for-user',
						suspendPayload: {
							requestId: 'request-1',
							message: 'Please confirm',
						},
					}),
				]),
				text: Promise.resolve('Initial text'),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: {
				mode: 'auto',
				waitForConfirmation,
				drainCorrections: () => {
					if (hasDrainedCorrection) {
						return [];
					}

					hasDrainedCorrection = true;
					return ['Prefer Slack instead of email'];
				},
			},
		});

		expect(waitForConfirmation).toHaveBeenCalledWith('request-1');
		expect(resume).toHaveBeenCalledWith(
			'stream',
			expect.objectContaining({
				__correctionOverride: true,
				corrections: ['Prefer Slack instead of email'],
			}),
			{ runId: 'agent-run-1', toolCallId: 'tool-call-1' },
		);
		expect(result.status).toBe('completed');
		expect(result.agentRunId).toBe('agent-run-2');
		await expect(result.text ?? Promise.resolve('')).resolves.toBe('Done.');
		expect(eventBus.publish).toHaveBeenCalledWith(
			'thread-1',
			expect.objectContaining({
				type: 'text-delta',
				// Correction lines are their own segments: each carries a unique
				// synthetic responseId so the reducer never merges them.
				responseId: expect.stringContaining(':correction:') as string,
				payload: { text: '\n[USER CORRECTION]: Prefer Slack instead of email\n' },
			}),
		);
	});

	it('passes resume options from the control hook', async () => {
		const resume = vi.fn().mockResolvedValue({
			runId: 'agent-run-2',
			stream: readableFromChunks([textChunk('Done.')]),
		});

		await executeResumableStream({
			agent: { resume },
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					suspensionChunk({
						toolCallId: 'tool-call-1',
						toolName: 'pause-for-user',
						suspendPayload: { requestId: 'request-1' },
					}),
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus: createEventBus(),
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: {
				mode: 'auto',
				waitForConfirmation: async () => await Promise.resolve({ approved: true }),
				buildResumeOptions: ({ agentRunId, suspension }) => ({
					runId: agentRunId,
					toolCallId: suspension.toolCallId,
					maxIterations: 5,
				}),
			},
		});

		expect(resume).toHaveBeenCalledWith(
			'stream',
			{ approved: true },
			{ runId: 'agent-run-1', toolCallId: 'tool-call-1', maxIterations: 5 },
		);
	});

	it('registers auto confirmations before the stream finishes draining', async () => {
		const eventBus = createEventBus();
		const finishGate = createDeferred<undefined>();
		const approval = createDeferred<Record<string, unknown>>();
		const waitStarted = createDeferred<undefined>();
		const resume = vi.fn().mockResolvedValue({
			runId: 'agent-run-2',
			stream: readableFromChunks([textChunk('Done.')]),
		});
		const waitForConfirmation = vi.fn().mockImplementation(async () => {
			waitStarted.resolve(undefined);
			return await approval.promise;
		});

		const execution = executeResumableStream({
			agent: { resume },
			stream: {
				runId: 'agent-run-1',
				fullStream: (async function* () {
					yield suspensionChunk({
						toolCallId: 'tool-call-1',
						toolName: 'pause-for-user',
						suspendPayload: {
							requestId: 'request-1',
							message: 'Please confirm',
						},
					});
					await finishGate.promise;
					yield { type: 'finish', finishReason: 'tool-calls' };
				})(),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: {
				mode: 'auto',
				waitForConfirmation,
			},
		});

		await waitStarted.promise;

		expect(waitForConfirmation).toHaveBeenCalledWith('request-1');
		expect(resume).not.toHaveBeenCalled();
		const publishCalls = eventBus.publish.mock.calls as Array<[string, PublishedEvent]>;
		const confirmationEvent = publishCalls.find(
			([, event]) => event.type === 'confirmation-request',
		);
		expect(confirmationEvent?.[0]).toBe('thread-1');
		expect(confirmationEvent?.[1].payload?.requestId).toBe('request-1');

		approval.resolve({ approved: true });
		finishGate.resolve(undefined);

		await expect(execution).resolves.toEqual(
			expect.objectContaining({
				status: 'completed',
				agentRunId: 'agent-run-2',
			}),
		);
	});

	it('surfaces only the first actionable suspension in a drain', async () => {
		const eventBus = createEventBus();
		const resume = vi.fn().mockResolvedValue({
			runId: 'agent-run-2',
			stream: readableFromChunks([textChunk('Done.')]),
		});
		const waitForConfirmation = vi.fn().mockResolvedValue({ approved: true });
		const onSuspension = vi.fn((_: SuspensionInfo) => undefined);

		await executeResumableStream({
			agent: { resume },
			stream: {
				runId: 'agent-run-1',
				fullStream: fromChunks([
					suspensionChunk({
						toolCallId: 'tool-call-1',
						toolName: 'pause-for-user',
						suspendPayload: {
							requestId: 'request-1',
							message: 'First confirmation',
						},
					}),
					suspensionChunk({
						toolCallId: 'tool-call-2',
						toolName: 'pause-for-user',
						suspendPayload: {
							requestId: 'request-2',
							message: 'Second confirmation',
						},
					}),
					{ type: 'finish', finishReason: 'tool-calls' },
				]),
			},
			context: {
				threadId: 'thread-1',
				runId: 'run-1',
				agentId: 'agent-1',
				eventBus,
				signal: new AbortController().signal,
				logger: createLogger(),
			},
			control: {
				mode: 'auto',
				waitForConfirmation,
				onSuspension,
			},
		});

		expect(onSuspension).toHaveBeenCalledTimes(1);
		expect(onSuspension).toHaveBeenCalledWith({
			requestId: 'request-1',
			toolCallId: 'tool-call-1',
			toolName: 'pause-for-user',
			suspendPayload: { requestId: 'request-1', message: 'First confirmation' },
		});
		expect(waitForConfirmation).toHaveBeenCalledTimes(1);
		expect(waitForConfirmation).toHaveBeenCalledWith('request-1');

		const confirmationEvents = (eventBus.publish.mock.calls as Array<[string, PublishedEvent]>)
			.map(([, event]) => event)
			.filter((event) => event.type === 'confirmation-request');
		expect(confirmationEvents).toHaveLength(1);
		expect(confirmationEvents[0].payload?.requestId).toBe('request-1');
	});
});
