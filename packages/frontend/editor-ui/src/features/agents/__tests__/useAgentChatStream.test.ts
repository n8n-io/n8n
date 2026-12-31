/* eslint-disable import-x/no-extraneous-dependencies -- test-only */
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import type * as AgentApiModule from '../composables/useAgentApi';
import { ref, reactive, nextTick, effectScope, type Ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import {
	APPROVAL_TOOL_NAME,
	N8N_CHAT_ACTION_TOOL_NAME,
	WAIT_TOOL_NAME,
	type AgentChatMessagesResponse,
	type AgentPersistedMessageDto,
	type AgentSseEvent,
} from '@n8n/api-types';

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (k: string) => k }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showQueueErrorMock }),
}));

const showQueueErrorMock = vi.fn();
const getAgentChatQueueMock = vi.fn().mockResolvedValue({ items: [] });
const removeAgentQueuedMessageMock = vi.fn().mockResolvedValue({ removed: true });
const updateAgentQueuedMessageMock = vi.fn();
const steerAgentQueuedMessageMock = vi.fn();
const reorderAgentQueuedMessageMock = vi.fn();
const getChatMessagesMock = vi.fn();
const getTestChatMessagesMock = vi.fn();
const cancelAgentChatRunMock = vi.fn();
const cancelAgentChatExecutionMock = vi.fn();

const pushListeners: Array<(event: unknown) => void> = [];
const pushConnectMock = vi.fn();
const connectionState = reactive({ isConnected: false });

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({
		pushConnect: pushConnectMock,
		get isConnected() {
			return connectionState.isConnected;
		},
		addEventListener: (handler: (event: unknown) => void) => {
			pushListeners.push(handler);
			return () => {
				const index = pushListeners.indexOf(handler);
				if (index >= 0) pushListeners.splice(index, 1);
			};
		},
	}),
}));

vi.mock('../composables/useAgentApi', async (importOriginal) => {
	const actual = await importOriginal<typeof AgentApiModule>();
	return {
		...actual,
		getAgentChatQueue: (...args: unknown[]) => getAgentChatQueueMock(...args),
		removeAgentQueuedMessage: (...args: unknown[]) => removeAgentQueuedMessageMock(...args),
		updateAgentQueuedMessage: (...args: unknown[]) => updateAgentQueuedMessageMock(...args),
		steerAgentQueuedMessage: (...args: unknown[]) => steerAgentQueuedMessageMock(...args),
		reorderAgentQueuedMessage: (...args: unknown[]) => reorderAgentQueuedMessageMock(...args),
		getChatMessages: (...args: unknown[]) => getChatMessagesMock(...args),
		getTestChatMessages: (...args: unknown[]) => getTestChatMessagesMock(...args),
		cancelAgentChatRun: (...args: unknown[]) => cancelAgentChatRunMock(...args),
		cancelAgentChatExecution: (...args: unknown[]) => cancelAgentChatExecutionMock(...args),
	};
});

import {
	useAgentChatStream,
	type UseAgentChatStreamParams,
} from '../composables/useAgentChatStream';
import { INTERACTION_EXTENSION_TOOL_NAME } from '@/features/ai/shared/agentsChat/constants';
import { TOOL_CALL_STATE } from '@/features/agents/constants';
import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';
import {
	TEST_EXTENSION_KEY,
	testCardSuspendPayload,
	testInteractionExtensions,
} from '@/features/ai/shared/agentsChat/__tests__/fixtures/testInteractionExtension';

// Runtime fixtures include the admission event sent before runtime output.
function withExecutionStart(events: AgentSseEvent[]): AgentSseEvent[] {
	if (
		events.length === 0 ||
		events.some(
			(event) =>
				event.type === 'execution-started' ||
				event.type === 'message-queued' ||
				(event.type === 'error' && event.errorCode === 'turn_already_running'),
		)
	)
		return events;
	const executionId =
		events.find((event) => event.type === 'done')?.executionId ?? crypto.randomUUID();
	return [{ type: 'execution-started', executionId, sessionId: 'thread-1' }, ...events];
}

/** Build a `Response` whose body streams the given events as SSE `data:` lines. */
function makeSseResponse(events: AgentSseEvent[], admitted = true): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const ev of admitted ? withExecutionStart(events) : events) {
				controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
			}
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' },
	});
}

function makeInterruptedSseResponse(events: AgentSseEvent[]): Response {
	const encoder = new TextEncoder();
	let eventsSent = false;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (!eventsSent) {
				eventsSent = true;
				controller.enqueue(
					encoder.encode(
						withExecutionStart(events)
							.map((event) => `data: ${JSON.stringify(event)}\n\n`)
							.join(''),
					),
				);
				return;
			}
			controller.error(new Error('connection lost'));
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' },
	});
}

function makeAbortableSseResponse(events: AgentSseEvent[], signal: AbortSignal | null): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const event of withExecutionStart(events)) {
				controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
			}
			signal?.addEventListener(
				'abort',
				() => controller.error(new DOMException('Aborted', 'AbortError')),
				{ once: true },
			);
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' },
	});
}

function makeControllableSseResponse(
	events: AgentSseEvent[],
	signal: AbortSignal | null,
): {
	response: Response;
	emit: (events: AgentSseEvent[]) => void;
	close: (finalEvents?: AgentSseEvent[]) => void;
} {
	const encoder = new TextEncoder();
	let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
	let settled = false;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			streamController = controller;
			for (const event of withExecutionStart(events)) {
				controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
			}
			signal?.addEventListener(
				'abort',
				() => {
					if (settled) return;
					settled = true;
					controller.error(new DOMException('Aborted', 'AbortError'));
				},
				{ once: true },
			);
		},
	});

	return {
		response: new Response(stream, {
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
		}),
		emit: (events) => {
			for (const event of events)
				streamController?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
		},
		close: (finalEvents = []) => {
			if (settled) return;
			settled = true;
			for (const event of finalEvents) {
				streamController?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
			}
			streamController?.close();
		},
	};
}

beforeEach(() => {
	getChatMessagesMock.mockReset().mockRejectedValue({ httpStatusCode: 404 });
	getTestChatMessagesMock.mockReset().mockRejectedValue({ httpStatusCode: 404 });
	getAgentChatQueueMock.mockReset().mockResolvedValue({ items: [] });
	removeAgentQueuedMessageMock.mockReset().mockResolvedValue({ removed: true });
	steerAgentQueuedMessageMock.mockReset().mockResolvedValue(undefined);
	reorderAgentQueuedMessageMock.mockReset().mockResolvedValue(undefined);
	showQueueErrorMock.mockClear();
});

const hookScopes: ReturnType<typeof effectScope>[] = [];
afterEach(() => {
	for (const scope of hookScopes.splice(0)) scope.stop();
});

function buildHook(
	continueSessionId?: string,
	options: {
		newSession?: Ref<boolean>;
		onSessionCreated?: (sessionId: string) => void;
		onHistoryLoaded?: UseAgentChatStreamParams['onHistoryLoaded'];
		onUsageUpdated?: UseAgentChatStreamParams['onUsageUpdated'];
		onAgentUnavailable?: () => void;
		budgetCards?: boolean;
		channel?: Ref<'chat' | 'n8n-chat' | 'system'>;
		chatMode?: UseAgentChatStreamParams['chatMode'];
		interactionExtensions?: readonly AgentsChatInteractionExtension[];
		onStreamEvent?: UseAgentChatStreamParams['onStreamEvent'];
		messageReferences?: UseAgentChatStreamParams['messageReferences'];
	} = {},
) {
	const scope = effectScope();
	hookScopes.push(scope);
	return scope.run(() =>
		useAgentChatStream({
			projectId: ref('p1'),
			agentId: ref('a1'),
			...(continueSessionId ? { continueSessionId: ref(continueSessionId) } : {}),
			...options,
		}),
	)!;
}

describe('useAgentChatStream — SDK-aligned event handling', () => {
	let originalFetch: typeof fetch;
	let originalLocalStorage: typeof globalThis.localStorage | undefined;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		originalLocalStorage = globalThis.localStorage;
		vi.stubGlobal('localStorage', {
			getItem: vi.fn(() => ''),
		});
		cancelAgentChatExecutionMock.mockReset();
		cancelAgentChatExecutionMock.mockResolvedValue({ cancelRequested: true });
		cancelAgentChatRunMock.mockReset();
		cancelAgentChatRunMock.mockResolvedValue({ cancelled: true });
		getTestChatMessagesMock.mockReset();
		getChatMessagesMock.mockImplementation(() => getTestChatMessagesMock());
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.stubGlobal('localStorage', originalLocalStorage);
		vi.restoreAllMocks();
	});

	it('tracks model input and output check lifecycle events', async () => {
		let stream: ReturnType<typeof makeControllableSseResponse>;
		globalThis.fetch = vi.fn(async (_url, init) => {
			stream = makeControllableSseResponse(
				[{ type: 'execution-started', executionId: 'execution-1', sessionId: 'thread-1' }],
				init?.signal ?? null,
			);
			return stream.response;
		}) as typeof fetch;
		const hook = buildHook();

		const sending = hook.sendMessage('hello');
		await vi.waitFor(() => expect(hook.messagingState.value).toBe('waitingFirstChunk'));

		stream!.emit([{ type: 'model-input-check-start' }]);
		await vi.waitFor(() => expect(hook.messagingState.value).toBe('checkingInput'));
		stream!.emit([{ type: 'model-input-check-end' }, { type: 'model-output-check-start' }]);
		await vi.waitFor(() => expect(hook.messagingState.value).toBe('checkingOutput'));
		stream!.emit([{ type: 'model-output-check-end' }]);
		await vi.waitFor(() => expect(hook.messagingState.value).toBe('waitingFirstChunk'));
		stream!.close([{ type: 'done', executionId: 'execution-1' }]);
		await sending;
	});

	it.each(['chat', 'n8n-chat'] as const)(
		'shows a stop notice in %s when another surface stops the execution',
		async (channel) => {
			globalThis.fetch = vi.fn().mockResolvedValue(
				makeSseResponse([
					{ type: 'execution-started', executionId: 'exec-stopped', sessionId: 'thread-1' },
					{ type: 'text-delta', id: 'text', delta: 'Working on it' },
					{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'work', input: {} },
					{ type: 'finish', finishReason: 'cancelled' },
					{ type: 'finish', finishReason: 'cancelled' },
					{ type: 'done', executionId: 'exec-stopped' },
				]),
			);
			const hook = buildHook(undefined, { channel: ref(channel) });

			await hook.sendMessage('Start');
			await flushPromises();

			expect(hook.messages.value.filter(({ id }) => id === 'exec-stopped:stopped')).toHaveLength(1);
			expect(hook.messages.value.at(-1)).toMatchObject({
				id: 'exec-stopped:stopped',
				executionId: 'exec-stopped',
			});
			expect(hook.messages.value.flatMap(({ toolCalls }) => toolCalls ?? [])).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ toolCallId: 'tc-1', state: 'cancelled' }),
				]),
			);
			expect(cancelAgentChatExecutionMock).not.toHaveBeenCalled();
		},
	);

	it.each(['chat', 'n8n-chat'] as const)(
		'closes suspended cards when a %s execution is stopped elsewhere',
		async (channel) => {
			const stream = makeControllableSseResponse(
				[
					{ type: 'execution-started', executionId: 'exec-stopped', sessionId: 'thread-1' },
					{ type: 'tool-call', toolCallId: 'tc-approval', toolName: 'calculator', input: {} },
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-approval',
							runId: 'run-approval',
							toolName: 'calculator',
							input: { type: 'approval', toolName: 'calculator', args: {} },
						},
					},
				],
				null,
			);
			globalThis.fetch = vi.fn().mockResolvedValue(stream.response);
			const hook = buildHook(undefined, { channel: ref(channel) });
			const sending = hook.sendMessage('Start');
			await flushPromises();
			const assistant = hook.messages.value[1];
			expect(assistant.status).toBe('awaitingUser');
			expect(assistant.interactive?.resolvedAt).toBeUndefined();

			stream.close([
				{ type: 'finish', finishReason: 'cancelled' },
				{ type: 'done', executionId: 'exec-stopped' },
			]);
			await sending;
			await flushPromises();

			expect(assistant.toolCalls?.[0]).toMatchObject({ state: 'cancelled', canceled: true });
			expect(assistant.interactive).toMatchObject({
				cancelled: true,
				resolvedAt: expect.any(Number),
			});
			expect(assistant.status).toBe('success');
			expect(hook.messages.value.at(-1)?.id).toBe('exec-stopped:stopped');
			expect(cancelAgentChatExecutionMock).not.toHaveBeenCalled();
		},
	);

	it('reports usage at turn boundaries and refreshes it at completion', async () => {
		const onUsageUpdated = vi.fn();
		const stream = makeControllableSseResponse(
			[{ type: 'execution-started', executionId: 'execution-1', sessionId: 'thread-1' }],
			null,
		);
		globalThis.fetch = vi.fn(async () => stream.response);
		const hook = buildHook('thread-1', { onUsageUpdated });
		const sending = hook.sendMessage('hello');
		await flushPromises();
		stream.emit([{ type: 'text-delta', id: 'text-1', delta: 'hello' }]);
		await flushPromises();
		expect(onUsageUpdated).toHaveBeenCalledOnce();
		expect(onUsageUpdated).toHaveBeenLastCalledWith({
			sessionId: 'thread-1',
			executionId: 'execution-1',
			usage: undefined,
			complete: false,
		});
		const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: 0.01 };
		stream.emit([{ type: 'usage', usage }]);
		await flushPromises();
		expect(onUsageUpdated).toHaveBeenLastCalledWith({
			sessionId: 'thread-1',
			executionId: 'execution-1',
			usage,
			complete: false,
		});
		const finalUsage = { promptTokens: 20, completionTokens: 10, totalTokens: 30, cost: 0.02 };
		stream.close([
			{ type: 'finish', finishReason: 'stop', usage: finalUsage },
			{ type: 'done', executionId: 'execution-1' },
		]);
		await sending;
		await flushPromises();
		expect(onUsageUpdated).toHaveBeenNthCalledWith(3, {
			sessionId: 'thread-1',
			executionId: 'execution-1',
			usage: finalUsage,
			complete: false,
		});
		expect(onUsageUpdated).toHaveBeenLastCalledWith({
			sessionId: 'thread-1',
			executionId: 'execution-1',
			usage: undefined,
			complete: true,
		});
	});

	it('passes on every received stream event, in order', async () => {
		const onStreamEvent = vi.fn();
		const events: AgentSseEvent[] = [
			{ type: 'execution-started', executionId: 'execution-1', sessionId: 'thread-1' },
			{ type: 'text-delta', id: 'text-1', delta: 'Hel' },
			{ type: 'text-delta', id: 'text-1', delta: 'lo' },
			{ type: 'finish', finishReason: 'stop' },
			{ type: 'done', executionId: 'execution-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events));
		const hook = buildHook('thread-1', { onStreamEvent });

		await hook.sendMessage('hello');
		await flushPromises();

		expect(onStreamEvent.mock.calls.map(([event]) => event)).toEqual(events);
	});

	it('renders nested approval while preserving delegated tool input', async () => {
		const delegateInput = {
			subAgentId: 'inline',
			taskName: 'research_api',
			goal: 'Research the requested API',
			context: 'Use the configured research agent',
		};
		const suspendPayload = {
			type: 'approval',
			toolName: 'http_request',
			args: { url: 'https://example.com/data' },
		};
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'parent-tool-call-1',
				toolName: 'delegate_subagent',
				input: delegateInput,
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'parent-tool-call-1',
					runId: 'parent-run-1',
					toolName: 'delegate_subagent',
					input: suspendPayload,
				},
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('research this API');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value[1];
		expect(assistant.status).toBe('awaitingUser');
		expect(assistant.toolCalls?.[0]).toMatchObject({
			input: delegateInput,
			suspendPayload,
			state: 'suspended',
			runId: 'parent-run-1',
		});
		expect(assistant.interactive).toEqual({
			toolCallId: 'parent-tool-call-1',
			toolName: APPROVAL_TOOL_NAME,
			input: suspendPayload,
			runId: 'parent-run-1',
		});
	});

	it('treats a suspension as a valid ending when the stream closes without done', async () => {
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'tc-approval',
				toolName: 'calculator',
				input: { input: '2 + 2' },
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-approval',
					runId: 'run-approval',
					toolName: 'calculator',
					input: {
						type: 'approval',
						toolName: 'calculator',
						args: { input: '2 + 2' },
					},
				},
			},
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('calculate 2 + 2');
		await flushPromises();
		await nextTick();

		const assistantMessages = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistantMessages).toHaveLength(1);
		expect(assistantMessages[0].status).toBe('awaitingUser');
		expect(assistantMessages[0].toolCalls?.[0].state).toBe('suspended');
	});

	it.each([
		['an approval', { approved: true }, { approved: true }],
		['a saved-login card opened with the login', { decision: 'useSavedLogin' }, { approved: true }],
		[
			'a saved-login card opened without the login',
			{ decision: 'withoutSavedLogin' },
			{ approved: true },
		],
		['a denied saved-login card', { decision: 'deny' }, { approved: false }],
	])(
		'posts %s to the chat resume endpoint in preview chat mode',
		async (_, resumeData, resolved) => {
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(
					makeSseResponse([
						{
							type: 'tool-call',
							toolCallId: 'tc-approval',
							toolName: 'calculator',
							input: { input: '2 + 2' },
						},
						{
							type: 'tool-call-suspended',
							payload: {
								toolCallId: 'tc-approval',
								runId: 'run-approval',
								toolName: 'calculator',
								input: {
									type: 'approval',
									toolName: 'calculator',
									args: { input: '2 + 2' },
								},
							},
						},
						{ type: 'done' },
					]),
				)
				.mockResolvedValueOnce(
					makeSseResponse([
						{
							type: 'tool-result',
							toolCallId: 'tc-approval',
							toolName: 'calculator',
							output: { result: 4 },
						},
						{ type: 'done' },
					]),
				);
			globalThis.fetch = fetchMock as unknown as typeof fetch;

			const hook = buildHook();
			await hook.sendMessage('calculate 2 + 2');
			await flushPromises();
			await nextTick();

			await hook.resume({ runId: 'run-approval', toolCallId: 'tc-approval', resumeData });

			expect(fetchMock).toHaveBeenNthCalledWith(
				2,
				'http://localhost:5678/projects/p1/agents/v2/a1/chat/resume',
				expect.objectContaining({
					body: JSON.stringify({ runId: 'run-approval', toolCallId: 'tc-approval', resumeData }),
				}),
			);
			const assistant = hook.messages.value[1];
			expect(assistant.interactive?.resolvedValue).toEqual(resolved);
			expect(assistant.status).toBe('success');
		},
	);

	it('cancels an open chat interaction before steering with a new message', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				makeSseResponse([
					{
						type: 'tool-call',
						toolCallId: 'tc-question',
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						input: {
							action: 'respond',
							input: {
								message: {
									card: {
										components: [{ type: 'button', label: 'Continue', value: 'continue' }],
									},
								},
							},
						},
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-question',
							runId: 'run-question',
							toolName: N8N_CHAT_ACTION_TOOL_NAME,
							input: { type: 'integration_action' },
						},
					},
				]),
			)
			.mockResolvedValueOnce(makeSseResponse([{ type: 'done' }]));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('ask me a question');
		await flushPromises();
		await hook.cancelAndSteer('take another approach');

		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			'http://localhost:5678/projects/p1/agents/v2/a1/chat/resume',
			expect.objectContaining({
				body: JSON.stringify({
					runId: 'run-question',
					toolCallId: 'tc-question',
					resumeData: {
						_type: 'agent.cancellation',
						message: 'take another approach',
					},
				}),
			}),
		);
	});

	// An abandoned waiting card from an earlier turn must not become the steering
	// target: cancelling it would answer the wrong tool call and leave the
	// question the user is actually looking at open.
	it('steers the current turn question, not a waiting card left open earlier', async () => {
		const waitTurn = makeSseResponse([
			{
				type: 'tool-call',
				toolCallId: 'tc-wait',
				toolName: 'long_wait_workflow',
				input: {},
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-wait',
					runId: 'run-wait',
					toolName: 'long_wait_workflow',
					input: {
						type: 'workflow_wait',
						title: 'Waiting on "Long wait"',
						components: [{ type: 'button', label: 'Check for the result', value: 'continue' }],
					},
				},
			},
		]);
		const questionTurn = makeSseResponse([
			{
				type: 'tool-call',
				toolCallId: 'tc-question',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				input: {
					action: 'respond',
					input: {
						message: {
							card: { components: [{ type: 'button', label: 'Continue', value: 'continue' }] },
						},
					},
				},
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-question',
					runId: 'run-question',
					toolName: N8N_CHAT_ACTION_TOOL_NAME,
					input: { type: 'integration_action' },
				},
			},
		]);
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(waitTurn)
			.mockResolvedValueOnce(questionTurn)
			.mockResolvedValueOnce(makeSseResponse([{ type: 'done' }]));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('start a long wait');
		await flushPromises();
		await hook.sendMessage('ask me a question');
		await flushPromises();
		await hook.cancelAndSteer('take another approach');

		expect(fetchMock).toHaveBeenNthCalledWith(
			3,
			'http://localhost:5678/projects/p1/agents/v2/a1/chat/resume',
			expect.objectContaining({
				body: expect.stringContaining('"toolCallId":"tc-question"'),
			}),
		);
		expect(fetchMock.mock.calls[2][1].body).not.toContain('tc-wait');
	});

	// Only the workflow, the card's own button, or Stop may end a wait. Steering it
	// would abandon the run and leave the sub-workflow finishing into nothing.
	it('refuses to steer a waiting card even when it is the current turn', async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(
			makeSseResponse([
				{
					type: 'tool-call',
					toolCallId: 'tc-wait',
					toolName: 'long_wait_workflow',
					input: {},
				},
				{
					type: 'tool-call-suspended',
					payload: {
						toolCallId: 'tc-wait',
						runId: 'run-wait',
						toolName: 'long_wait_workflow',
						input: {
							type: 'workflow_wait',
							title: 'Waiting on "Long wait"',
							components: [{ type: 'button', label: 'Check for the result', value: 'continue' }],
						},
					},
				},
			]),
		);
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('start a long wait');
		await flushPromises();
		await hook.cancelAndSteer('never mind, do something else');

		// Only the original turn was sent — no resume, so the wait stays parked.
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const assistant = hook.messages.value[hook.messages.value.length - 1];
		expect(assistant.interactive?.resolvedAt).toBeUndefined();
		expect(assistant.interactive?.cancelled).toBeUndefined();
	});

	it('cancels an idle suspended interaction and settles its UI state', async () => {
		globalThis.fetch = vi.fn(async () =>
			makeSseResponse([
				{
					type: 'tool-call',
					toolCallId: 'tc-approval',
					toolName: 'calculator',
					input: { input: '2 + 2' },
				},
				{
					type: 'tool-call-suspended',
					payload: {
						toolCallId: 'tc-approval',
						runId: 'run-approval',
						toolName: 'calculator',
						input: {
							type: 'approval',
							toolName: 'calculator',
							args: { input: '2 + 2' },
						},
					},
				},
			]),
		) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('calculate 2 + 2');
		await flushPromises();
		await hook.stopGenerating();

		expect(cancelAgentChatRunMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'run-approval',
			'chat',
		);
		const assistant = hook.messages.value[1];
		expect(assistant.toolCalls?.[0]).toMatchObject({ state: 'cancelled', canceled: true });
		expect(assistant.interactive?.resolvedAt).toBeDefined();
		expect(assistant.status).toBe('success');
	});

	it('queues new messages while suspended-run cancellation is pending', async () => {
		const fetchMock = vi.fn(async () =>
			makeSseResponse([
				{
					type: 'tool-call',
					toolCallId: 'tc-external',
					toolName: 'external_action',
					input: { channel: 'external' },
				},
				{
					type: 'tool-call-suspended',
					payload: {
						toolCallId: 'tc-external',
						runId: 'run-external',
						toolName: 'external_action',
						input: { type: 'integration_action' },
					},
				},
			]),
		);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		let resolveCancellation = (_value: { cancelled: boolean }) => {};
		cancelAgentChatRunMock.mockReturnValue(
			new Promise((resolve) => {
				resolveCancellation = resolve;
			}),
		);

		const hook = buildHook();
		await hook.sendMessage('wait for external approval');
		await flushPromises();
		const stop = hook.stopGenerating();
		await vi.waitFor(() => expect(cancelAgentChatRunMock).toHaveBeenCalled());
		expect(hook.isCancelling.value).toBe(true);

		fetchMock.mockImplementationOnce(async () =>
			makeSseResponse([{ type: 'message-queued', queueId: '2', sessionId: 'thread-1' }], false),
		);
		await hook.sendMessage('start another run');
		await flushPromises();

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(hook.messages.value.some((message) => message.content === 'start another run')).toBe(
			false,
		);

		resolveCancellation({ cancelled: true });
		await stop;
		expect(hook.isCancelling.value).toBe(false);
	});

	it('reconciles history when suspended-run cancellation fails', async () => {
		const approvalInput = {
			type: 'approval' as const,
			toolName: 'calculator',
			args: { input: '2 + 2' },
		};
		let closeStream = () => {};
		globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
			const controlled = makeControllableSseResponse(
				[
					{
						type: 'tool-call',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-approval',
							runId: 'run-approval',
							toolName: 'calculator',
							input: approvalInput,
						},
					},
				],
				init.signal ?? null,
			);
			closeStream = controlled.close;
			return controlled.response;
		}) as typeof fetch;
		cancelAgentChatRunMock.mockRejectedValue(new Error('request failed'));
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'm1',
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolName: 'calculator',
							toolCallId: 'tc-approval',
							input: approvalInput,
						},
					],
				},
			],
			openSuspensions: [{ toolCallId: 'tc-approval', runId: 'run-approval' }],
		});

		const hook = buildHook();
		const send = hook.sendMessage('calculate 2 + 2');
		let sendSettled = false;
		void send.then(() => {
			sendSettled = true;
		});
		await vi.waitFor(() => expect(hook.messages.value[1]?.status).toBe('awaitingUser'));
		try {
			hook.activeExecutionId.value = null;
			await hook.stopGenerating();
			await vi.waitFor(() => expect(sendSettled).toBe(true), { timeout: 250 });

			expect(getTestChatMessagesMock).toHaveBeenCalled();
			const assistant = hook.messages.value.at(-1)!;
			expect(assistant.status).toBe('awaitingUser');
			expect(assistant.toolCalls?.[0].state).toBe('suspended');
			expect(assistant.interactive?.runId).toBe('run-approval');
		} finally {
			closeStream();
			await send;
		}
	});

	it('keeps the open suspension when cancellation and history reconciliation fail', async () => {
		const approvalInput = {
			type: 'approval' as const,
			toolName: 'calculator',
			args: { input: '2 + 2' },
		};
		let closeStream = () => {};
		globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
			const controlled = makeControllableSseResponse(
				[
					{
						type: 'tool-call',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-approval',
							runId: 'run-approval',
							toolName: 'calculator',
							input: approvalInput,
						},
					},
				],
				init.signal ?? null,
			);
			closeStream = controlled.close;
			return controlled.response;
		}) as typeof fetch;
		cancelAgentChatRunMock.mockRejectedValue(new Error('request failed'));
		getTestChatMessagesMock.mockRejectedValue(new Error('history unavailable'));

		const hook = buildHook();
		const send = hook.sendMessage('calculate 2 + 2');
		let sendSettled = false;
		void send.then(() => {
			sendSettled = true;
		});
		await vi.waitFor(() => expect(hook.messages.value[1]?.status).toBe('awaitingUser'));
		try {
			hook.activeExecutionId.value = null;
			await hook.stopGenerating();
			await vi.waitFor(() => expect(sendSettled).toBe(true), { timeout: 250 });

			const assistant = hook.messages.value[1];
			expect(assistant.status).toBe('awaitingUser');
			expect(assistant.toolCalls?.[0].state).toBe('suspended');
			expect(assistant.interactive?.runId).toBe('run-approval');
		} finally {
			closeStream();
			await send;
		}
	});

	it('cancels a suspended checkpoint when stopping before its stream closes', async () => {
		const fetchMock = vi.fn(async (_url: string, init: RequestInit) =>
			makeAbortableSseResponse(
				[
					{
						type: 'tool-call',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-approval',
							runId: 'run-approval',
							toolName: 'calculator',
							input: {
								type: 'approval',
								toolName: 'calculator',
								args: { input: '2 + 2' },
							},
						},
					},
				],
				init.signal ?? null,
			),
		);
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		const send = hook.sendMessage('calculate 2 + 2');
		await vi.waitFor(() => expect(hook.messages.value[1]?.toolCalls?.[0].state).toBe('suspended'));
		hook.activeExecutionId.value = null;
		await hook.stopGenerating();
		await send;

		expect(cancelAgentChatRunMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'run-approval',
			'chat',
		);
		expect(hook.messages.value[1].toolCalls?.[0].state).toBe('cancelled');
	});

	it('settles an active non-card suspension and its parallel tool calls', async () => {
		globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) =>
			makeAbortableSseResponse(
				[
					{
						type: 'tool-call',
						toolCallId: 'tc-external',
						toolName: 'external_action',
						input: { channel: 'external' },
					},
					{
						type: 'tool-call',
						toolCallId: 'tc-parallel',
						toolName: 'slow_action',
						input: {},
					},
					{
						type: 'tool-execution-start',
						toolCallId: 'tc-parallel',
						toolName: 'slow_action',
						startTime: 1_000,
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-external',
							runId: 'run-external',
							toolName: 'external_action',
							input: { type: 'integration_action' },
						},
					},
				],
				init.signal ?? null,
			),
		) as typeof fetch;

		const hook = buildHook();
		const send = hook.sendMessage('wait for external approval');
		await vi.waitFor(() => expect(hook.messages.value[1]?.toolCalls?.[0].state).toBe('suspended'));
		hook.activeExecutionId.value = null;
		await hook.stopGenerating();
		await send;

		expect(cancelAgentChatRunMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'run-external',
			'chat',
		);
		expect(hook.messages.value[1].status).toBe('success');
		expect(hook.messages.value[1].toolCalls).toEqual([
			expect.objectContaining({
				toolCallId: 'tc-external',
				state: 'cancelled',
				canceled: true,
			}),
			expect.objectContaining({
				toolCallId: 'tc-parallel',
				state: 'cancelled',
				canceled: true,
			}),
		]);
	});

	it('settles every suspended tool call belonging to a cancelled run', async () => {
		globalThis.fetch = vi.fn(async () =>
			makeSseResponse([
				{
					type: 'tool-call',
					toolCallId: 'tc-first',
					toolName: 'external_action',
					input: { value: 'first' },
				},
				{
					type: 'tool-call',
					toolCallId: 'tc-second',
					toolName: 'external_action',
					input: { value: 'second' },
				},
				{
					type: 'tool-call-suspended',
					payload: {
						toolCallId: 'tc-first',
						runId: 'run-parallel',
						toolName: 'external_action',
						input: { type: 'integration_action' },
					},
				},
				{
					type: 'tool-call-suspended',
					payload: {
						toolCallId: 'tc-second',
						runId: 'run-parallel',
						toolName: 'external_action',
						input: { type: 'integration_action' },
					},
				},
			]),
		) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('wait for both actions');
		await flushPromises();
		await hook.stopGenerating();

		expect(hook.messages.value[1].toolCalls).toEqual([
			expect.objectContaining({ toolCallId: 'tc-first', state: 'cancelled', canceled: true }),
			expect.objectContaining({ toolCallId: 'tc-second', state: 'cancelled', canceled: true }),
		]);
	});

	it('does not reopen a submitted HITL card when its resumed stream is stopped', async () => {
		let closeResume = () => {};
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				makeSseResponse([
					{
						type: 'tool-call',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-approval',
							runId: 'run-approval',
							toolName: 'calculator',
							input: {
								type: 'approval',
								toolName: 'calculator',
								args: { input: '2 + 2' },
							},
						},
					},
				]),
			)
			.mockImplementationOnce(async (_url: string, init: RequestInit) => {
				const controlled = makeControllableSseResponse(
					[{ type: 'execution-started', executionId: 'resumed-execution', sessionId: 'thread-1' }],
					init.signal ?? null,
				);
				closeResume = controlled.close;
				return controlled.response;
			});
		cancelAgentChatExecutionMock.mockImplementation(async () => {
			closeResume();
			return { cancelRequested: true };
		});
		getChatMessagesMock.mockRejectedValue(new Error('history unavailable'));

		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('calculate 2 + 2');
		await flushPromises();
		const resume = hook.resume({
			runId: 'run-approval',
			toolCallId: 'tc-approval',
			resumeData: { approved: false },
		});
		await vi.waitFor(() => expect(hook.activeExecutionId.value).toBe('resumed-execution'));
		await hook.stopGenerating();
		await resume;

		const assistant = hook.messages.value[1];
		expect(assistant.toolCalls?.[0].state).toBe('done');
		expect(assistant.interactive?.resolvedAt).toBeDefined();
		expect(assistant.status).toBe('success');
	});

	it('reopens a cancelled HITL card when backend cleanup re-suspends it', async () => {
		const approvalInput = {
			type: 'approval' as const,
			toolName: 'calculator',
			args: { input: '2 + 2' },
		};
		const suspensionEvent: AgentSseEvent = {
			type: 'tool-call-suspended',
			payload: {
				toolCallId: 'tc-approval',
				runId: 'run-approval',
				toolName: 'calculator',
				input: approvalInput,
			},
		};
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				makeSseResponse([
					{
						type: 'tool-call',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					suspensionEvent,
				]),
			)
			.mockResolvedValueOnce(makeSseResponse([suspensionEvent]));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('calculate 2 + 2');
		await flushPromises();
		await hook.resume({
			runId: 'run-approval',
			toolCallId: 'tc-approval',
			cancelled: true,
			text: 'Keep waiting',
		});

		const assistant = hook.messages.value[1];
		expect(assistant.status).toBe('awaitingUser');
		expect(assistant.toolCalls?.[0]).toMatchObject({
			state: 'suspended',
			canceled: false,
			output: undefined,
			displaySummary: undefined,
		});
		expect(assistant.interactive).toMatchObject({
			toolCallId: 'tc-approval',
			runId: 'run-approval',
		});
		expect(assistant.interactive?.cancelled).toBeUndefined();
		expect(assistant.interactive?.resolvedAt).toBeUndefined();
	});

	it('reconciles a failed resume against the backend suspension state', async () => {
		const approvalInput = {
			type: 'approval' as const,
			toolName: 'calculator',
			args: { input: '2 + 2' },
		};
		globalThis.fetch = vi
			.fn()
			.mockResolvedValueOnce(
				makeSseResponse([
					{
						type: 'tool-call',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-approval',
							runId: 'run-approval',
							toolName: 'calculator',
							input: approvalInput,
						},
					},
				]),
			)
			.mockResolvedValueOnce(
				makeSseResponse([{ type: 'error', message: 'This action has already been handled' }]),
			) as unknown as typeof fetch;
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'm1',
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolName: 'calculator',
							toolCallId: 'tc-approval',
							input: approvalInput,
						},
					],
				},
			],
			openSuspensions: [],
		});

		const hook = buildHook();
		await hook.sendMessage('calculate 2 + 2');
		await flushPromises();
		await hook.resume({
			runId: 'run-approval',
			toolCallId: 'tc-approval',
			resumeData: { approved: false },
		});

		expect(getTestChatMessagesMock).toHaveBeenCalled();
		const assistant = hook.messages.value[0];
		expect(assistant.interactive).toBeUndefined();
		expect(assistant.toolCalls?.[0].state).toBe('cancelled');
	});

	it.each([
		['failed', makeSseResponse, undefined],
		['interrupted', makeInterruptedSseResponse, undefined],
		['busy', makeSseResponse, 'turn_already_running'],
	] as const)(
		'keeps the suspended card after a %s resume and failed refresh',
		async (_outcome, response, errorCode) => {
			const approvalInput = {
				type: 'approval' as const,
				toolName: 'calculator',
				args: { input: '2 + 2' },
			};
			globalThis.fetch = vi
				.fn()
				.mockResolvedValueOnce(
					makeSseResponse([
						{
							type: 'tool-call',
							toolCallId: 'tc-approval',
							toolName: 'calculator',
							input: { input: '2 + 2' },
						},
						{
							type: 'tool-call-suspended',
							payload: {
								toolCallId: 'tc-approval',
								runId: 'run-approval',
								toolName: 'calculator',
								input: approvalInput,
							},
						},
					]),
				)
				.mockResolvedValueOnce(
					response([
						{
							type: 'error',
							message: 'Resume failed',
							...(errorCode ? { errorCode } : {}),
						},
					]),
				) as unknown as typeof fetch;
			getTestChatMessagesMock.mockRejectedValue(
				Object.assign(new Error('thread not found'), { httpStatusCode: 404 }),
			);

			const hook = buildHook();
			await hook.sendMessage('calculate 2 + 2');
			await flushPromises();
			const result = await hook.resume({
				runId: 'run-approval',
				toolCallId: 'tc-approval',
				resumeData: { approved: false },
			});

			expect(result).toBe(errorCode ? 'busy' : 'sent');
			expect(getTestChatMessagesMock).toHaveBeenCalled();
			expect(hook.messages.value[0].content).toBe('calculate 2 + 2');
			const assistant = hook.messages.value[1];
			expect(assistant.status).toBe('awaitingUser');
			expect(assistant.toolCalls?.[0].state).toBe('suspended');
			expect(assistant.interactive?.resolvedAt).toBeUndefined();
		},
	);

	it('runs the onAccepted callback of a resume once the server starts the run', async () => {
		globalThis.fetch = vi.fn(async () =>
			makeSseResponse([{ type: 'text-delta', id: 't-1', delta: 'ok' }, { type: 'done' }]),
		) as unknown as typeof fetch;
		const onAccepted = vi.fn();

		const hook = buildHook();
		const result = await hook.resume(
			{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } },
			onAccepted,
		);

		expect(result).toBe('sent');
		expect(onAccepted).toHaveBeenCalledOnce();
	});

	it.each([
		[
			'refuses a busy turn',
			() =>
				makeSseResponse([{ type: 'error', message: 'Busy', errorCode: 'turn_already_running' }]),
		],
		[
			'rejects the resume before the run starts',
			() => makeSseResponse([{ type: 'error', message: 'Invalid' }], false),
		],
		[
			'answers with an HTTP error',
			() => new Response(null, { status: 500, statusText: 'Server error' }),
		],
	] as const)(
		'does not run the onAccepted callback of a resume when the server %s',
		async (_case, response) => {
			globalThis.fetch = vi.fn(async () => response()) as unknown as typeof fetch;
			const onAccepted = vi.fn();

			const hook = buildHook();
			await hook.resume(
				{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } },
				onAccepted,
			);
			await flushPromises();

			expect(onAccepted).not.toHaveBeenCalled();
		},
	);

	it('does not send a resume or run its onAccepted callback while a turn streams', async () => {
		let signal: AbortSignal | null = null;
		const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			signal = init?.signal ?? null;
			return makeAbortableSseResponse(
				[{ type: 'execution-started', executionId: 'exec-1', sessionId: 'thread-1' }],
				signal,
			);
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const onAccepted = vi.fn();

		const hook = buildHook();
		void hook.sendMessage('hi');
		await flushPromises();
		expect(hook.isStreaming.value).toBe(true);

		const result = await hook.resume(
			{ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } },
			onAccepted,
		);

		expect(result).toBe('busy');
		expect(onAccepted).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledOnce();
		hook.detachStream();
	});

	it('sends a resume once the response of the suspended turn ends', async () => {
		let closeTurn = () => {};
		const fetchMock = vi
			.fn()
			.mockImplementationOnce(async (_url: string, init: RequestInit) => {
				const turn = makeControllableSseResponse(
					[
						{
							type: 'tool-call-suspended',
							payload: {
								toolCallId: 'tc-1',
								runId: 'run-1',
								toolName: 'calculator',
								input: { type: 'approval', toolName: 'calculator', args: {} },
							},
						},
					],
					init.signal ?? null,
				);
				closeTurn = turn.close;
				return turn.response;
			})
			.mockImplementationOnce(async () => makeSseResponse([{ type: 'done' }]));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		void hook.sendMessage('hi');
		await vi.waitFor(() => expect(hook.messages.value.at(-1)?.interactive).toBeDefined());
		expect(hook.isStreaming.value).toBe(true);

		const resume = hook.resume({
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: { approved: true },
		});
		await flushPromises();
		expect(fetchMock).toHaveBeenCalledOnce();

		closeTurn();

		expect(await resume).toBe('sent');
		expect(String(fetchMock.mock.calls[1][0])).toContain('/resume');
	});

	it('sends only the first of two resumes that wait for the same turn to end', async () => {
		const suspended = (toolCallId: string): AgentSseEvent => ({
			type: 'tool-call-suspended',
			payload: {
				toolCallId,
				runId: 'run-1',
				toolName: 'calculator',
				input: { type: 'approval', toolName: 'calculator', args: {} },
			},
		});
		let closeTurn = () => {};
		const fetchMock = vi
			.fn()
			.mockImplementationOnce(async (_url: string, init: RequestInit) => {
				const turn = makeControllableSseResponse(
					[suspended('tc-1'), suspended('tc-2')],
					init.signal ?? null,
				);
				closeTurn = turn.close;
				return turn.response;
			})
			.mockImplementationOnce(async () => makeSseResponse([{ type: 'done' }]));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		void hook.sendMessage('hi');
		await vi.waitFor(() => expect(hook.messages.value.at(-1)?.toolCalls).toHaveLength(2));

		const first = hook.resume({
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: { approved: true },
		});
		const second = hook.resume({
			runId: 'run-1',
			toolCallId: 'tc-2',
			resumeData: { approved: true },
		});
		closeTurn();

		expect(await first).toBe('sent');
		expect(await second).toBe('busy');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('breaks out of the consume loop on `done` so isStreaming flips back to false', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'hello' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hi');
		await flushPromises();
		await nextTick();

		expect(hook.isStreaming.value).toBe(false);
	});

	it('keeps the budget stop card after history replaces the transcript', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'assistant-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'partial' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		const assistant = hook.messages.value.find((message) => message.role === 'assistant');
		expect(assistant?.content).toBe('partial');
		expect(assistant?.budgetNotices?.[0]?.code).toBe('budget.session');
	});

	it('keeps a budget stop card when the stop persisted no assistant text', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		const events: AgentSseEvent[] = [
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.monthly' } },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		const assistant = hook.messages.value.find((message) => message.role === 'assistant');
		expect(assistant?.budgetNotices?.[0]?.code).toBe('budget.monthly');
	});

	it('shows a model guardrail stop and does not add a budget card', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		const events: AgentSseEvent[] = [
			{
				type: 'finish',
				finishReason: 'guardrail',
				guardrail: { code: 'guardrail.pii.pii_1' },
			},
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		const assistant = hook.messages.value.find((message) => message.role === 'assistant');
		expect(assistant?.guardrailStopCode).toBe('guardrail.pii.pii_1');
		expect(assistant?.budgetNotices).toBeUndefined();
	});

	it('keeps a model guardrail stop that history already recorded', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'exec-1:assistant',
					role: 'assistant',
					content: [],
					executionId: 'exec-1',
					executionStatus: 'success',
					guardrailStopCode: 'guardrail.pii.pii_1',
				},
			],
			openSuspensions: [],
		});
		const events: AgentSseEvent[] = [
			{
				type: 'finish',
				finishReason: 'guardrail',
				guardrail: { code: 'guardrail.pii.pii_1' },
			},
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hi');
		await flushPromises();

		const assistants = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistants).toHaveLength(1);
		expect(assistants[0]?.guardrailStopCode).toBe('guardrail.pii.pii_1');
		expect(assistants[0]?.budgetNotices).toBeUndefined();
	});

	it('does not append an older model guardrail stop when a refresh drops that turn', async () => {
		const stoppedTurn: AgentPersistedMessageDto[] = [
			{
				id: 'e1:user',
				role: 'user',
				executionId: 'e1',
				content: [{ type: 'text', text: 'email' }],
			},
			{
				id: 'e1:assistant',
				role: 'assistant',
				executionId: 'e1',
				content: [],
				guardrailStopCode: 'guardrail.pii.pii_1',
			},
		];
		const secondTurn: AgentPersistedMessageDto[] = [
			{
				id: 'e2:user',
				role: 'user',
				executionId: 'e2',
				content: [{ type: 'text', text: 'later' }],
			},
			{
				id: 'e2:assistant',
				role: 'assistant',
				executionId: 'e2',
				content: [{ type: 'text', text: 'ok' }],
			},
		];
		const thirdTurn: AgentPersistedMessageDto[] = [
			{
				id: 'e3:user',
				role: 'user',
				executionId: 'e3',
				content: [{ type: 'text', text: 'newest' }],
			},
			{
				id: 'e3:assistant',
				role: 'assistant',
				executionId: 'e3',
				content: [{ type: 'text', text: 'done' }],
			},
		];
		const page = (
			pageMessages: AgentPersistedMessageDto[],
			nextCursor: string | null,
		): AgentChatMessagesResponse => ({
			messages: pageMessages,
			openSuspensions: [],
			nextCursor,
		});
		getTestChatMessagesMock
			.mockResolvedValueOnce(page(secondTurn, 'cursor-1'))
			.mockResolvedValueOnce(page(stoppedTurn, null))
			.mockResolvedValueOnce(page([...secondTurn, ...thirdTurn], 'cursor-1'));

		const hook = buildHook('thread-1');
		await hook.loadHistory();
		await hook.loadOlderMessages();

		hook.refresh();
		await vi.waitFor(() => expect(getChatMessagesMock).toHaveBeenCalledTimes(3));
		await flushPromises();

		expect(hook.messages.value.map((message) => message.id)).toEqual([
			'e1:user',
			'e1:assistant',
			'e2:user',
			'e2:assistant',
			'e3:user',
			'e3:assistant',
		]);
		expect(
			hook.messages.value.filter((message) => message.guardrailStopCode === 'guardrail.pii.pii_1'),
		).toHaveLength(1);
	});

	it('does not reinsert a budget stop card on a later history refresh', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'assistant-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'partial' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		const restored = hook.messages.value.find((message) => message.role === 'assistant');
		expect(restored?.budgetNotices?.[0]?.code).toBe('budget.session');

		// Simulate the user raising the budget: the card is cleared in memory.
		for (const message of hook.messages.value) {
			delete message.budgetNotices;
		}

		// A later push-triggered refresh must not bring the consumed notice back.
		for (const listener of [...pushListeners]) {
			listener({
				type: 'agentExecutionUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-1', executionId: 'exec-1' },
			});
		}
		await flushPromises();

		const after = hook.messages.value.find((message) => message.role === 'assistant');
		expect(after?.budgetNotices).toBeUndefined();
	});

	it('does not restore a budget stop card into another session’s transcript', async () => {
		const threadId = ref('thread-1');
		const firstRefresh = Promise.withResolvers<AgentChatMessagesResponse>();
		const secondRefresh = Promise.withResolvers<AgentChatMessagesResponse>();
		getTestChatMessagesMock
			.mockReturnValueOnce(firstRefresh.promise)
			.mockReturnValueOnce(secondRefresh.promise)
			.mockResolvedValue({
				messages: [
					{
						id: 'user-1',
						role: 'user',
						content: [{ type: 'text', text: 'hi' }],
						executionId: 'exec-1',
					},
					{
						id: 'assistant-1',
						role: 'assistant',
						content: [{ type: 'text', text: 'partial' }],
						executionId: 'exec-1',
					},
				],
				openSuspensions: [],
			});
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const scope = effectScope();
		hookScopes.push(scope);
		const hook = scope.run(() =>
			useAgentChatStream({
				projectId: ref('p1'),
				agentId: ref('a1'),
				continueSessionId: threadId,
				budgetCards: true,
			}),
		)!;

		await hook.sendMessage('hi');
		await flushPromises();
		// The post-done history read for thread-1 is in flight but unresolved.
		expect(getTestChatMessagesMock).toHaveBeenCalledTimes(1);

		threadId.value = 'thread-2';
		await flushPromises();
		// The in-flight read holds the refresh queue; the switch queues another.
		expect(getTestChatMessagesMock).toHaveBeenCalledTimes(1);

		// The stale read for thread-1 resolves after the switch and is dropped.
		firstRefresh.resolve({ messages: [], openSuspensions: [] });
		await flushPromises();
		expect(getTestChatMessagesMock).toHaveBeenCalledTimes(2);

		secondRefresh.resolve({
			messages: [
				{
					id: 'user-2',
					role: 'user',
					content: [{ type: 'text', text: 'other' }],
					executionId: 'exec-2',
				},
			],
			openSuspensions: [],
		});
		await flushPromises();

		expect(hook.messages.value.map((message) => message.content)).toEqual(['other']);
		expect(hook.messages.value.some((message) => message.budgetNotices?.length)).toBe(false);

		// Back on thread-1, the stop card restores onto its own persisted turn.
		threadId.value = 'thread-1';
		await flushPromises();

		const assistant = hook.messages.value.find((message) => message.role === 'assistant');
		expect(assistant?.budgetNotices?.[0]?.code).toBe('budget.session');
	});

	it('keeps the budget stop card when a trailing push refresh follows the restore', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'assistant-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'partial' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		const restored = hook.messages.value.find((message) => message.role === 'assistant');
		expect(restored?.budgetNotices?.[0]?.code).toBe('budget.session');

		// The execution's terminal push can land right after the post-done
		// refresh. Nothing dismissed the card, so this refresh must keep it.
		for (const listener of [...pushListeners]) {
			listener({
				type: 'agentExecutionUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-1', executionId: 'exec-1' },
			});
		}
		await flushPromises();

		const after = hook.messages.value.find((message) => message.role === 'assistant');
		expect(after?.budgetNotices?.[0]?.code).toBe('budget.session');
	});

	it('does not restore a stop cleared while the first history read is still in flight', async () => {
		const firstRead = Promise.withResolvers<AgentChatMessagesResponse>();
		getTestChatMessagesMock.mockReturnValueOnce(firstRead.promise);
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		// The card is up; the post-done history read has not landed yet.
		expect(
			hook.messages.value.find((message) => message.role === 'assistant')?.budgetNotices?.[0]?.code,
		).toBe('budget.session');
		expect(getTestChatMessagesMock).toHaveBeenCalledTimes(1);

		// The cap increase succeeds while the read is pending: both copies go.
		hook.clearBudgetNotices(new Set(['budget.session']));
		expect(
			hook.messages.value.find((message) => message.role === 'assistant')?.budgetNotices,
		).toEqual([]);

		firstRead.resolve({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'assistant-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'partial' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		await flushPromises();

		const after = hook.messages.value.find((message) => message.role === 'assistant');
		expect(after?.budgetNotices).toBeUndefined();
	});

	it('keeps a buffered alert when only the session stop is cleared', async () => {
		const firstRead = Promise.withResolvers<AgentChatMessagesResponse>();
		getTestChatMessagesMock.mockReturnValueOnce(firstRead.promise);
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'budget-notice', code: 'budget.alert' },
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		// Both cards are up on the same turn.
		const live = hook.messages.value.find((message) => message.role === 'assistant');
		expect(live?.budgetNotices?.map((notice) => notice.code)).toEqual([
			'budget.alert',
			'budget.session',
		]);

		hook.clearBudgetNotices(new Set(['budget.session']));

		firstRead.resolve({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'assistant-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'partial' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		await flushPromises();

		const after = hook.messages.value.find((message) => message.role === 'assistant');
		expect(after?.budgetNotices?.map((notice) => notice.code)).toEqual(['budget.alert']);
	});

	it('attaches a budget stop card on a guardrail finish chunk', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.monthly' } },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		expect(hook.messages.value[1]?.budgetNotices?.[0]?.code).toBe('budget.monthly');
	});

	it('stores the budget owner on a child-sourced budget notice', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'budget-notice', code: 'budget.monthly', agentId: 'child-agent-1' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		expect(hook.messages.value[1]?.budgetNotices?.[0]).toMatchObject({
			code: 'budget.monthly',
			agentId: 'child-agent-1',
		});
	});

	it('keeps both owners of the same notice code and dedupes per owner', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'budget-notice', code: 'budget.monthly', agentId: 'child-agent-1' },
			{ type: 'budget-notice', code: 'budget.monthly', agentId: 'child-agent-2' },
			{ type: 'budget-notice', code: 'budget.monthly', agentId: 'child-agent-1' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		expect(hook.messages.value[1]?.budgetNotices?.map((notice) => notice.agentId)).toEqual([
			'child-agent-1',
			'child-agent-2',
		]);
	});

	it('keeps both owners of the same notice code across a history refresh', async () => {
		const firstRead = Promise.withResolvers<AgentChatMessagesResponse>();
		getTestChatMessagesMock.mockReturnValueOnce(firstRead.promise);
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{ type: 'budget-notice', code: 'budget.monthly', agentId: 'child-agent-1' },
			{ type: 'budget-notice', code: 'budget.monthly', agentId: 'child-agent-2' },
			{ type: 'finish', finishReason: 'stop' },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		firstRead.resolve({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'assistant-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'partial' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});
		await flushPromises();

		const after = hook.messages.value.find((message) => message.role === 'assistant');
		expect(after?.budgetNotices?.map((notice) => notice.agentId)).toEqual([
			'child-agent-1',
			'child-agent-2',
		]);
	});

	it('keeps the turn running when the budget alert arrives', async () => {
		let emitMore: (events: AgentSseEvent[]) => void = () => {};
		let closeStream: (events?: AgentSseEvent[]) => void = () => {};
		globalThis.fetch = vi.fn(async () => {
			const controlled = makeControllableSseResponse(
				[{ type: 'text-delta', id: 't-1', delta: 'still going' }],
				null,
			);
			emitMore = controlled.emit;
			closeStream = controlled.close;
			return controlled.response;
		}) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		const pending = hook.sendMessage('hi');
		await flushPromises();
		emitMore([{ type: 'budget-notice', code: 'budget.alert' }]);
		await flushPromises();

		expect(hook.isStreaming.value).toBe(true);
		expect(hook.messages.value[1]?.status).toBe('streaming');
		expect(hook.messages.value[1]?.budgetNotices?.[0]?.code).toBe('budget.alert');

		closeStream([{ type: 'done' }]);
		await pending;
		await flushPromises();
		expect(hook.isStreaming.value).toBe(false);
	});

	it('attaches a review-failed callout to the turn and dedupes the same failure', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{
				type: 'guardrail-notice',
				code: 'guardrail.keywords.g1',
				outcome: 'approval-failed',
				reason: 'no_trigger',
			},
			{
				type: 'guardrail-notice',
				code: 'guardrail.keywords.g1',
				outcome: 'approval-failed',
				reason: 'no_trigger',
			},
			{
				type: 'guardrail-notice',
				code: 'guardrail.keywords.g1',
				outcome: 'approval-failed',
				reason: 'workflow_unavailable',
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		expect(
			hook.messages.value[1]?.guardrailNotices?.map(({ code, reason }) => ({ code, reason })),
		).toEqual([
			{ code: 'guardrail.keywords.g1', reason: 'no_trigger' },
			{ code: 'guardrail.keywords.g1', reason: 'workflow_unavailable' },
		]);
	});

	it('attaches a review-failed callout to the tool-call message instead of minting a bubble', async () => {
		// `finish-step` clears the stream cursor before the tool runs, so the
		// notice arrives with no current message.
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'lookup', input: { query: 'a secret' } },
			{ type: 'finish-step' },
			{
				type: 'guardrail-notice',
				code: 'guardrail.keywords.g1',
				outcome: 'approval-failed',
				reason: 'no_trigger',
			},
			{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'lookup', output: { hit: true } },
			{ type: 'start-step' },
			{ type: 'text-delta', id: 't-1', delta: 'final answer' },
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		const assistants = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistants).toHaveLength(2);
		expect(assistants[0].toolCalls?.map((call) => call.toolCallId)).toEqual(['tc-1']);
		expect(assistants[0].guardrailNotices?.map((notice) => notice.reason)).toEqual(['no_trigger']);
		expect(assistants[1].content).toBe('final answer');
		expect(assistants[1].guardrailNotices).toBeUndefined();
	});

	it('ignores a review-failed notice off the preview surface', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{
				type: 'guardrail-notice',
				code: 'guardrail.keywords.g1',
				outcome: 'approval-failed',
				reason: 'no_trigger',
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hi');
		await flushPromises();

		expect(hook.messages.value[1]?.guardrailNotices).toBeUndefined();
	});

	it('keeps a review-failed callout across a history refresh', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-delta', id: 't-1', delta: 'partial' },
			{
				type: 'guardrail-notice',
				code: 'guardrail.keywords.g1',
				outcome: 'approval-failed',
				reason: 'review_disabled',
			},
			{ type: 'finish', finishReason: 'stop' },
			{ type: 'done', executionId: 'exec-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;
		getTestChatMessagesMock.mockResolvedValueOnce({
			messages: [
				{
					id: 'user-1',
					role: 'user',
					content: [{ type: 'text', text: 'hi' }],
					executionId: 'exec-1',
				},
				{
					id: 'assistant-1',
					role: 'assistant',
					content: [{ type: 'text', text: 'partial' }],
					executionId: 'exec-1',
				},
			],
			openSuspensions: [],
		});

		const hook = buildHook(undefined, { budgetCards: true });
		await hook.sendMessage('hi');
		await flushPromises();

		const after = hook.messages.value.find((message) => message.role === 'assistant');
		expect(after?.id).toBe('assistant-1');
		expect(after?.guardrailNotices?.map((notice) => notice.reason)).toEqual(['review_disabled']);
	});

	it('collects streamed reasoning as a timed segment', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'reasoning-start', id: 'reasoning-1' },
			{ type: 'reasoning-delta', id: 'reasoning-1', delta: 'Check the inputs. ' },
			{ type: 'reasoning-delta', id: 'reasoning-1', delta: 'Then answer.' },
			{ type: 'reasoning-end', id: 'reasoning-1' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('think about this');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value[1];
		expect(assistant.thinkingSegments).toEqual([
			{
				id: 'reasoning-1',
				content: 'Check the inputs. Then answer.',
				startTime: expect.any(Number),
				endTime: expect.any(Number),
			},
		]);
	});

	it('preserves active messages and tool calls when the stream closes prematurely', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				input: { query: 'n8n' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				startTime: 1_000,
			},
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('look this up');
		await flushPromises();
		await nextTick();

		const assistantMessages = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistantMessages).toHaveLength(1);
		expect(assistantMessages[0].status).toBe('streaming');
		expect(assistantMessages[0].toolCalls?.[0].state).toBe('running');
		expect(hook.isStreaming.value).toBe(true);
		expect(getTestChatMessagesMock).toHaveBeenCalled();
	});

	it('preserves active messages and tool calls when reading the stream throws', async () => {
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				input: { query: 'n8n' },
			},
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				startTime: 1_000,
			},
		];
		globalThis.fetch = vi.fn(async () => makeInterruptedSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('look this up');
		await flushPromises();
		await nextTick();

		const assistantMessages = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistantMessages).toHaveLength(1);
		expect(assistantMessages[0].status).toBe('streaming');
		expect(assistantMessages[0].toolCalls?.[0].state).toBe('running');
		expect(hook.isStreaming.value).toBe(true);
		expect(getTestChatMessagesMock).toHaveBeenCalled();
	});

	it('preserves partial reasoning when the stream closes prematurely', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'reasoning-start', id: 'r-1' },
			{ type: 'reasoning-delta', id: 'r-1', delta: 'Checking the workflow' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('inspect this');
		await flushPromises();
		await nextTick();

		const assistantMessages = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistantMessages).toHaveLength(1);
		expect(assistantMessages[0]).toMatchObject({
			thinking: 'Checking the workflow',
			thinkingSegments: [
				expect.objectContaining({
					id: 'r-1',
					content: 'Checking the workflow',
					startTime: expect.any(Number),
				}),
			],
			status: 'streaming',
		});
		expect(hook.isStreaming.value).toBe(true);
	});

	it('opens a fresh ChatMessage after finish-step / start-step iteration boundary', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'text-delta', id: 't-1', delta: 'first turn' },
			{
				type: 'tool-call',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				input: { q: 'x' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-result',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				output: { hit: true },
			},
			{ type: 'start-step' },
			{ type: 'text-delta', id: 't-2', delta: 'second turn' },
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hello');
		await flushPromises();
		await nextTick();

		// 1 user + 2 assistant ChatMessages (one per start-step / finish-step pair)
		expect(hook.messages.value).toHaveLength(3);
		const first = hook.messages.value[1];
		const second = hook.messages.value[2];
		expect(first.content).toBe('first turn');
		expect(first.toolCalls?.[0].toolCallId).toBe('tc-1');
		expect(first.toolCalls?.[0].state).toBe('done');
		expect(first.toolCalls?.[0].output).toEqual({ hit: true });
		expect(second.content).toBe('second turn');
	});

	it('attaches tool-call-suspended to the existing ToolCall after a closed iteration (no duplicate)', async () => {
		// Real BE event order for a suspended interactive tool: the tool-call
		// is streamed inside one LLM iteration that closes with `finish-step`,
		// then `tool-execution-start` fires from the runtime event bus, and
		// finally `tool-call-suspended` arrives — by which time the cursor has
		// been cleared. The suspended event must update the existing ToolCall
		// in place, not push a duplicate into a freshly-minted ChatMessage.
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-input-start', toolCallId: 'tc-1', toolName: 'calculator' },
			{
				type: 'tool-call',
				toolCallId: 'tc-1',
				toolName: 'calculator',
				input: { input: '2 + 2' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-1',
				toolName: 'calculator',
				startTime: 1_000,
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-1',
					runId: 'run-9',
					toolName: 'calculator',
					input: { type: 'approval', toolName: 'calculator', args: { input: '2 + 2' } },
				},
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('build me an agent');
		await flushPromises();
		await nextTick();

		// 1 user + exactly 1 assistant ChatMessage — no duplicate spawned by
		// the post-finish-step suspension event.
		expect(hook.messages.value).toHaveLength(2);
		const assistant = hook.messages.value[1];
		expect(assistant.toolCalls).toHaveLength(1);
		expect(assistant.toolCalls?.[0].toolCallId).toBe('tc-1');
		expect(assistant.toolCalls?.[0].state).toBe('suspended');
		expect(assistant.interactive?.runId).toBe('run-9');
		expect(assistant.status).toBe('awaitingUser');
	});

	it('shows the tool that a tool catalog call_tool call runs', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-input-start', toolCallId: 'tc-1', toolName: 'call_tool' },
			{
				type: 'tool-call',
				toolCallId: 'tc-1',
				toolName: 'call_tool',
				input: { tool: 'list_workflows', arguments: { limit: 5 } },
			},
			{ type: 'tool-result', toolCallId: 'tc-1', toolName: 'call_tool', output: { workflows: [] } },
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('list my workflows');
		await flushPromises();
		await nextTick();

		const toolCall = hook.messages.value[1].toolCalls?.[0];
		expect(toolCall?.tool).toBe('list_workflows');
		expect(toolCall?.input).toEqual({ limit: 5 });
		expect(toolCall?.output).toEqual({ workflows: [] });
	});

	it('names the tool of a call_tool call from its streamed input, before the full input', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-input-start', toolCallId: 'tc-1', toolName: 'call_tool' },
			{ type: 'tool-input-delta', toolCallId: 'tc-1', delta: '{"tool": "search_' },
			{ type: 'tool-input-delta', toolCallId: 'tc-1', delta: 'nodes", "arguments": {"que' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('find the gmail node');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].tool).toBe('search_nodes');
	});

	it('starts the tool name of a call_tool call again in a new stream', async () => {
		const interrupted: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-input-start', toolCallId: 'tc-1', toolName: 'call_tool' },
			{ type: 'tool-input-delta', toolCallId: 'tc-1', delta: '{"tool": "sear' },
		];
		const next: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-input-start', toolCallId: 'tc-1', toolName: 'call_tool' },
			{ type: 'tool-input-delta', toolCallId: 'tc-1', delta: '{"tool": "list_workflows", ' },
		];
		globalThis.fetch = vi
			.fn()
			.mockResolvedValueOnce(makeSseResponse(interrupted))
			.mockResolvedValueOnce(makeSseResponse(next)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('find the gmail node');
		await flushPromises();
		await hook.sendMessage('list my workflows');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value.at(-1)?.toolCalls?.[0].tool).toBe('list_workflows');
	});

	it('keeps call_tool when the streamed input does not start with the tool name', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-input-start', toolCallId: 'tc-1', toolName: 'call_tool' },
			{
				type: 'tool-input-delta',
				toolCallId: 'tc-1',
				delta: '{"arguments": {"tool": "fake"}, "tool": "search_',
			},
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('find the gmail node');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].tool).toBe('call_tool');
	});

	// -----------------------------------------------------------------------
	// Error event handling
	// -----------------------------------------------------------------------

	it('pushes a new error bubble for non-misconfigured errors', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'error', message: 'Tool execution failed', errorCode: 'tool_error' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		// 1 user message + 1 error bubble
		expect(hook.messages.value).toHaveLength(2);
		const errMsg = hook.messages.value[1];
		expect(errMsg.role).toBe('assistant');
		expect(errMsg.status).toBe('error');
		expect(errMsg.content).toBe('Tool execution failed');
	});

	it('collects non-fatal warning events without aborting the run', async () => {
		const events: AgentSseEvent[] = [
			{
				type: 'warning',
				message: 'fetch failed',
				code: 'mcp_connection_failed',
				source: 'mcp',
				server: 'dead',
			},
			{ type: 'text-delta', id: 't-1', delta: 'hello' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		expect(hook.warnings.value).toEqual([
			{ message: 'fetch failed', code: 'mcp_connection_failed', server: 'dead' },
		]);
		// The run still produced its assistant text — warnings are non-fatal.
		expect(hook.messages.value[1].content).toBe('hello');
	});

	it('keeps host events on the streaming turn in arrival order', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'host-event', name: 'test.prepared', payload: { step: 1 } },
			{ type: 'text-delta', id: 't-1', delta: 'hello' },
			{ type: 'host-event', name: 'test.unknown', payload: null },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value).toHaveLength(2);
		const assistant = hook.messages.value[1];
		expect(assistant.content).toBe('hello');
		expect(assistant.hostEvents?.map(({ name, payload }) => ({ name, payload }))).toEqual([
			{ name: 'test.prepared', payload: { step: 1 } },
			{ name: 'test.unknown', payload: null },
		]);
	});

	it('replaces a keyed host event in its position and appends unkeyed ones', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'host-event', name: 'test.progress', key: 'build', payload: { done: 0 } },
			{ type: 'host-event', name: 'test.notice', payload: 1 },
			{ type: 'host-event', name: 'test.progress', key: 'other', payload: { done: 0 } },
			{ type: 'host-event', name: 'test.progress', key: 'build', payload: { done: 1 } },
			{ type: 'host-event', name: 'test.notice', payload: 2 },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		const hostEvents = hook.messages.value[1].hostEvents ?? [];
		expect(hostEvents.map(({ name, key, payload }) => ({ name, key, payload }))).toEqual([
			{ name: 'test.progress', key: 'build', payload: { done: 1 } },
			{ name: 'test.notice', key: undefined, payload: 1 },
			{ name: 'test.progress', key: 'other', payload: { done: 0 } },
			{ name: 'test.notice', key: undefined, payload: 2 },
		]);
	});

	it('replaces a keyed host event from an earlier step of the turn', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'host-event', name: 'test.progress', key: 'build', payload: { done: 0 } },
			{ type: 'text-delta', id: 't-1', delta: 'Step one' },
			{ type: 'finish-step' },
			{ type: 'start-step' },
			{ type: 'text-delta', id: 't-2', delta: 'Step two' },
			{ type: 'host-event', name: 'test.progress', key: 'build', payload: { done: 1 } },
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistant.map(({ content }) => content)).toEqual(['Step one', 'Step two']);
		expect(assistant[0].hostEvents).toEqual([
			expect.objectContaining({ name: 'test.progress', key: 'build', payload: { done: 1 } }),
		]);
		expect(assistant[1].hostEvents).toBeUndefined();
	});

	it('keeps host events sent before the first step on the message of that step', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'host-event', name: 'test.prepared', key: 'turn', payload: { step: 0 } },
			{ type: 'start-step' },
			{ type: 'reasoning-start', id: 'r-1' },
			{ type: 'reasoning-delta', id: 'r-1', delta: 'Plan the reply.' },
			{ type: 'reasoning-end', id: 'r-1' },
			{ type: 'text-delta', id: 't-1', delta: 'hello' },
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistant).toHaveLength(1);
		expect(assistant[0].content).toBe('hello');
		expect(assistant[0].thinkingSegments).toEqual([
			expect.objectContaining({ content: 'Plan the reply.' }),
		]);
		expect(assistant[0].hostEvents).toEqual([
			expect.objectContaining({ name: 'test.prepared', payload: { step: 0 } }),
		]);
	});

	it('starts a new message at the next step after a message with step output', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'host-event', name: 'test.prepared', payload: { step: 0 } },
			{ type: 'start-step' },
			{ type: 'text-delta', id: 't-1', delta: 'Step one' },
			{ type: 'finish-step' },
			{ type: 'start-step' },
			{ type: 'text-delta', id: 't-2', delta: 'Step two' },
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistant.map(({ content }) => content)).toEqual(['Step one', 'Step two']);
		expect(assistant[0].hostEvents).toHaveLength(1);
		expect(assistant[1].hostEvents).toBeUndefined();
	});

	it('keeps a message with only host events when the turn reports an error', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'host-event', name: 'test.notice', payload: 1 },
			{ type: 'error', message: 'boom' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value.flatMap((message) => message.hostEvents ?? [])).toEqual([
			expect.objectContaining({ name: 'test.notice', payload: 1 }),
		]);
	});

	it('clears prior warnings on the next send', async () => {
		const withWarning: AgentSseEvent[] = [
			{ type: 'warning', message: 'boom', source: 'mcp', server: 'dead' },
			{ type: 'done' },
		];
		const withoutWarning: AgentSseEvent[] = [{ type: 'done' }];
		globalThis.fetch = vi.fn(async () => makeSseResponse(withWarning)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();
		expect(hook.warnings.value).toHaveLength(1);

		globalThis.fetch = vi.fn(async () => makeSseResponse(withoutWarning)) as typeof fetch;
		await hook.sendMessage('run again');
		await flushPromises();
		await nextTick();
		expect(hook.warnings.value).toHaveLength(0);
	});

	it('dismissWarning removes a single warning by index', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'warning', message: 'a', source: 'mcp', server: 's1' },
			{ type: 'warning', message: 'b', source: 'mcp', server: 's2' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();
		expect(hook.warnings.value).toHaveLength(2);

		hook.dismissWarning(0);
		expect(hook.warnings.value.map((w) => w.server)).toEqual(['s2']);
	});

	it('keeps a dismissed warning hidden until a new chat composable is created', async () => {
		const events: AgentSseEvent[] = [
			{
				type: 'warning',
				message: 'Invalid access token',
				code: 'mcp_connection_failed',
				source: 'mcp',
				server: 'Linear',
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		hook.dismissWarning(0);

		await hook.sendMessage('run again');
		await flushPromises();

		expect(hook.warnings.value).toHaveLength(0);

		const refreshedHook = buildHook();
		await refreshedHook.sendMessage('run');

		expect(refreshedHook.warnings.value).toEqual([
			{
				message: 'Invalid access token',
				code: 'mcp_connection_failed',
				server: 'Linear',
			},
		]);
	});

	it('still shows a different warning after another warning is dismissed', async () => {
		const firstEvents: AgentSseEvent[] = [
			{ type: 'warning', message: 'Invalid access token', source: 'mcp', server: 'Linear' },
			{ type: 'done' },
		];
		const secondEvents: AgentSseEvent[] = [
			{ type: 'warning', message: 'Connection timed out', source: 'mcp', server: 'Linear' },
			{ type: 'done' },
		];
		globalThis.fetch = vi
			.fn()
			.mockResolvedValueOnce(makeSseResponse(firstEvents))
			.mockResolvedValueOnce(makeSseResponse(secondEvents)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		hook.dismissWarning(0);

		await hook.sendMessage('run again');
		await flushPromises();

		expect(hook.warnings.value).toEqual([{ message: 'Connection timed out', server: 'Linear' }]);
	});

	it('sets fatalError (not a message bubble) for agent_misconfigured errors', async () => {
		const events: AgentSseEvent[] = [
			{
				type: 'error',
				message: 'Model is not configured',
				errorCode: 'agent_misconfigured',
				missing: ['model'],
			},
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		// Only user message — no inline error bubble
		expect(hook.messages.value).toHaveLength(1);
		expect(hook.fatalError.value).toEqual({
			message: 'Model is not configured',
			missing: ['model'],
		});
	});

	it('calls onAgentUnavailable (not fatalError, not a message bubble) for agent_unavailable errors', async () => {
		const events: AgentSseEvent[] = [
			{
				type: 'error',
				message: 'This agent is not available in n8n Chat',
				errorCode: 'agent_unavailable',
			},
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;
		const onAgentUnavailable = vi.fn();

		const hook = buildHook(undefined, { onAgentUnavailable });
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		// Only user message — no inline error bubble
		expect(hook.messages.value).toHaveLength(1);
		expect(onAgentUnavailable).toHaveBeenCalledOnce();
		expect(showQueueErrorMock).not.toHaveBeenCalled();
		expect(hook.fatalError.value).toBeNull();
	});

	it.each(['main_busy', 'queue_full', 'low_memory'] as const)(
		'sets serverBusy (not a toast, not a message bubble) for %s errors',
		async (errorCode) => {
			vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
			const events: AgentSseEvent[] = [
				{ type: 'error', message: 'n8n is busy', errorCode, retryAfterSeconds: 15 },
			];
			// n8n rejects the message before it accepts it.
			globalThis.fetch = vi.fn(async () => makeSseResponse(events, false)) as typeof fetch;

			const hook = buildHook();
			// The send ends as busy, so that a host keeps the text for a new try.
			await expect(hook.sendMessage('run')).resolves.toBe('busy');
			await flushPromises();
			await nextTick();

			expect(hook.messages.value.some((m) => m.status === 'error')).toBe(false);
			expect(showQueueErrorMock).not.toHaveBeenCalled();
			expect(hook.serverBusy.value).toEqual({
				code: errorCode,
				draftKept: true,
				retryAt: 1_000_000 + 15_000,
			});

			hook.dismissServerBusy();
			expect(hook.serverBusy.value).toBeNull();
		},
	);

	it('does not say that the text is in the composer when a host sent it', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'error', message: 'n8n is busy', errorCode: 'main_busy', retryAfterSeconds: 5 },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events, false)) as typeof fetch;

		const hook = buildHook();
		await expect(
			hook.sendMessage('run', undefined, undefined, undefined, undefined, false),
		).resolves.toBe('busy');
		await flushPromises();

		expect(hook.serverBusy.value).toMatchObject({ code: 'main_busy', draftKept: false });
	});

	it('marks a busy rejection after acceptance as not keeping the draft', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'error', message: 'n8n is busy', errorCode: 'main_busy', retryAfterSeconds: 5 },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		await nextTick();

		expect(hook.serverBusy.value).toMatchObject({ code: 'main_busy', draftKept: false });
	});

	it('clears the busy notice when n8n accepts a new try without a live stream', async () => {
		const fetchMock = vi.fn(async () =>
			makeSseResponse(
				[{ type: 'error', message: 'n8n is busy', errorCode: 'main_busy', retryAfterSeconds: 5 }],
				false,
			),
		);
		globalThis.fetch = fetchMock as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('run');
		await flushPromises();
		expect(hook.serverBusy.value).not.toBeNull();

		// n8n accepts the message, but has no room for a live stream.
		fetchMock.mockImplementationOnce(async () =>
			makeSseResponse([{ type: 'message-queued', queueId: 'q1', sessionId: 'thread-1' }], false),
		);
		await hook.sendMessage('run');
		await flushPromises();

		expect(hook.serverBusy.value).toBeNull();
	});

	it('clears the busy notice when the chat changes to another session', async () => {
		globalThis.fetch = vi.fn(async () =>
			makeSseResponse(
				[{ type: 'error', message: 'n8n is busy', errorCode: 'main_busy', retryAfterSeconds: 5 }],
				false,
			),
		) as typeof fetch;
		const agentId = ref('a1');
		const scope = effectScope();
		hookScopes.push(scope);
		const hook = scope.run(() => useAgentChatStream({ projectId: ref('p1'), agentId }))!;
		await hook.sendMessage('run');
		await flushPromises();
		expect(hook.serverBusy.value).not.toBeNull();

		agentId.value = 'a2';
		await nextTick();

		expect(hook.serverBusy.value).toBeNull();
	});

	it('drops empty orphan minted bubbles when any error arrives', async () => {
		const events: AgentSseEvent[] = [
			// start-step mints a ChatMessage but no text/tool follows — it stays empty
			{ type: 'start-step' },
			{ type: 'error', message: 'Stream died', errorCode: 'stream_error' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hello');
		await flushPromises();
		await nextTick();

		// user message + 1 error bubble (the orphan empty one must be gone)
		const assistantMsgs = hook.messages.value.filter((m) => m.role === 'assistant');
		expect(assistantMsgs).toHaveLength(1);
		expect(assistantMsgs[0].status).toBe('error');
		expect(assistantMsgs[0].content).toBe('Stream died');
	});

	it('keeps minted bubbles that have content when an error arrives', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'text-delta', id: 't-1', delta: 'partial answer' },
			{ type: 'finish-step' },
			{ type: 'error', message: 'Downstream failure', errorCode: 'runtime_error' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('tell me');
		await flushPromises();
		await nextTick();

		// user + bubble with 'partial answer' (preserved) + error bubble
		const assistantMsgs = hook.messages.value.filter((m) => m.role === 'assistant');
		expect(assistantMsgs).toHaveLength(2);
		expect(assistantMsgs[0].content).toBe('partial answer');
		expect(assistantMsgs[0].errorNotice).toBeUndefined();
		expect(assistantMsgs[1]).toMatchObject({ status: 'error', errorNotice: true });
	});

	it('keeps partial reasoning when an error arrives', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'reasoning-start', id: 'reasoning-1' },
			{ type: 'reasoning-delta', id: 'reasoning-1', delta: 'Partial analysis' },
			{ type: 'error', message: 'Downstream failure', errorCode: 'runtime_error' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('tell me');
		await flushPromises();
		await nextTick();

		const assistantMsgs = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistantMsgs).toHaveLength(2);
		expect(assistantMsgs[0].thinkingSegments?.[0]).toEqual(
			expect.objectContaining({
				id: 'reasoning-1',
				content: 'Partial analysis',
				endTime: expect.any(Number),
			}),
		);
		expect(assistantMsgs[1].status).toBe('error');
	});

	it('keeps minted bubbles that have tool calls when an error arrives', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'lookup', input: {} },
			{ type: 'finish-step' },
			{ type: 'error', message: 'Crashed after tool call', errorCode: 'runtime_error' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('search');
		await flushPromises();
		await nextTick();

		// user + bubble with tool call (preserved) + error bubble
		const assistantMsgs = hook.messages.value.filter((m) => m.role === 'assistant');
		expect(assistantMsgs).toHaveLength(2);
		expect(assistantMsgs[0].toolCalls).toHaveLength(1);
		expect(assistantMsgs[1].status).toBe('error');
	});

	it('marks in-flight messages and tool calls as failed when an error event arrives', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'lookup', input: {} },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				startTime: 1_000,
			},
			{ type: 'error', message: 'Tool failed', errorCode: 'runtime_error' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('search');
		await flushPromises();
		await nextTick();

		const assistantMsgs = hook.messages.value.filter((message) => message.role === 'assistant');
		expect(assistantMsgs[0].status).toBe('error');
		expect(assistantMsgs[0].toolCalls?.[0].state).toBe('error');
		expect(assistantMsgs[1]).toMatchObject({ content: 'Tool failed', status: 'error' });
	});

	it('retires a suspended interaction when its run emits an error', async () => {
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'tc-approval',
				toolName: 'calculator',
				input: { input: '2 + 2' },
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-approval',
					runId: 'run-approval',
					toolName: 'calculator',
					input: {
						type: 'approval',
						toolName: 'calculator',
						args: { input: '2 + 2' },
					},
				},
			},
			{ type: 'error', message: 'Run failed', errorCode: 'runtime_error' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('calculate 2 + 2');
		await flushPromises();

		const assistant = hook.messages.value[1];
		expect(assistant.status).toBe('error');
		expect(assistant.toolCalls?.[0].state).toBe('error');
		expect(assistant.interactive).toBeUndefined();
	});

	it('flips a ToolCall from pending → running on tool-execution-start, then to done on tool-result', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-9',
				toolName: 'compute',
				input: {},
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-9',
				toolName: 'compute',
				startTime: 1_000,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-9',
				toolName: 'compute',
				output: 42,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('do thing');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value[1];
		expect(assistant.toolCalls?.[0].state).toBe('done');
		expect(assistant.toolCalls?.[0].output).toBe(42);
	});

	it.each(['chat', 'n8n-chat'] as const)(
		'shows the files of a respond on the assistant message in the %s channel',
		async (channel) => {
			const file = {
				fileId: 'att-1',
				fileName: 'report.pdf',
				mimeType: 'application/pdf',
				sizeBytes: 2048,
			};
			const events: AgentSseEvent[] = [
				{ type: 'start-step' },
				{
					type: 'tool-call',
					toolCallId: 'tc-files',
					toolName: 'chat_action',
					input: { action: 'respond', input: { message: { text: 'Report' }, fileIds: ['att-1'] } },
				},
				{ type: 'finish-step' },
				{
					type: 'tool-result',
					toolCallId: 'tc-files',
					toolName: 'chat_action',
					output: { ok: true, files: [file] },
				},
				{ type: 'done' },
			];
			globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

			const hook = buildHook(undefined, { channel: ref(channel) });
			await hook.sendMessage('send the report');
			await flushPromises();
			await nextTick();

			expect(hook.messages.value[1].attachments).toEqual([file]);
		},
	);

	describe('files with a card', () => {
		const file = {
			fileId: 'att-1',
			fileName: 'report.pdf',
			mimeType: 'application/pdf',
			sizeBytes: 2048,
		};
		const cardCall = (components: unknown[]): AgentSseEvent => ({
			type: 'tool-call',
			toolCallId: 'tc-card',
			toolName: N8N_CHAT_ACTION_TOOL_NAME,
			input: {
				action: 'respond',
				input: { message: { card: { components } }, fileIds: ['att-1'] },
			},
		});

		it.each(['chat', 'n8n-chat'] as const)(
			'shows the files of a static card in the %s channel',
			async (channel) => {
				globalThis.fetch = vi.fn(async () =>
					makeSseResponse([
						cardCall([{ type: 'section', text: 'The report' }]),
						{
							type: 'tool-result',
							toolCallId: 'tc-card',
							toolName: N8N_CHAT_ACTION_TOOL_NAME,
							output: { ok: true, files: [file], messageContext: {} },
						},
						{ type: 'done' },
					]),
				) as typeof fetch;

				const hook = buildHook(undefined, { channel: ref(channel) });
				await hook.sendMessage('send the report');
				await flushPromises();

				expect(hook.messages.value[1].attachments).toEqual([file]);
			},
		);

		it.each(['chat', 'n8n-chat'] as const)(
			'keeps the files of an interactive card while suspended and after the answer in the %s channel',
			async (channel) => {
				globalThis.fetch = vi
					.fn()
					.mockResolvedValueOnce(
						makeSseResponse([
							cardCall([{ type: 'button', label: 'Approve', value: 'approve' }]),
							{
								type: 'tool-call-suspended',
								payload: {
									toolCallId: 'tc-card',
									runId: 'run-card',
									toolName: N8N_CHAT_ACTION_TOOL_NAME,
									input: { type: 'integration_action', action: 'respond', files: [file] },
								},
							},
						]),
					)
					.mockResolvedValueOnce(
						makeSseResponse([
							{
								type: 'tool-result',
								toolCallId: 'tc-card',
								toolName: N8N_CHAT_ACTION_TOOL_NAME,
								output: { value: 'approve' },
							},
							{ type: 'text-delta', id: 't1', delta: 'Approved.' },
							{ type: 'done' },
						]),
					) as unknown as typeof fetch;

				const hook = buildHook(undefined, { channel: ref(channel) });
				await hook.sendMessage('send the report for approval');
				await flushPromises();

				const card = hook.messages.value[1];
				expect(card.status).toBe('awaitingUser');
				expect(card.attachments).toEqual([file]);

				await hook.resume({
					runId: 'run-card',
					toolCallId: 'tc-card',
					resumeData: { value: 'approve' },
				});
				await flushPromises();

				const cardAfterAnswer = hook.messages.value.find(({ id }) => id === card.id);
				expect(cardAfterAnswer?.toolCalls?.[0].state).toBe('done');
				expect(cardAfterAnswer?.attachments).toEqual([file]);
				expect(hook.messages.value.flatMap(({ attachments }) => attachments ?? [])).toEqual([file]);
			},
		);
	});

	it('marks cancellation tool results as cancelled instead of done', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-cancel',
				toolName: 'delete_file',
				input: { path: '/tmp/a.txt' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-result',
				toolCallId: 'tc-cancel',
				toolName: 'delete_file',
				output: 'The tool call was cancelled',
				canceled: true,
			} as AgentSseEvent,
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('delete file');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value[1];
		expect(assistant.toolCalls?.[0].state).toBe('cancelled');
		expect(assistant.toolCalls?.[0].output).toBe('The tool call was cancelled');
		expect(assistant.toolCalls?.[0].canceled).toBe(true);
	});

	it('flips a ToolCall to done on tool-execution-end before the batched tool-result arrives', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-11',
				toolName: 'delegate_subagent',
				input: { subAgentId: 'inline' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-11',
				toolName: 'delegate_subagent',
				startTime: 1_000,
			},
			{
				type: 'tool-execution-end',
				toolCallId: 'tc-11',
				toolName: 'delegate_subagent',
				isError: false,
				endTime: 1_500,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('do thing');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value[1];
		expect(assistant.toolCalls?.[0].state).toBe('done');
	});

	it('renders a failed delegate_subagent result as an error step even though the call resolves', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-d1',
				toolName: 'delegate_subagent',
				input: { subAgentId: 'inline', taskName: 'research' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-result',
				toolCallId: 'tc-d1',
				toolName: 'delegate_subagent',
				output: { status: 'failed', answer: '', error: 'child failed' },
				isError: false,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].state).toBe('error');
	});

	// The event order that the runtime streams for an input that fails the tool schema.
	const rejectedInputEvents = (toolCallId: string): AgentSseEvent[] => [
		{ type: 'tool-input-start', toolCallId, toolName: 'search_text' },
		{
			type: 'tool-result',
			toolCallId,
			toolName: 'search_text',
			output: { name: 'AI_InvalidToolInputError', toolName: 'search_text' },
			isError: true,
		},
		{
			type: 'tool-result',
			toolCallId,
			toolName: 'search_text',
			output:
				'AI_InvalidToolInputError: Invalid input for tool search_text: AI_TypeValidationError: Type validation failed',
			isError: true,
		},
		{
			type: 'tool-execution-end',
			toolCallId,
			toolName: 'search_text',
			isError: true,
			endTime: 1_000,
		},
	];

	it('shows rejected tool input as a failed attempt when a retry of the tool succeeds', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			...rejectedInputEvents('tc-bad'),
			{ type: 'finish-step' },
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-retry',
				toolName: 'search_text',
				input: { pattern: 'adoption', context_lines: 3 },
			},
			{ type: 'tool-result', toolCallId: 'tc-retry', toolName: 'search_text', output: {} },
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		const toolCalls = hook.messages.value.flatMap((message) => message.toolCalls ?? []);
		expect(toolCalls.map(({ state, inputRejected }) => ({ state, inputRejected }))).toEqual([
			{ state: 'done', inputRejected: true },
			{ state: 'done', inputRejected: undefined },
		]);
	});

	it('shows rejected tool input as an error when the turn ends without a successful retry', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			...rejectedInputEvents('tc-bad'),
			{ type: 'finish-step' },
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0]).toMatchObject({
			state: 'error',
			inputRejected: true,
		});
	});

	it('keeps rejected tool input quiet while the run waits for an approval, and settles it after the resume', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				makeSseResponse([
					{ type: 'start-step' },
					...rejectedInputEvents('tc-bad'),
					{
						type: 'tool-call',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-approval',
							runId: 'run-approval',
							toolName: 'calculator',
							input: { type: 'approval', toolName: 'calculator', args: { input: '2 + 2' } },
						},
					},
					{ type: 'done', executionId: 'exec-1' },
				]),
			)
			.mockResolvedValueOnce(
				makeSseResponse([
					{
						type: 'tool-call',
						toolCallId: 'tc-retry',
						toolName: 'search_text',
						input: { pattern: 'adoption' },
					},
					{ type: 'tool-result', toolCallId: 'tc-retry', toolName: 'search_text', output: {} },
					{
						type: 'tool-result',
						toolCallId: 'tc-approval',
						toolName: 'calculator',
						output: { result: 4 },
					},
					{ type: 'done', executionId: 'exec-1' },
				]),
			);
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		const rejected = () =>
			hook.messages.value
				.flatMap((message) => message.toolCalls ?? [])
				.find((c) => c.inputRejected);
		expect(rejected()?.state).toBe('done');

		await hook.resume({
			runId: 'run-approval',
			toolCallId: 'tc-approval',
			resumeData: { approved: true },
		});

		expect(rejected()?.state).toBe('done');
	});

	it('shows rejected tool input as an error when the stream fails while a call waits', async () => {
		globalThis.fetch = vi.fn(async () =>
			makeSseResponse([
				{ type: 'start-step' },
				...rejectedInputEvents('tc-bad'),
				{
					type: 'tool-call',
					toolCallId: 'tc-approval',
					toolName: 'calculator',
					input: { input: '2 + 2' },
				},
				{
					type: 'tool-call-suspended',
					payload: {
						toolCallId: 'tc-approval',
						runId: 'run-approval',
						toolName: 'calculator',
						input: { type: 'approval', toolName: 'calculator', args: { input: '2 + 2' } },
					},
				},
				{ type: 'error', message: 'Model failed' },
			]),
		) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		const rejected = hook.messages.value
			.flatMap((message) => message.toolCalls ?? [])
			.find((call) => call.inputRejected);
		expect(rejected?.state).toBe('error');
	});

	it('keeps a tool failure that is not an input rejection as an error', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{ type: 'tool-call', toolCallId: 'tc-fail', toolName: 'search_text', input: {} },
			{ type: 'finish-step' },
			{
				type: 'tool-result',
				toolCallId: 'tc-fail',
				toolName: 'search_text',
				output: 'Error: Sandbox is not available',
				isError: true,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		const [toolCall] = hook.messages.value[1].toolCalls ?? [];
		expect(toolCall.state).toBe('error');
		expect(toolCall.inputRejected).toBeUndefined();
	});

	it('renders a policy-refused tool result as an error step even though the call resolves', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-refused',
				toolName: 'http_request',
				input: { url: 'https://example.com' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-result',
				toolCallId: 'tc-refused',
				toolName: 'http_request',
				output: {
					isPolicyRefusal: true,
					message: 'Blocked by policy',
					violations: [
						{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Not allowed' },
					],
					instruction: 'Ask the user to pick another tool.',
				},
				isError: false,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].state).toBe('error');
	});

	it('renders a completed delegate_subagent result as a done step', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-d2',
				toolName: 'delegate_subagent',
				input: { subAgentId: 'inline' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-result',
				toolCallId: 'tc-d2',
				toolName: 'delegate_subagent',
				output: { status: 'completed', answer: 'all good' },
				isError: false,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].state).toBe('done');
	});

	it('stores the server-stamped startTime/endTime verbatim (no client clock)', async () => {
		// The FE must not compute timing itself — it stores the backend-measured
		// timestamps off the lifecycle events so the live duration equals the
		// persisted/reloaded one exactly.
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-12',
				toolName: 'delegate_subagent',
				input: { subAgentId: 'inline' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-12',
				toolName: 'delegate_subagent',
				startTime: 1_000,
			},
			{
				type: 'tool-execution-end',
				toolCallId: 'tc-12',
				toolName: 'delegate_subagent',
				isError: false,
				endTime: 1_014,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('do thing');
		await flushPromises();
		await nextTick();

		const tc = hook.messages.value[1].toolCalls?.[0];
		expect(tc?.startTime).toBe(1_000);
		expect(tc?.endTime).toBe(1_014);
	});

	it('preserves tool input and stores the suspend payload for integration actions', async () => {
		const cardInput = {
			action: 'respond',
			input: { message: { card: { components: [{ type: 'button', value: 'yes' }] } } },
		};
		const sidecar = {
			type: 'integration_action',
			action: 'respond',
			integrationConnectionId: 'n8n_chat',
			messageContext: null,
		};
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'tc-1',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				input: cardInput,
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-1',
					runId: 'run-1',
					toolName: N8N_CHAT_ACTION_TOOL_NAME,
					input: sidecar,
				},
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hello');
		await flushPromises();
		await nextTick();

		const msg = hook.messages.value.at(-1)!;
		const tc = msg.toolCalls!.find((t) => t.toolCallId === 'tc-1')!;
		expect(tc.input).toEqual(cardInput); // NOT clobbered by the sidecar
		expect(tc.suspendPayload).toEqual(sidecar);
		expect(tc.state).toBe('suspended');
		expect(msg.interactive?.toolName).toBe(N8N_CHAT_ACTION_TOOL_NAME);
		expect(msg.interactive?.runId).toBe('run-1');
		expect(msg.status).toBe('awaitingUser');
	});

	it('renders a resolved display-only n8n_chat card when its tool result arrives', async () => {
		// Display-only cards (no interactive components) never suspend — the
		// card must still attach to the message when the tool resolves.
		const cardInput = {
			action: 'respond',
			input: {
				message: {
					text: 'Snapshot:',
					card: {
						title: 'Account Snapshot',
						components: [{ type: 'fields', fields: [{ label: 'ARR', value: '$1m' }] }],
					},
				},
			},
		};
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'tc-2',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				input: cardInput,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-2',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				output: { ok: true },
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('show me a snapshot');
		await flushPromises();
		await nextTick();

		const msg = hook.messages.value.at(-1)!;
		expect(msg.interactive?.toolName).toBe(N8N_CHAT_ACTION_TOOL_NAME);
		expect(msg.interactive?.resolvedAt).toBeDefined();
		expect(msg.status).not.toBe('awaitingUser');
	});

	it('keeps multiple resolved n8n_chat cards from one streamed assistant message', async () => {
		const firstCardInput = {
			action: 'respond',
			input: {
				message: {
					card: {
						title: 'First card',
						components: [{ type: 'fields', fields: [{ label: 'Status', value: 'Ready' }] }],
					},
				},
			},
		};
		const secondCardInput = {
			action: 'respond',
			input: {
				message: {
					card: {
						title: 'Second card',
						components: [{ type: 'fields', fields: [{ label: 'Owner', value: 'Sales' }] }],
					},
				},
			},
		};
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'tc-card-1',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				input: firstCardInput,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-card-1',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				output: { ok: true },
			},
			{
				type: 'tool-call',
				toolCallId: 'tc-card-2',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				input: secondCardInput,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-card-2',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				output: { ok: true },
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('show two cards');
		await flushPromises();
		await nextTick();

		const msg = hook.messages.value.at(-1)!;
		expect(msg.toolCalls?.map((tc) => tc.toolCallId)).toEqual(['tc-card-1', 'tc-card-2']);
		expect(msg.interactives?.map((payload) => payload.toolCallId)).toEqual([
			'tc-card-1',
			'tc-card-2',
		]);
		expect(
			msg.interactives?.every((payload) => payload.toolName === N8N_CHAT_ACTION_TOOL_NAME),
		).toBe(true);
	});

	it('keeps the assistant message awaiting while another card in the same message is still open', async () => {
		const firstCardInput = {
			action: 'respond',
			input: {
				message: {
					card: {
						components: [{ type: 'button', label: 'Yes', value: 'yes' }],
					},
				},
			},
		};
		const secondCardInput = {
			action: 'respond',
			input: {
				message: {
					card: {
						components: [{ type: 'button', label: 'No', value: 'no' }],
					},
				},
			},
		};
		const sidecar = {
			type: 'integration_action',
			action: 'respond',
			integrationConnectionId: 'n8n_chat',
			messageContext: null,
		};
		const events: AgentSseEvent[] = [
			{
				type: 'tool-call',
				toolCallId: 'tc-card-1',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				input: firstCardInput,
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-card-1',
					runId: 'run-card-1',
					toolName: N8N_CHAT_ACTION_TOOL_NAME,
					input: sidecar,
				},
			},
			{
				type: 'tool-call',
				toolCallId: 'tc-card-2',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				input: secondCardInput,
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-card-2',
					runId: 'run-card-2',
					toolName: N8N_CHAT_ACTION_TOOL_NAME,
					input: sidecar,
				},
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-card-1',
				toolName: N8N_CHAT_ACTION_TOOL_NAME,
				output: { type: 'button', value: 'yes' },
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('show two choices');
		await flushPromises();
		await nextTick();

		const msg = hook.messages.value.at(-1)!;
		expect(msg.status).toBe('awaitingUser');
		expect(
			msg.interactives?.find((payload) => payload.toolCallId === 'tc-card-1')?.resolvedAt,
		).toBe(1);
		expect(
			msg.interactives?.find((payload) => payload.toolCallId === 'tc-card-2')?.resolvedAt,
		).toBeUndefined();
	});
});

describe('useAgentChatStream — loadHistory', () => {
	let originalFetch: typeof fetch;
	let originalLocalStorage: typeof globalThis.localStorage | undefined;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		originalLocalStorage = globalThis.localStorage;
		vi.stubGlobal('localStorage', {
			getItem: vi.fn(() => ''),
		});
		getChatMessagesMock.mockReset();
		getTestChatMessagesMock.mockReset();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.stubGlobal('localStorage', originalLocalStorage);
		vi.restoreAllMocks();
	});

	it('re-arms a suspended n8n_chat_action card from the chat history sidecar', async () => {
		const cardInput = {
			action: 'respond',
			input: { message: { card: { components: [{ type: 'button', value: 'ok' }] } } },
		};
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'm1',
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolName: N8N_CHAT_ACTION_TOOL_NAME,
							toolCallId: 'tc-1',
							input: cardInput,
							state: 'pending',
						},
					],
				},
			],
			openSuspensions: [{ toolCallId: 'tc-1', runId: 'run-9' }],
		});

		// loadHistory uses getTestChatMessages when no continue session id is set
		const hook = buildHook();
		await hook.loadHistory();

		const msg = hook.messages.value.at(-1)!;
		expect(msg.interactive?.toolName).toBe(N8N_CHAT_ACTION_TOOL_NAME);
		expect(msg.interactive?.runId).toBe('run-9');
		expect(msg.status).toBe('awaitingUser');
	});

	it('restores host events of a turn from history', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'm1',
					role: 'assistant',
					content: [
						{ type: 'host-event', name: 'test.prepared', payload: { step: 1 } },
						{ type: 'text', text: 'hello' },
					],
				},
			],
			openSuspensions: [],
		});

		const hook = buildHook();
		await hook.loadHistory();

		const msg = hook.messages.value.at(-1)!;
		expect(msg.content).toBe('hello');
		expect(msg.hostEvents).toEqual([
			{ id: 'm1:host-event:0', name: 'test.prepared', payload: { step: 1 } },
		]);
	});

	it('re-arms a suspended n8n_chat_action card from continued session history', async () => {
		const cardInput = {
			action: 'respond',
			input: { message: { card: { components: [{ type: 'button', value: 'approve' }] } } },
		};
		getChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'm1',
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolName: N8N_CHAT_ACTION_TOOL_NAME,
							toolCallId: 'tc-continued',
							input: cardInput,
							state: 'pending',
						},
					],
				},
			],
			openSuspensions: [{ toolCallId: 'tc-continued', runId: 'run-continued' }],
		});

		const hook = buildHook('thread-1');
		await hook.loadHistory();

		expect(getChatMessagesMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'chat',
			{ limit: 20 },
		);
		const msg = hook.messages.value.at(-1)!;
		expect(msg.interactive?.toolName).toBe(N8N_CHAT_ACTION_TOOL_NAME);
		expect(msg.interactive?.runId).toBe('run-continued');
		expect(msg.status).toBe('awaitingUser');
	});

	it('marks a client-minted session as created when persisted history exists', async () => {
		getChatMessagesMock.mockResolvedValue({ messages: [], openSuspensions: [] });
		const newSession = ref(true);
		const onSessionCreated = vi.fn(() => {
			newSession.value = false;
		});
		buildHook('thread-new', { newSession, onSessionCreated });

		for (const listener of [...pushListeners]) {
			listener({
				type: 'agentExecutionUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-new', executionId: 'exec-1' },
			});
		}
		await flushPromises();

		expect(onSessionCreated).toHaveBeenCalledOnce();
		expect(onSessionCreated).toHaveBeenCalledWith('thread-new');
	});

	it('loads no history for a client-minted session that the server has not created', async () => {
		const onHistoryLoaded = vi.fn();
		const hook = buildHook('thread-new', { newSession: ref(true), onHistoryLoaded });

		await hook.loadHistory();

		expect(getChatMessagesMock).not.toHaveBeenCalled();
		expect(getAgentChatQueueMock).not.toHaveBeenCalled();
		expect(hook.isLoadingHistory.value).toBe(false);
		expect(onHistoryLoaded).toHaveBeenCalledWith(0);
	});

	it('does not refresh a client-minted session that the server has not created', async () => {
		const threadId = ref('thread-new');
		const scope = effectScope();
		hookScopes.push(scope);
		const hook = scope.run(() =>
			useAgentChatStream({
				projectId: ref('p1'),
				agentId: ref('a1'),
				continueSessionId: threadId,
				newSession: ref(true),
			}),
		)!;
		await hook.loadHistory();

		hook.refresh();
		threadId.value = 'thread-newer';
		await flushPromises();

		expect(getChatMessagesMock).not.toHaveBeenCalled();
		expect(getAgentChatQueueMock).not.toHaveBeenCalled();
		expect(hook.isStreaming.value).toBe(false);
	});
});

describe('useAgentChatStream — older messages', () => {
	function turn(executionId: string, text: string): AgentPersistedMessageDto[] {
		return [
			{
				id: `${executionId}:user`,
				role: 'user',
				executionId,
				content: [{ type: 'text', text }],
			},
			{
				id: `${executionId}:assistant`,
				role: 'assistant',
				executionId,
				content: [{ type: 'text', text: `Reply to ${text}` }],
			},
		];
	}

	const page = (
		messages: AgentPersistedMessageDto[],
		nextCursor: string | null,
	): AgentChatMessagesResponse => ({
		messages,
		openSuspensions: [],
		activeExecutionId: null,
		nextCursor,
	});

	const ids = (hook: ReturnType<typeof buildHook>) => hook.messages.value.map(({ id }) => id);

	it('loads the newest page first, then adds the older pages before it', async () => {
		getChatMessagesMock
			.mockResolvedValueOnce(page(turn('e3', 'Third'), 'cursor-2'))
			.mockResolvedValueOnce(page(turn('e2', 'Second'), 'cursor-1'))
			.mockResolvedValueOnce(page(turn('e1', 'First'), null));
		const hook = buildHook('thread-1', { channel: ref('system') });

		await hook.loadHistory();
		expect(hook.hasOlderMessages.value).toBe(true);
		expect(ids(hook)).toEqual(['e3:user', 'e3:assistant']);

		await hook.loadOlderMessages();
		expect(getChatMessagesMock).toHaveBeenLastCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'system',
			{ limit: 20, cursor: 'cursor-2' },
		);
		await hook.loadOlderMessages();

		expect(ids(hook)).toEqual([
			'e1:user',
			'e1:assistant',
			'e2:user',
			'e2:assistant',
			'e3:user',
			'e3:assistant',
		]);
		expect(hook.hasOlderMessages.value).toBe(false);
	});

	it('settles rejected tool input of an older page against a retry on the newer page', async () => {
		const searchTurn = (
			executionId: string,
			part: Record<string, unknown>,
		): AgentPersistedMessageDto[] => [
			{
				id: `${executionId}:user`,
				role: 'user',
				executionId,
				content: [{ type: 'text', text: 'Search' }],
			},
			{
				id: `${executionId}:assistant`,
				role: 'assistant',
				executionId,
				content: [
					{
						type: 'tool-call',
						toolCallId: `${executionId}:call`,
						toolName: 'search_text',
						input: {},
						...part,
					},
				] as AgentPersistedMessageDto['content'],
			},
		];
		getChatMessagesMock
			.mockResolvedValueOnce(
				page(searchTurn('e2', { state: 'resolved', output: { matches: [] } }), 'cursor-1'),
			)
			.mockResolvedValueOnce(
				page(
					searchTurn('e1', {
						state: 'rejected',
						error: 'AI_InvalidToolInputError: Invalid input for tool search_text: bad',
					}),
					null,
				),
			);
		const hook = buildHook('thread-1');
		await hook.loadHistory();

		await hook.loadOlderMessages();

		const toolCalls = hook.messages.value.flatMap((message) => message.toolCalls ?? []);
		expect(toolCalls.map(({ state, inputRejected }) => ({ state, inputRejected }))).toEqual([
			{ state: 'done', inputRejected: true },
			{ state: 'done', inputRejected: undefined },
		]);
	});

	it('keeps the loaded older pages when the newest page refreshes', async () => {
		getChatMessagesMock
			.mockResolvedValueOnce(page(turn('e2', 'Second'), 'cursor-1'))
			.mockResolvedValueOnce(page(turn('e1', 'First'), null))
			.mockResolvedValueOnce(page([...turn('e2', 'Second'), ...turn('e3', 'Third')], 'cursor-1'));
		const hook = buildHook('thread-1');
		await hook.loadHistory();
		await hook.loadOlderMessages();

		hook.refresh();
		await vi.waitFor(() => expect(getChatMessagesMock).toHaveBeenCalledTimes(3));
		await flushPromises();

		expect(ids(hook)).toEqual([
			'e1:user',
			'e1:assistant',
			'e2:user',
			'e2:assistant',
			'e3:user',
			'e3:assistant',
		]);
		expect(hook.hasOlderMessages.value).toBe(false);
	});

	it('drops the older pages when the newest page no longer overlaps them', async () => {
		getChatMessagesMock
			.mockResolvedValueOnce(page(turn('e2', 'Second'), 'cursor-1'))
			.mockResolvedValueOnce(page(turn('e1', 'First'), null))
			.mockResolvedValueOnce(page(turn('e9', 'Much later'), 'cursor-8'));
		const hook = buildHook('thread-1');
		await hook.loadHistory();
		await hook.loadOlderMessages();

		hook.refresh();
		await vi.waitFor(() => expect(getChatMessagesMock).toHaveBeenCalledTimes(3));
		await flushPromises();

		expect(ids(hook)).toEqual(['e9:user', 'e9:assistant']);
		expect(hook.hasOlderMessages.value).toBe(true);
	});

	it('rejects a failed page and keeps its cursor for a retry', async () => {
		getChatMessagesMock
			.mockResolvedValueOnce(page(turn('e2', 'Second'), 'cursor-1'))
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce(page(turn('e1', 'First'), null));
		const hook = buildHook('thread-1');
		await hook.loadHistory();

		await expect(hook.loadOlderMessages()).rejects.toThrow('offline');
		expect(hook.hasOlderMessages.value).toBe(true);

		// The retry loads the page, so the failed load did not leave a lock behind.
		await hook.loadOlderMessages();
		expect(ids(hook)).toEqual(['e1:user', 'e1:assistant', 'e2:user', 'e2:assistant']);
	});

	it('drops a page that arrives after the chat moved to another thread', async () => {
		const older = Promise.withResolvers<AgentChatMessagesResponse>();
		getChatMessagesMock
			.mockResolvedValueOnce(page(turn('e2', 'Second'), 'cursor-1'))
			.mockReturnValueOnce(older.promise)
			.mockResolvedValue(page(turn('x1', 'Other thread'), null));
		const sessionId = ref<string | undefined>('thread-1');
		const scope = effectScope();
		hookScopes.push(scope);
		const hook = scope.run(() =>
			useAgentChatStream({
				projectId: ref('p1'),
				agentId: ref('a1'),
				continueSessionId: sessionId,
			}),
		)!;
		await hook.loadHistory();

		const loading = hook.loadOlderMessages();
		sessionId.value = 'thread-2';
		await vi.waitFor(() => expect(ids(hook)).toEqual(['x1:user', 'x1:assistant']));
		older.resolve(page(turn('e1', 'First'), null));
		await loading;

		expect(ids(hook)).toEqual(['x1:user', 'x1:assistant']);
	});

	it('returns the whole thread for a copy without changing the loaded messages', async () => {
		getChatMessagesMock
			.mockResolvedValueOnce(page(turn('e2', 'Second'), 'cursor-1'))
			.mockResolvedValueOnce({
				messages: [...turn('e1', 'First'), ...turn('e2', 'Second')],
				openSuspensions: [],
			});
		const hook = buildHook('thread-1');
		await hook.loadHistory();

		const thread = await hook.getFullHistory();

		expect(getChatMessagesMock).toHaveBeenLastCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'chat',
		);
		expect(thread.map(({ id }) => id)).toEqual([
			'e1:user',
			'e1:assistant',
			'e2:user',
			'e2:assistant',
		]);
		expect(ids(hook)).toEqual(['e2:user', 'e2:assistant']);
	});
});

describe('useAgentChatStream — done executionId', () => {
	it.each(['I stopped. You can continue.', ''])(
		'keeps the Stop reply through streaming and history reload: %s',
		async (content) => {
			getChatMessagesMock.mockRejectedValue({ httpStatusCode: 404 });
			globalThis.fetch = vi.fn(async () =>
				makeSseResponse([
					{
						type: 'execution-started',
						executionId: 'report',
						sessionId: 'thread-1',
						stopReport: true,
					},
					{ type: 'start-step' },
					...(content ? [{ type: 'text-delta' as const, id: 'text', delta: content }] : []),
					{ type: 'finish-step' },
					{ type: 'done', sessionId: 'thread-1', executionId: 'report' },
				]),
			) as typeof fetch;
			const hook = buildHook('thread-1');
			await hook.sendMessage('Stop');
			await flushPromises();

			expect(hook.messages.value.filter((message) => message.stopReport)).toMatchObject([
				{ role: 'assistant', content, executionId: 'report' },
			]);

			getChatMessagesMock.mockResolvedValue({
				messages: [
					{
						id: 'report:assistant',
						role: 'assistant',
						stopReport: true,
						executionId: 'report',
						executionStatus: 'success',
						content: content ? [{ type: 'text', text: content }] : [],
					},
					{ id: 'later', role: 'user', content: [{ type: 'text', text: 'Continue' }] },
				],
				openSuspensions: [],
				activeExecutionId: null,
			});
			const reopened = buildHook('thread-1');
			await reopened.loadHistory();

			expect(reopened.messages.value).toMatchObject([
				{ role: 'assistant', stopReport: true, content, executionId: 'report' },
				{ role: 'user', content: 'Continue' },
			]);
		},
	);

	it('stamps executionId from done onto minted messages', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'text-start', id: 't1' },
			{ type: 'text-delta', id: 't1', delta: 'Hello' },
			{ type: 'text-end', id: 't1' },
			{ type: 'done', sessionId: 'thread-1', executionId: 'exec-live-1' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hi');
		await flushPromises();

		const assistant = hook.messages.value.find((m) => m.role === 'assistant');
		expect(assistant?.content).toBe('Hello');
		expect(assistant?.executionId).toBe('exec-live-1');
	});

	it.each(['error', 'stop'] as const)(
		'clears creation intent after admission followed by %s',
		async (outcome) => {
			let closeStream = () => {};
			const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
				makeSseResponse([
					{ type: 'start-step' },
					{ type: 'error', message: 'The turn failed after admission' },
				]),
			);
			if (outcome === 'stop') {
				getChatMessagesMock.mockResolvedValue({
					messages: [],
					openSuspensions: [],
					activeExecutionId: null,
				});
				fetchMock.mockImplementationOnce(async (_input, init) => {
					const stream = makeControllableSseResponse(
						[
							{
								type: 'execution-started',
								executionId: 'execution-1',
								sessionId: 'thread-new',
							},
							{ type: 'start-step' },
						],
						init?.signal ?? null,
					);
					closeStream = () => stream.close([{ type: 'done' }]);
					return stream.response;
				});
				cancelAgentChatExecutionMock.mockImplementation(async () => {
					closeStream();
					return { cancelRequested: true };
				});
			}
			globalThis.fetch = fetchMock as typeof fetch;
			const newSession = ref(true);
			const onSessionCreated = vi.fn(() => {
				newSession.value = false;
			});
			const hook = buildHook('thread-new', {
				newSession,
				onSessionCreated,
			});

			const firstTurn = hook.sendMessage('hi');
			await vi.waitFor(() => expect(onSessionCreated).toHaveBeenCalledOnce());
			if (outcome === 'stop') await hook.stopGenerating();
			await firstTurn;
			if (outcome === 'stop') {
				await vi.waitFor(() => expect(hook.isStreaming.value).toBe(false));
			}
			await hook.sendMessage('try again');
			await flushPromises();

			expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
				message: 'hi',
				messageId: expect.any(String),
				sessionId: 'thread-new',
				newSession: true,
			});
			expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
				message: 'try again',
				messageId: expect.any(String),
				sessionId: 'thread-new',
			});
			expect(onSessionCreated).toHaveBeenCalledOnce();
			expect(onSessionCreated).toHaveBeenCalledWith('thread-new');
		},
	);

	it.each(['http', 'stream'] as const)(
		'keeps creation intent after a %s failure before admission',
		async (failure) => {
			getChatMessagesMock.mockRejectedValue({ httpStatusCode: 404 });
			const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
				failure === 'http'
					? new Response(JSON.stringify({ message: 'Unavailable' }), { status: 503 })
					: makeSseResponse([{ type: 'error', message: 'Unavailable' }], false),
			);
			globalThis.fetch = fetchMock as typeof fetch;
			const newSession = ref(true);
			const onSessionCreated = vi.fn(() => {
				newSession.value = false;
			});
			const hook = buildHook('thread-new', { newSession, onSessionCreated });

			await hook.loadHistory();
			await hook.sendMessage('hi');
			await flushPromises();
			await hook.sendMessage('try again');
			await flushPromises();

			expect(onSessionCreated).not.toHaveBeenCalled();
			expect(newSession.value).toBe(true);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			for (const [, init] of fetchMock.mock.calls) {
				expect(JSON.parse(String(init?.body))).toMatchObject({
					sessionId: 'thread-new',
					newSession: true,
				});
			}
		},
	);

	it('sends a task id only with the first message of a new session', async () => {
		getChatMessagesMock.mockRejectedValue({ httpStatusCode: 404 });
		const fetchMock = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ message: 'Unavailable' }), { status: 503 }),
		);
		globalThis.fetch = fetchMock as typeof fetch;
		const newSession = ref(true);
		const hook = buildHook('thread-new', { newSession });

		await hook.loadHistory();
		expect(hook.sessionTestTaskId.value).toBeUndefined();
		await hook.sendMessage('Summarize', undefined, undefined, undefined, {
			taskId: 'task-1',
		});
		await flushPromises();
		// The server refused the test, so the session stays open.
		expect(hook.sessionTestTaskId.value).toBeUndefined();
		newSession.value = false;
		await hook.sendMessage('Summarize', undefined, undefined, undefined, {
			taskId: 'task-1',
		});
		await flushPromises();

		expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
			newSession: true,
			testTaskId: 'task-1',
		});
		expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).not.toHaveProperty('testTaskId');
	});

	it('marks a schedule test session once the server accepts the test', async () => {
		getChatMessagesMock.mockRejectedValue({ httpStatusCode: 404 });
		const response = Promise.withResolvers<Response>();
		globalThis.fetch = vi.fn(async () => await response.promise) as typeof fetch;
		const hook = buildHook('thread-new', { newSession: ref(true) });
		const onAccepted = vi.fn(() => {
			// The host consumes the pending prompt here, so the mark must be set too.
			expect(hook.sessionTestTaskId.value).toBe('task-1');
		});

		await hook.loadHistory();
		const sending = hook.sendMessage('Summarize', undefined, onAccepted, undefined, {
			taskId: 'task-1',
		});
		await flushPromises();
		// No notice yet: the user cannot start another session before the test is accepted.
		expect(hook.sessionTestTaskId.value).toBeUndefined();

		response.resolve(makeSseResponse([{ type: 'finish', finishReason: 'stop' } as AgentSseEvent]));
		await sending;
		await flushPromises();

		expect(onAccepted).toHaveBeenCalledOnce();
		expect(hook.sessionTestTaskId.value).toBe('task-1');
	});

	it('marks a reopened schedule test session from its history', async () => {
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
			testTaskId: 'task-1',
		});
		const hook = buildHook('thread-test');

		await hook.loadHistory();

		expect(hook.sessionTestTaskId.value).toBe('task-1');
	});
});

describe('useAgentChatStream — subagent-chunk', () => {
	it('accumulates child text on the parent delegate tool call without minting a bubble', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-delegate',
				toolName: 'delegate_subagent',
				input: { subAgentId: 'inline', taskName: 'research', goal: 'Find it' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-delegate',
				toolName: 'delegate_subagent',
				startTime: 1_000,
			},
			{
				type: 'subagent-chunk',
				parentToolCallId: 'tc-delegate',
				taskPath: '/root/research_0',
				chunk: { type: 'text-delta', id: 't-1', delta: 'Hello ' },
			},
			{
				type: 'subagent-chunk',
				parentToolCallId: 'tc-delegate',
				taskPath: '/root/research_0',
				chunk: { type: 'text-delta', id: 't-1', delta: 'world' },
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('delegate');
		await flushPromises();
		await nextTick();

		const assistants = hook.messages.value.filter((m) => m.role === 'assistant');
		expect(assistants).toHaveLength(1);
		expect(assistants[0].toolCalls?.[0].childProgress?.text).toBe('Hello world');
	});

	it('accumulates child reasoning deltas into one segment by id', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-delegate',
				toolName: 'delegate_subagent',
				input: { subAgentId: 'inline', taskName: 'research', goal: 'Find it' },
			},
			{ type: 'finish-step' },
			{
				type: 'subagent-chunk',
				parentToolCallId: 'tc-delegate',
				taskPath: '/root/research_0',
				chunk: { type: 'reasoning-delta', id: 'r-1', delta: 'Think ' },
			},
			{
				type: 'subagent-chunk',
				parentToolCallId: 'tc-delegate',
				taskPath: '/root/research_0',
				chunk: { type: 'reasoning-delta', id: 'r-1', delta: 'hard' },
			},
			{
				type: 'subagent-chunk',
				parentToolCallId: 'tc-delegate',
				taskPath: '/root/research_0',
				chunk: { type: 'reasoning-end', id: 'r-1' },
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('delegate');
		await flushPromises();
		await nextTick();

		const segments = hook.messages.value[1].toolCalls?.[0].childProgress?.reasoningSegments;
		expect(segments).toHaveLength(1);
		expect(segments?.[0].content).toBe('Think hard');
		expect(segments?.[0].endTime).toBeTypeOf('number');
	});

	it('ignores subagent-chunk events whose parentToolCallId matches nothing', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-other',
				toolName: 'compute',
				input: {},
			},
			{ type: 'finish-step' },
			{
				type: 'subagent-chunk',
				parentToolCallId: 'missing',
				taskPath: '/root/x_0',
				chunk: { type: 'text-delta', id: 't-1', delta: 'orphan' },
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('hi');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].childProgress).toBeUndefined();
		expect(hook.messages.value).toHaveLength(2);
	});

	it('keeps childProgress after the delegate tool result arrives', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-delegate',
				toolName: 'delegate_subagent',
				input: { subAgentId: 'inline', taskName: 'research', goal: 'Find it' },
			},
			{ type: 'finish-step' },
			{
				type: 'subagent-chunk',
				parentToolCallId: 'tc-delegate',
				taskPath: '/root/research_0',
				chunk: { type: 'text-delta', id: 't-1', delta: 'live' },
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-delegate',
				toolName: 'delegate_subagent',
				output: { status: 'completed', answer: 'done' },
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('delegate');
		await flushPromises();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].childProgress?.text).toBe('live');
		expect(hook.messages.value[1].toolCalls?.[0].output).toEqual({
			status: 'completed',
			answer: 'done',
		});
	});
});

describe('useAgentChatStream — stuck/desync recovery', () => {
	let originalFetch: typeof fetch;
	let originalLocalStorage: typeof globalThis.localStorage | undefined;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		originalLocalStorage = globalThis.localStorage;
		vi.stubGlobal('localStorage', { getItem: vi.fn(() => '') });
		cancelAgentChatExecutionMock.mockReset();
		cancelAgentChatExecutionMock.mockResolvedValue({ cancelRequested: true });
		cancelAgentChatRunMock.mockReset();
		cancelAgentChatRunMock.mockResolvedValue({ cancelled: true });
		getTestChatMessagesMock.mockReset();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.stubGlobal('localStorage', originalLocalStorage);
		vi.restoreAllMocks();
	});

	it('settles in-flight tool calls to done when done arrives without tool-execution-end (desync)', async () => {
		// tool-execution-start fires, but the terminal tool-execution-end/tool-result
		// events never arrive before `done` — the UI must stop pulsing.
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-stuck',
				toolName: 'create_issue',
				input: { title: 'x' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-stuck',
				toolName: 'create_issue',
				startTime: 1_000,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		expect(hook.isStreaming.value).toBe(false);
		// Tool would otherwise keep pulsing as `running` — it must settle.
		expect(hook.messages.value[1].toolCalls?.[0].state).toBe('done');
	});

	it('stopGenerating settles stale in-flight tool calls when the stream already ended', async () => {
		// Same desync: stream ended with a tool still `running`, no open suspension.
		const events: AgentSseEvent[] = [
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'tc-stuck-2',
				toolName: 'create_issue',
				input: { title: 'y' },
			},
			{ type: 'finish-step' },
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-stuck-2',
				toolName: 'create_issue',
				startTime: 1_000,
			},
			{ type: 'done' },
		];
		globalThis.fetch = vi.fn(async () => makeSseResponse(events)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('go');
		await flushPromises();
		await nextTick();

		// Simulate the desync: force the tool back to `running` after the stream
		// ended (as if its terminal event had been lost).
		hook.messages.value[1].toolCalls![0].state = 'running';
		expect(hook.isStreaming.value).toBe(false);

		await hook.stopGenerating();
		await nextTick();

		expect(hook.messages.value[1].toolCalls?.[0].state).toBe('cancelled');
		// No backend cancel call — there is no runId/suspension to cancel.
		expect(cancelAgentChatRunMock).not.toHaveBeenCalled();
	});
});

describe('useAgentChatStream — transcript push', () => {
	it('loads a final summary before output without starting a local stream', async () => {
		const { hook, dispose } = scopedHook('thread-1');
		const backgroundJobSignal = {
			isFinal: true,
			tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
		};
		getChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'exec-1:assistant',
					executionId: 'exec-1',
					role: 'assistant',
					content: [],
					executionStatus: 'running',
					backgroundTaskSignal: backgroundJobSignal,
				},
			],
			openSuspensions: [],
		});

		try {
			emitPush(update());
			emitPush(update());
			await flushPromises();

			expect(hook.messages.value).toHaveLength(1);
			expect(hook.messages.value[0]).toMatchObject({
				backgroundJobSignal,
				content: '',
				status: 'streaming',
			});
			expect(hook.isStreaming.value).toBe(false);
			expect(hook.messagingState.value).toBe('idle');
		} finally {
			dispose();
		}
	});

	/** The subscription is eager, so an effect scope is enough — no mount needed. */
	function scopedHook(continueSessionId?: string) {
		const scope = effectScope();
		const hook = scope.run(() => buildHook(continueSessionId))!;
		return { hook, dispose: () => scope.stop() };
	}

	const update = (overrides: Record<string, unknown> = {}) => ({
		type: 'agentExecutionUpdated',
		data: {
			projectId: 'p1',
			agentId: 'a1',
			threadId: 'thread-1',
			executionId: 'exec-1',
			...overrides,
		},
	});

	const emitPush = (event: unknown) => {
		for (const listener of [...pushListeners]) listener(event);
	};

	beforeEach(() => {
		pushListeners.length = 0;
		pushConnectMock.mockClear();
		getTestChatMessagesMock.mockReset();
		getChatMessagesMock.mockReset();
		getTestChatMessagesMock.mockResolvedValue({ messages: [], openSuspensions: [] });
		getChatMessagesMock.mockResolvedValue({ messages: [], openSuspensions: [] });
	});

	function history(content: string): AgentChatMessagesResponse {
		return {
			messages: [{ id: content, role: 'assistant', content: [{ type: 'text', text: content }] }],
			openSuspensions: [],
		};
	}

	it('discards a snapshot when a newer push arrives during its request', async () => {
		const stale = Promise.withResolvers<ReturnType<typeof history>>();
		const fresh = Promise.withResolvers<ReturnType<typeof history>>();
		getChatMessagesMock
			.mockResolvedValueOnce(history('saved'))
			.mockReturnValueOnce(stale.promise)
			.mockReturnValueOnce(fresh.promise);
		const { hook, dispose } = scopedHook('thread-1');
		await hook.loadHistory();
		emitPush(update());
		await flushPromises();
		emitPush(update());
		stale.resolve(history('old reply'));
		await flushPromises();
		expect(hook.messages.value.map((message) => message.content)).toEqual(['saved']);
		expect(getChatMessagesMock).toHaveBeenCalledTimes(3);
		fresh.resolve(history('new reply'));
		await flushPromises();
		expect(hook.messages.value.map((message) => message.content)).toEqual(['new reply']);
		dispose();
	});

	it('discards a snapshot when a complete stream runs during its request', async () => {
		const stale = Promise.withResolvers<ReturnType<typeof history>>();
		const fresh = Promise.withResolvers<ReturnType<typeof history>>();
		getChatMessagesMock
			.mockReturnValueOnce(stale.promise)
			.mockReturnValueOnce(fresh.promise)
			.mockResolvedValue(history('new reply'));
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(
				makeSseResponse([
					{ type: 'text-delta', id: 'reply', delta: 'new reply' },
					{ type: 'done' },
				]),
			);
		const { hook, dispose } = scopedHook('thread-1');
		try {
			emitPush(update());
			await flushPromises();
			await hook.sendMessage('hello');
			await flushPromises();
			stale.resolve(history('old reply'));
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual(['hello', 'new reply']);
			expect(getChatMessagesMock).toHaveBeenCalledTimes(2);
			fresh.resolve(history('new reply'));
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual(['new reply']);
		} finally {
			dispose();
			fetchMock.mockRestore();
		}
	});

	it('discards a snapshot requested during a stream that finishes before the response', async () => {
		const stale = Promise.withResolvers<ReturnType<typeof history>>();
		const fresh = Promise.withResolvers<ReturnType<typeof history>>();
		getChatMessagesMock
			.mockReturnValueOnce(stale.promise)
			.mockReturnValueOnce(fresh.promise)
			.mockResolvedValue(history('new reply'));
		const stream = makeControllableSseResponse(
			[{ type: 'text-delta', id: 'reply', delta: 'new reply' }],
			null,
		);
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(stream.response);
		const { hook, dispose } = scopedHook('thread-1');
		try {
			const sending = hook.sendMessage('hello');
			await flushPromises();
			const loading = hook.loadHistory();
			stream.close([{ type: 'done' }]);
			await sending;
			stale.resolve(history('old reply'));
			await loading;
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual(['hello', 'new reply']);
			expect(getChatMessagesMock).toHaveBeenCalledTimes(2);
			fresh.resolve(history('new reply'));
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual(['new reply']);
		} finally {
			dispose();
			fetchMock.mockRestore();
		}
	});

	it('refreshes after a local stream ends when pushes arrived during the stream', async () => {
		const stream = makeControllableSseResponse(
			[{ type: 'execution-started', executionId: 'exec-live', sessionId: 'thread-1' }],
			null,
		);
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(stream.response);
		const { hook, dispose } = scopedHook('thread-1');
		try {
			const sending = hook.sendMessage('hello');
			await flushPromises();
			emitPush(update());
			await flushPromises();
			expect(getChatMessagesMock).not.toHaveBeenCalled();
			stream.close([{ type: 'done' }]);
			await sending;
			await flushPromises();
			expect(getChatMessagesMock).toHaveBeenCalledTimes(1);
		} finally {
			dispose();
			fetchMock.mockRestore();
		}
	});

	it('refreshes on reconnect and tab visibility without a recurring timer', async () => {
		vi.useFakeTimers();
		connectionState.isConnected = false;
		const { dispose } = scopedHook('thread-1');
		try {
			connectionState.isConnected = true;
			await flushPromises();
			expect(getChatMessagesMock).toHaveBeenCalledTimes(1);
			const visibility = vi.spyOn(document, 'visibilityState', 'get');
			visibility.mockReturnValue('hidden');
			document.dispatchEvent(new Event('visibilitychange'));
			await nextTick();
			visibility.mockReturnValue('visible');
			document.dispatchEvent(new Event('visibilitychange'));
			await flushPromises();
			expect(getChatMessagesMock).toHaveBeenCalledTimes(2);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(getChatMessagesMock).toHaveBeenCalledTimes(2);
			visibility.mockRestore();
		} finally {
			dispose();
			vi.useRealTimers();
		}
	});

	it('keeps the last state through bounded retries and recovers on the next push', async () => {
		vi.useFakeTimers();
		getChatMessagesMock
			.mockResolvedValueOnce(history('saved'))
			.mockRejectedValue(new Error('offline'));
		const { hook, dispose } = scopedHook('thread-1');
		try {
			await hook.loadHistory();
			hook.refresh();
			await flushPromises();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(getChatMessagesMock).toHaveBeenCalledTimes(4);
			expect(hook.messages.value.map((message) => message.content)).toEqual(['saved']);
			getChatMessagesMock.mockResolvedValue(history('current'));
			emitPush(update());
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual(['current']);
		} finally {
			dispose();
			vi.useRealTimers();
		}
	});

	it('keeps initial loading active until the pending queue has loaded', async () => {
		const queue = Promise.withResolvers<{ items: [] }>();
		getAgentChatQueueMock.mockReturnValueOnce(queue.promise);
		getChatMessagesMock.mockResolvedValueOnce({
			...history('running'),
			activeExecutionId: 'exec-1',
		});
		const { hook, dispose } = scopedHook('thread-1');
		try {
			const loading = hook.loadHistory();
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual(['running']);
			expect(hook.isLoadingHistory.value).toBe(true);
			expect(await hook.sendMessage('too soon')).toBe('busy');
			queue.resolve({ items: [] });
			await loading;
			expect(hook.isLoadingHistory.value).toBe(false);
			expect(hook.isStreaming.value).toBe(true);
		} finally {
			queue.resolve({ items: [] });
			dispose();
		}
	});

	it('blocks submission during initial load and discards its stale snapshot', async () => {
		const stale = Promise.withResolvers<ReturnType<typeof history>>();
		getChatMessagesMock.mockReturnValueOnce(stale.promise).mockResolvedValue(history('current'));
		const scope = effectScope();
		const threadId = ref('thread-1');
		const hook = scope.run(() =>
			useAgentChatStream({ projectId: ref('p1'), agentId: ref('a1'), continueSessionId: threadId }),
		)!;
		const loading = hook.loadHistory();
		expect(hook.isLoadingHistory.value).toBe(true);
		expect(hook.isStreaming.value).toBe(true);
		expect(await hook.sendMessage('too soon')).toBe('busy');
		threadId.value = 'thread-2';
		await flushPromises();
		stale.resolve(history('old session'));
		await loading;
		expect(hook.isLoadingHistory.value).toBe(false);
		expect(hook.messages.value.map((message) => message.content)).toEqual(['current']);
		scope.stop();
	});

	// The turn was recorded server-side with no stream attached — re-reading the
	// transcript is the only way the answer reaches the open chat.
	it('re-reads the transcript when this agent’s thread is updated', async () => {
		const { dispose } = scopedHook();

		emitPush(update());
		await flushPromises();

		expect(getTestChatMessagesMock).toHaveBeenCalledTimes(1);
		dispose();
	});

	it.each([
		['another agent', { agentId: 'other-agent' }],
		['another project', { projectId: 'other-project' }],
	])('ignores an update for %s', async (_label, overrides) => {
		const { dispose } = scopedHook();

		emitPush(update(overrides));
		await flushPromises();

		expect(getTestChatMessagesMock).not.toHaveBeenCalled();
		dispose();
	});

	it('ignores unrelated push messages', async () => {
		const { dispose } = scopedHook();

		emitPush({ type: 'executionFinished', data: { projectId: 'p1', agentId: 'a1' } });
		await flushPromises();

		expect(getTestChatMessagesMock).not.toHaveBeenCalled();
		dispose();
	});

	// A continued session shows one thread, so an update to a sibling is not it.
	it('ignores an update for a different thread of a continued session', async () => {
		const { dispose } = scopedHook('thread-1');
		getChatMessagesMock.mockClear();

		emitPush(update({ threadId: 'thread-2' }));
		await flushPromises();

		expect(getChatMessagesMock).not.toHaveBeenCalled();

		emitPush(update({ threadId: 'thread-1' }));
		await flushPromises();

		expect(getChatMessagesMock).toHaveBeenCalledTimes(1);
		dispose();
	});

	// Updates are broadcast per record and again on finalize, for every surface of
	// the agent, so bursts are the norm rather than the exception.
	it('coalesces a burst of updates into one trailing refetch', async () => {
		const { dispose } = scopedHook();

		emitPush(update());
		emitPush(update());
		emitPush(update());
		await flushPromises();

		expect(getTestChatMessagesMock).toHaveBeenCalledTimes(2);
		dispose();
	});

	// The send may start while the refetch is in flight, so the guard has to hold
	// after the fetch too — otherwise stale history overwrites the live transcript.

	it('drops a background refetch that lands after a send has started', async () => {
		const { hook, dispose } = scopedHook();
		const stale = Promise.withResolvers<AgentChatMessagesResponse>();
		getTestChatMessagesMock.mockReturnValueOnce(stale.promise);
		emitPush(update());
		await flushPromises();
		const stream = makeControllableSseResponse(
			[{ type: 'execution-started', executionId: 'exec-live', sessionId: 'thread-1' }],
			null,
		);
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(stream.response);
		const sending = hook.sendMessage('live');
		await flushPromises();
		try {
			stale.resolve(history('stale'));
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual(['live']);
		} finally {
			stream.close([{ type: 'done' }]);
			await sending;
			dispose();
			fetchMock.mockRestore();
		}
	});

	it('drops queued refreshes when the chat closes', async () => {
		const { dispose } = scopedHook('thread-1');
		emitPush(update());
		dispose();
		await flushPromises();
		expect(getChatMessagesMock).not.toHaveBeenCalled();
	});

	it('drops an in-flight response and its queued refresh when the chat closes', async () => {
		const stale = Promise.withResolvers<ReturnType<typeof history>>();
		getChatMessagesMock.mockResolvedValueOnce(history('saved')).mockReturnValueOnce(stale.promise);
		const { hook, dispose } = scopedHook('thread-1');
		await hook.loadHistory();
		emitPush(update());
		await flushPromises();
		hook.refresh();
		dispose();
		stale.resolve(history('late reply'));
		await flushPromises();
		expect(hook.messages.value.map((message) => message.content)).toEqual(['saved']);
		expect(getChatMessagesMock).toHaveBeenCalledTimes(2);
	});

	it('stops listening once the chat is torn down', () => {
		const { dispose } = scopedHook();
		expect(pushListeners).toHaveLength(2);

		dispose();

		expect(pushListeners).toHaveLength(0);
	});
});

describe('useAgentChatStream — execution recovery', () => {
	const started: AgentSseEvent = {
		type: 'execution-started',
		executionId: 'exec-1',
		sessionId: 'thread-1',
	};
	const push = () => {
		for (const listener of [...pushListeners])
			listener({
				type: 'agentExecutionUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-1', executionId: 'exec-1' },
			});
	};
	const running: AgentChatMessagesResponse = {
		messages: [],
		openSuspensions: [],
		activeExecutionId: 'exec-1',
	};

	beforeEach(() => {
		pushListeners.length = 0;
		connectionState.isConnected = false;
		getChatMessagesMock.mockReset().mockResolvedValue(running);
		getTestChatMessagesMock.mockReset().mockResolvedValue(running);
		cancelAgentChatExecutionMock.mockReset().mockResolvedValue({ cancelRequested: true });
		vi.stubGlobal('fetch', vi.fn());
		vi.stubGlobal('localStorage', { getItem: vi.fn(() => '') });
	});
	afterEach(() => vi.unstubAllGlobals());

	it('recovers before the first token and replaces child snapshots without duplication', async () => {
		const hook = buildHook('thread-1');
		await hook.loadHistory();
		expect(hook.isStreaming.value).toBe(true);
		expect(hook.messages.value).toEqual([]);
		const snapshot: AgentChatMessagesResponse = {
			...running,
			messages: [
				{
					id: 'exec-1:assistant',
					executionId: 'exec-1',
					executionStatus: 'running',
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolName: 'delegate_subagent',
							toolCallId: 'child-1',
							input: {},
							childTrace: {
								text: 'partial child answer',
								reasoningSegments: [],
								steps: [{ toolCallId: 'step-1', toolName: 'lookup', running: true }],
							},
						},
					],
				},
			],
		};
		getChatMessagesMock.mockResolvedValue(snapshot);
		push();
		await flushPromises();
		push();
		await flushPromises();
		expect(hook.messages.value).toHaveLength(1);
		expect(hook.messages.value[0].toolCalls?.[0]).toMatchObject({
			state: 'running',
			childProgress: { text: 'partial child answer', steps: [{ running: true }] },
		});
		getChatMessagesMock.mockRejectedValue(new Error('unavailable'));
		push();
		await flushPromises();
		expect(hook.activeExecutionId.value).toBe('exec-1');
		expect(hook.messages.value[0].toolCalls?.[0].state).toBe('running');
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each(['success', 'error', 'cancelled', 'interrupted'] as const)(
		'reconciles a recorded %s in both owner tabs',
		async (status) => {
			const first = buildHook('thread-1');
			const second = buildHook('thread-1');
			await Promise.all([first.loadHistory(), second.loadHistory()]);
			await second.stopGenerating();
			await second.stopGenerating();
			expect(cancelAgentChatExecutionMock).toHaveBeenCalledExactlyOnceWith(
				{ baseUrl: 'http://localhost:5678' },
				'p1',
				'a1',
				'thread-1',
				'exec-1',
				'chat',
			);
			expect(second.isCancelling.value).toBe(true);
			expect(first.isStreaming.value).toBe(true);
			getChatMessagesMock.mockResolvedValue({
				activeExecutionId: null,
				openSuspensions: [],
				messages: [
					{
						id: 'exec-1:assistant',
						executionId: 'exec-1',
						executionStatus: status,
						role: 'assistant',
						content: [{ type: 'text', text: 'retained answer' }],
					},
				],
			});
			push();
			await flushPromises();
			for (const hook of [first, second]) {
				expect(hook.isStreaming.value).toBe(false);
				expect(hook.isCancelling.value).toBe(false);
				expect(hook.messages.value.map((message) => message.id)).toEqual(
					status === 'cancelled' ? ['exec-1:assistant', 'exec-1:stopped'] : ['exec-1:assistant'],
				);
			}
			expect(fetch).not.toHaveBeenCalled();
		},
	);

	it('ends an n8n Chat turn that another process marked interrupted and shows why', async () => {
		// The main that ran the turn died. This tab only sees the running turn in history.
		const hook = buildHook('thread-1', { channel: ref('n8n-chat') });
		await hook.loadHistory();
		expect(hook.isStreaming.value).toBe(true);

		// The sweeper marks the row interrupted and pushes `agentExecutionUpdated`.
		const interruptedError =
			'Agent execution stopped before it finished, because the n8n process that ran it shut down or stopped responding.';
		getChatMessagesMock.mockResolvedValue({
			activeExecutionId: null,
			openSuspensions: [],
			messages: [
				{
					id: 'exec-1:user',
					executionId: 'exec-1',
					role: 'user',
					content: [{ type: 'text', text: 'Summarize my week' }],
				},
				{
					id: 'exec-1:assistant',
					executionId: 'exec-1',
					executionStatus: 'interrupted',
					executionError: interruptedError,
					role: 'assistant',
					content: [],
				},
			],
		});
		push();
		await flushPromises();

		expect(getChatMessagesMock).toHaveBeenLastCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'n8n-chat',
			expect.anything(),
		);
		expect(hook.isStreaming.value).toBe(false);
		expect(hook.activeExecutionId.value).toBeNull();
		expect(hook.messagingState.value).toBe('idle');
		expect(hook.messages.value.at(-1)).toMatchObject({
			content: interruptedError,
			errorNotice: true,
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		{
			toolName: 'calculator',
			cardName: APPROVAL_TOOL_NAME,
			input: {},
			suspendPayload: { type: 'approval', toolName: 'calculator', args: {} },
			resumeData: { approved: true },
		},
		{
			toolName: N8N_CHAT_ACTION_TOOL_NAME,
			cardName: N8N_CHAT_ACTION_TOOL_NAME,
			input: {
				action: 'respond',
				input: {
					message: { card: { components: [{ type: 'button', label: 'Yes', value: 'yes' }] } },
				},
			},
			suspendPayload: undefined,
			resumeData: { type: 'button', value: 'yes' },
		},
		{
			toolName: 'approval_workflow',
			cardName: WAIT_TOOL_NAME,
			input: {},
			suspendPayload: {
				type: 'workflow_wait',
				title: 'Waiting',
				components: [{ type: 'button', label: 'Check', value: 'continue' }],
			},
			resumeData: { type: 'button', value: 'continue' },
		},
	])(
		'keeps a repeated $cardName suspension usable after recovery',
		async ({ toolName, cardName, input, suspendPayload, resumeData }) => {
			const hook = buildHook('thread-1');
			await hook.loadHistory();
			getChatMessagesMock.mockResolvedValue({
				activeExecutionId: null,
				messages: [
					{
						id: 'exec-1:assistant',
						role: 'assistant',
						executionStatus: 'success',
						content: [{ type: 'tool-call', toolCallId: 'tc-1', toolName, input, suspendPayload }],
					},
				],
				openSuspensions: [{ toolCallId: 'tc-1', runId: 'run-1', suspendPayload }],
			} satisfies AgentChatMessagesResponse);
			push();
			await flushPromises();
			for (const executionId of ['exec-2', 'exec-3']) {
				expect(hook.isStreaming.value).toBe(false);
				expect(hook.messages.value[0].interactive).toMatchObject({
					toolName: cardName,
					runId: 'run-1',
					toolCallId: 'tc-1',
				});
				expect(hook.messages.value[0].interactive?.resolvedAt).toBeUndefined();
				vi.mocked(fetch).mockResolvedValueOnce(
					makeInterruptedSseResponse([
						{ type: 'execution-started', executionId, sessionId: 'thread-1' },
					]),
				);
				await hook.resume({ runId: 'run-1', toolCallId: 'tc-1', resumeData });
				await flushPromises();
				expect(hook.messages.value).toHaveLength(1);
				expect(hook.messages.value[0].status).toBe('awaitingUser');
			}
			expect(fetch).toHaveBeenCalledTimes(2);
		},
	);

	it('keeps early Stop until a resume is accepted', async () => {
		const response = Promise.withResolvers<Response>();
		let signal: AbortSignal | null = null;
		vi.mocked(fetch).mockImplementation(async (_url, init) => {
			signal = init?.signal ?? null;
			return await response.promise;
		});
		const hook = buildHook('thread-1');
		const request = hook.resume({
			runId: 'run-1',
			toolCallId: 'tc-1',
			resumeData: { approved: true },
		});
		await hook.stopGenerating();
		expect(hook.isCancelling.value).toBe(true);
		expect(cancelAgentChatExecutionMock).not.toHaveBeenCalled();
		const stream = makeControllableSseResponse([started], signal);
		response.resolve(stream.response);
		await flushPromises();
		expect(cancelAgentChatExecutionMock).toHaveBeenCalledExactlyOnceWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'exec-1',
			'chat',
		);
		expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(false);
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		stream.close([{ type: 'done', executionId: 'exec-1' }]);
		await request;
		await flushPromises();
		expect(hook.isCancelling.value).toBe(false);
		expect(hook.isStreaming.value).toBe(false);
		expect(fetch).toHaveBeenCalledOnce();
	});

	it('recovers when Stop waits too long for acceptance', async () => {
		vi.useFakeTimers();
		try {
			getChatMessagesMock.mockResolvedValue({
				messages: [],
				openSuspensions: [],
				activeExecutionId: null,
			});
			vi.mocked(fetch).mockImplementation(
				async (_url, init) =>
					await new Promise<Response>((_resolve, reject) => {
						init?.signal?.addEventListener(
							'abort',
							() => reject(new DOMException('Aborted', 'AbortError')),
							{ once: true },
						);
					}),
			);
			const hook = buildHook('thread-1');
			const request = hook.resume({
				runId: 'run-1',
				toolCallId: 'tc-1',
				resumeData: { approved: true },
			});
			await flushPromises();

			await hook.stopGenerating();
			await vi.advanceTimersByTimeAsync(30_000);
			await request;
			await flushPromises();

			expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
			expect(getChatMessagesMock).toHaveBeenCalled();
			expect(hook.isCancelling.value).toBe(false);
			expect(hook.isStreaming.value).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each(['start', 'resume'] as const)(
		'follows snapshots after %s disconnects and never resubmits',
		async (operation) => {
			vi.mocked(fetch).mockResolvedValue(
				makeInterruptedSseResponse([
					started,
					{ type: 'text-delta', id: 'live-only-id', delta: 'partial' },
				]),
			);
			const hook = buildHook('thread-1');
			getChatMessagesMock.mockResolvedValue({
				...running,
				messages: [
					{
						id: 'exec-1:assistant',
						executionId: 'exec-1',
						executionStatus: 'running',
						role: 'assistant',
						content: [{ type: 'text', text: 'authoritative snapshot' }],
					},
				],
			});
			if (operation === 'start') await hook.sendMessage('hello');
			else
				await hook.resume({ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } });
			await flushPromises();
			expect(hook.messages.value.map((message) => message.content)).toEqual([
				'authoritative snapshot',
			]);
			expect(hook.isStreaming.value).toBe(true);
			connectionState.isConnected = true;
			await flushPromises();
			expect(fetch).toHaveBeenCalledOnce();
		},
	);

	it('accepts a queued stop without adding a user bubble or claiming the foreground stream', async () => {
		vi.mocked(fetch).mockImplementation(async (_url, init) =>
			makeAbortableSseResponse(
				[{ type: 'message-queued', queueId: 'report', sessionId: 'thread-1' }],
				init?.signal ?? null,
			),
		);
		const hook = buildHook('thread-1');
		await hook.requestTaskStop(null);

		expect(fetch).toHaveBeenCalledWith(
			expect.stringContaining('/thread-1/task-cancellation/stream'),
			expect.objectContaining({ body: JSON.stringify({ planId: null }) }),
		);
		expect(hook.messages.value).toEqual([]);
		expect(hook.isStreaming.value).toBe(false);

		hook.detachStream();
	});

	it('leaves a rejected stop to the inline status', async () => {
		vi.mocked(fetch).mockResolvedValue(
			makeSseResponse([{ type: 'error', message: 'Stop failed' }], false),
		);
		const hook = buildHook('thread-1');

		await expect(hook.requestTaskStop(null)).rejects.toThrow('Could not confirm');
		expect(hook.messages.value).toEqual([]);
	});

	it('detaches the old reader on reload and leaves Stop to an explicit request', async () => {
		let signal: AbortSignal | null = null;
		vi.mocked(fetch).mockImplementation(async (_url, init) => {
			signal = init?.signal ?? null;
			return makeAbortableSseResponse([started], signal);
		});
		const old = buildHook('thread-1');
		const sending = old.sendMessage('hello');
		await flushPromises();
		old.detachStream();
		await sending;
		const reloaded = buildHook('thread-1');
		await reloaded.loadHistory();
		expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
		expect(reloaded.activeExecutionId.value).toBe('exec-1');
		expect(cancelAgentChatExecutionMock).not.toHaveBeenCalled();
		expect(fetch).toHaveBeenCalledOnce();
	});

	it.each(['start', 'steer'])(
		'does not accept or repeat a %s rejected as busy',
		async (operation) => {
			vi.mocked(fetch).mockResolvedValue(
				makeSseResponse([
					{
						type: 'error',
						errorCode: 'turn_already_running',
						message: 'A turn is already running.',
					},
				]),
			);
			const accepted = vi.fn();
			const hook = buildHook('thread-1');
			hook.messages.value = [
				{
					id: 'question',
					role: 'assistant',
					content: '',
					status: 'awaitingUser',
					interactive: {
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'tc-1',
						runId: 'run-1',
						input: { card: { components: [{ type: 'button', label: 'Yes', value: 'yes' }] } },
					},
				},
			];
			const outcome =
				operation === 'start'
					? await hook.sendMessage('keep my draft', undefined, accepted)
					: await hook.cancelAndSteer('keep my draft', accepted);
			expect(outcome).toBe('busy');
			await flushPromises();
			expect(accepted).not.toHaveBeenCalled();
			expect(hook.messages.value).toEqual([]);
			expect(hook.activeExecutionId.value).toBe('exec-1');
			expect(fetch).toHaveBeenCalledOnce();
		},
	);
});

describe('useAgentChatStream — queued submissions', () => {
	beforeEach(() => {
		pushListeners.length = 0;
		connectionState.isConnected = false;
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		cancelAgentChatExecutionMock.mockReset().mockResolvedValue({ cancelRequested: true });
		vi.stubGlobal('localStorage', { getItem: vi.fn(() => '') });
	});
	afterEach(() => vi.unstubAllGlobals());

	it('stops timing a turn when another execution starts before its terminal event', async () => {
		const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
		const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
		const fetchMock = vi.fn(async (_url, init: RequestInit) => {
			const id = String(streams.length + 1);
			const events: AgentSseEvent[] = [
				{ type: 'message-queued', queueId: id, sessionId: 'thread-1' },
			];
			if (id === '1') {
				events.push(
					{ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' },
					{ type: 'text-delta', id: 'reply', delta: 'First reply' },
				);
			}
			const stream = makeControllableSseResponse(events, init?.signal ?? null);
			streams.push(stream);
			return stream.response;
		});
		vi.stubGlobal('fetch', fetchMock);
		const hook = buildHook('thread-1');
		onTestFinished(() => {
			hook.detachStream();
			clock.mockRestore();
		});
		await hook.sendMessage('First');
		await hook.sendMessage('Next');
		expect(hook.messages.value.find(({ content }) => content === 'First reply')).toMatchObject({
			status: 'streaming',
			turnStartedAt: 1_000,
		});

		clock.mockReturnValue(5_000);
		streams[1].emit([{ type: 'execution-started', executionId: 'B', sessionId: 'thread-1' }]);
		await flushPromises();

		expect(hook.messages.value.find(({ content }) => content === 'First reply')).toMatchObject({
			status: 'success',
			turnStartedAt: 1_000,
			turnStoppedAt: 5_000,
		});
	});

	it('clears discarded backend messages without sending them again', async () => {
		const queued = { id: '2', message: 'Later', createdAt: new Date().toISOString() };
		const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
		const fetchMock = vi.fn(async (_url, init: RequestInit) => {
			const id = String(streams.length + 1);
			const events: AgentSseEvent[] = [
				{ type: 'message-queued', queueId: id, sessionId: 'thread-1' },
			];
			if (id === '1')
				events.push({ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' });
			const stream = makeControllableSseResponse(events, init.signal ?? null);
			streams.push(stream);
			return stream.response;
		});
		vi.stubGlobal('fetch', fetchMock);
		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		const hook = buildHook('thread-1');
		await hook.sendMessage('Run');
		getAgentChatQueueMock.mockResolvedValue({ items: [queued] });
		await hook.sendMessage('Later');
		await flushPromises();
		expect(hook.queuedMessages.value).toEqual([queued]);

		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		for (const listener of [...pushListeners])
			listener({
				type: 'agentMessageQueueUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-1' },
			});
		streams[1].close();
		await flushPromises();

		expect(hook.queuedMessages.value).toEqual([]);
		expect(hook.activeExecutionId.value).toBe('A');
		expect(hook.isSubmitting.value).toBe(false);
		expect(showQueueErrorMock).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		streams[0].close([
			{ type: 'finish', finishReason: 'cancelled' },
			{ type: 'done', executionId: 'A' },
		]);
		await flushPromises();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		hook.detachStream();
	});

	it('passes the queue item id to onAccepted when the message is queued', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				makeSseResponse([{ type: 'message-queued', queueId: 'q-7', sessionId: 'thread-1' }], false),
			),
		);
		const accepted = vi.fn();
		const hook = buildHook('thread-1');

		await hook.sendMessage('Hello', undefined, accepted);
		await flushPromises();

		expect(accepted).toHaveBeenCalledWith('q-7');
	});

	it('keeps the original request UUID and stream when another delivery completes as a duplicate', async () => {
		const clientId = 'c4b02d7b-2088-41ce-9c6b-faf8c7b83d8a';
		vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(clientId);
		let original: ReturnType<typeof makeControllableSseResponse>;
		let originalSignal: AbortSignal | null | undefined;
		const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init: RequestInit) =>
			makeSseResponse([{ type: 'done' }], false),
		);
		fetchMock.mockImplementationOnce(async (_url, init: RequestInit) => {
			originalSignal = init.signal;
			original = makeControllableSseResponse(
				[
					{ type: 'message-queued', queueId: '1', sessionId: 'thread-1' },
					{
						type: 'execution-started',
						executionId: 'A',
						sessionId: 'thread-1',
						inputMessageIds: ['canonical-input'],
					},
				],
				init.signal ?? null,
			);
			return original.response;
		});
		vi.stubGlobal('fetch', fetchMock);
		const hook = buildHook('thread-1');
		await hook.sendMessage('Hello');
		await flushPromises();
		expect(hook.messages.value.find(({ role }) => role === 'user')?.id).toBe('canonical-input');
		expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
			message: 'Hello',
			sessionId: 'thread-1',
			messageId: clientId,
		});
		const historyCalls = getChatMessagesMock.mock.calls.length;
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: 'A',
		});
		await hook.sendMessage('Hello again');
		await flushPromises();
		expect(JSON.parse(String(fetchMock.mock.calls[1][1].body)).messageId).not.toBe(clientId);
		expect(getChatMessagesMock.mock.calls.length).toBe(historyCalls);
		expect(hook.activeExecutionId.value).toBe('A');
		expect(hook.isStreaming.value).toBe(true);
		expect(hook.isSubmitting.value).toBe(false);
		expect(hook.fatalError.value).toBeNull();
		expect(originalSignal?.aborted).toBe(false);
		original!.emit([{ type: 'text-delta', id: 'reply', delta: 'Original reply' }]);
		await flushPromises();
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['Hello', 'Original reply']);
		getChatMessagesMock.mockResolvedValue({
			messages: [
				{ id: 'canonical-input', role: 'user', content: [{ type: 'text', text: 'Hello' }] },
				{
					id: 'A:assistant',
					role: 'assistant',
					content: [{ type: 'text', text: 'Original reply' }],
				},
			],
			openSuspensions: [],
			activeExecutionId: null,
		});
		original!.close([{ type: 'done', executionId: 'A' }]);
		await vi.waitFor(() =>
			expect(hook.messages.value.map(({ id }) => id)).toEqual(['canonical-input', 'A:assistant']),
		);
	});

	it('keeps the last queue without an error while queue refreshes fail and reloads it on reconnect', async () => {
		const queued = {
			id: '1',
			message: 'A',
			createdAt: new Date().toISOString(),
			steeringExecutionId: null,
		};
		getAgentChatQueueMock.mockResolvedValue({ items: [queued] });
		connectionState.isConnected = true;
		const hook = buildHook('thread-1');
		await hook.loadHistory();
		expect(hook.queuedMessages.value).toEqual([queued]);

		connectionState.isConnected = false;
		await flushPromises();
		getAgentChatQueueMock.mockRejectedValue(new Error("Can't connect to n8n."));
		for (let i = 0; i < 3; i++) {
			for (const listener of [...pushListeners])
				listener({
					type: 'agentMessageQueueUpdated',
					data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-1' },
				});
			await flushPromises();
		}

		expect(getAgentChatQueueMock.mock.calls.length).toBeGreaterThan(1);
		expect(showQueueErrorMock).not.toHaveBeenCalledWith(
			expect.anything(),
			'agents.chat.queue.loadError',
		);
		expect(hook.queuedMessages.value).toEqual([queued]);

		const refreshed = { ...queued, id: '2', message: 'B' };
		getAgentChatQueueMock.mockResolvedValue({ items: [refreshed] });
		connectionState.isConnected = true;
		await flushPromises();
		expect(hook.queuedMessages.value).toEqual([refreshed]);
	});

	it('keeps an accepted steer reserved when the queue refresh fails', async () => {
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: 'A',
		});
		getAgentChatQueueMock.mockResolvedValue({
			items: [
				{ id: '3', message: 'C', createdAt: new Date().toISOString(), steeringExecutionId: null },
			],
			steerableExecutionId: 'A',
		});
		const hook = buildHook('thread-1');
		await hook.loadHistory();
		getAgentChatQueueMock.mockRejectedValueOnce(new Error('Queue refresh failed'));

		await hook.steerQueuedMessage('3');

		expect(steerAgentQueuedMessageMock).toHaveBeenCalledOnce();
		expect(hook.steeringQueueIds.value.has('3')).toBe(false);
		expect(hook.queuedMessages.value[0]).toMatchObject({ id: '3', steeringExecutionId: 'A' });
		expect(hook.messages.value).toEqual([]);

		const history = Promise.withResolvers<AgentChatMessagesResponse>();
		getChatMessagesMock.mockReturnValueOnce(history.promise);
		getAgentChatQueueMock.mockResolvedValue({
			items: [
				{ id: '3', message: 'C', createdAt: new Date().toISOString(), steeringExecutionId: null },
			],
			steerableExecutionId: 'B',
		});
		for (const listener of [...pushListeners])
			listener({
				type: 'agentExecutionUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-1', executionId: 'A' },
			});
		await flushPromises();
		expect(hook.activeExecutionId.value).toBe('A');
		expect(hook.canSteer.value).toBe(false);
		expect(hook.messages.value).toEqual([]);

		history.resolve({
			messages: [
				{
					id: 'a-finished',
					executionId: 'A',
					executionStatus: 'success',
					role: 'assistant',
					content: [{ type: 'text', text: 'A finished' }],
				},
			],
			openSuspensions: [],
			activeExecutionId: 'B',
		});
		await flushPromises();
		expect(hook.queuedMessages.value).toEqual([
			expect.objectContaining({ id: '3', message: 'C', steeringExecutionId: null }),
		]);
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['A finished']);
		expect(hook.activeExecutionId.value).toBe('B');
		expect(hook.canSteer.value).toBe(true);
	});

	it.each([false, true])(
		'adds a consumed message inside A without changing ownership (late acceptance: %s)',
		async (lateAcceptance) => {
			const pending = [
				{ id: '2', message: 'B', createdAt: new Date().toISOString(), steeringExecutionId: null },
				{ id: '3', message: 'C', createdAt: new Date().toISOString(), steeringExecutionId: null },
			];
			const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
			const signals: Array<AbortSignal | null> = [];
			vi.stubGlobal(
				'fetch',
				vi.fn(async (_url, init: RequestInit) => {
					const id = String(streams.length + 1);
					const events: AgentSseEvent[] = [];
					if (id !== '3' || !lateAcceptance)
						events.push({ type: 'message-queued', queueId: id, sessionId: 'thread-1' });
					if (id === '1')
						events.push({ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' });
					const stream = makeControllableSseResponse(events, null);
					streams.push(stream);
					signals.push(init.signal ?? null);
					return stream.response;
				}),
			);
			const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
			onTestFinished(() => clock.mockRestore());
			const hook = buildHook('thread-1');
			// The card is stale after a remote resume and has not refreshed in this tab.
			hook.messages.value = [
				{
					id: 'old-question',
					role: 'assistant',
					content: 'Old question',
					status: 'awaitingUser',
					interactive: {
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'old-tool-call',
						runId: 'old-run',
						input: { card: { components: [{ type: 'button', label: 'Yes', value: 'yes' }] } },
					},
				},
			];
			await hook.sendMessage('A');
			getAgentChatQueueMock.mockResolvedValue({ items: pending, steerableExecutionId: 'A' });
			await hook.sendMessage('B');
			const submitted = hook.sendMessage('C');
			await flushPromises();
			expect(hook.canSteer.value).toBe(true);
			steerAgentQueuedMessageMock.mockImplementationOnce(async () => {
				getAgentChatQueueMock.mockResolvedValue({
					items: [pending[0], { ...pending[1], steeringExecutionId: 'A' }],
					steerableExecutionId: 'A',
				});
			});
			await hook.steerQueuedMessage('3');
			expect(steerAgentQueuedMessageMock).toHaveBeenCalledWith(
				expect.anything(),
				'p1',
				'a1',
				'thread-1',
				'3',
				{ executionId: 'A' },
				'chat',
			);
			expect(hook.queuedMessages.value[1].steeringExecutionId).toBe('A');
			expect(hook.messages.value.map(({ content }) => content)).toEqual(['Old question', 'A']);
			const steered: AgentSseEvent = {
				type: 'message-steered',
				queueId: '3',
				executionId: 'A',
				message: {
					id: 'stable-c',
					role: 'user',
					content: [{ type: 'text', text: 'C' }],
					executionId: 'A',
				},
			};
			getAgentChatQueueMock.mockResolvedValue({ items: [pending[0]], steerableExecutionId: 'A' });
			streams[0].emit([{ type: 'text-delta', id: 'before', delta: 'before' }]);
			await flushPromises();
			clock.mockReturnValue(61_000);
			streams[0].emit([
				steered,
				{ type: 'text-delta', id: 'after', delta: 'after' },
				steered,
				{ type: 'text-delta', id: 'after', delta: ' again' },
			]);
			await flushPromises();
			if (lateAcceptance)
				streams[2].emit([{ type: 'message-queued', queueId: '3', sessionId: 'thread-1' }]);
			await submitted;
			await flushPromises();
			streams[2].close([{ type: 'done', executionId: 'A' }]);
			expect(hook.messages.value.map(({ content }) => content)).toEqual([
				'Old question',
				'A',
				'before',
				'C',
				'after again',
			]);
			expect(hook.messages.value[3].id).toBe('stable-c');
			expect(hook.messages.value[2]).toMatchObject({ turnStartedAt: 1_000, turnStoppedAt: 61_000 });
			expect(hook.messages.value[4].turnStartedAt).toBe(61_000);
			expect(hook.messages.value[4].turnStoppedAt).toBeUndefined();
			expect(hook.queuedMessages.value.map(({ id }) => id)).toEqual(['2']);
			expect(signals[2]?.aborted).toBe(true);
			expect(signals[0]?.aborted).toBe(false);
			expect(hook.activeExecutionId.value).toBe('A');
			await hook.stopGenerating();
			expect(cancelAgentChatExecutionMock.mock.calls.at(-1)?.[4]).toBe('A');
			streams[0].close();
			streams[1].close();
		},
	);

	it('restores consumed input and reserved rows from the server without submitting them again', async () => {
		getChatMessagesMock.mockResolvedValue({
			messages: [
				{ id: 'a', role: 'user', executionId: 'A', content: [{ type: 'text', text: 'A' }] },
				{
					id: 'a-before',
					role: 'assistant',
					executionId: 'A',
					content: [{ type: 'text', text: 'before' }],
				},
				{ id: 'stable-c', role: 'user', executionId: 'A', content: [{ type: 'text', text: 'C' }] },
			],
			openSuspensions: [],
			activeExecutionId: 'A',
		});
		getAgentChatQueueMock.mockResolvedValue({
			items: [
				{ id: '4', message: 'D', createdAt: new Date().toISOString(), steeringExecutionId: 'A' },
			],
			steerableExecutionId: 'A',
		});
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		const hook = buildHook('thread-1');
		await hook.loadHistory();
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['A', 'before', 'C']);
		expect(hook.queuedMessages.value[0]).toMatchObject({ id: '4', steeringExecutionId: 'A' });
		expect(hook.activeExecutionId.value).toBe('A');
		expect(fetch).not.toHaveBeenCalled();
	});

	it('keeps B and C out of the conversation, stops only A, and removes pending C', async () => {
		const pending = [
			{ id: '2', message: 'B', createdAt: new Date().toISOString() },
			{ id: '3', message: 'C', createdAt: new Date().toISOString() },
		];
		const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
		const signals: Array<AbortSignal | null> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				const id = String(streams.length + 1);
				const events: AgentSseEvent[] = [
					{ type: 'message-queued', queueId: id, sessionId: 'thread-1' },
				];
				if (id === '1')
					events.push({ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' });
				const stream = makeControllableSseResponse(events, init.signal ?? null);
				streams.push(stream);
				signals.push(init.signal ?? null);
				return stream.response;
			}),
		);
		const hook = buildHook('thread-1');
		await hook.sendMessage('A');
		getAgentChatQueueMock.mockResolvedValue({ items: pending });
		await hook.sendMessage('B');
		await hook.sendMessage('C');
		await flushPromises();
		expect(hook.queuedMessages.value.map(({ message }) => message)).toEqual(['B', 'C']);
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['A']);
		expect(hook.isSubmitting.value).toBe(false);

		const stopped = Promise.withResolvers<{ cancelRequested: boolean }>();
		cancelAgentChatExecutionMock.mockReturnValueOnce(stopped.promise);
		const stop = hook.stopGenerating();
		getAgentChatQueueMock.mockResolvedValue({ items: [pending[1]] });
		streams[1].emit([{ type: 'execution-started', executionId: 'B', sessionId: 'thread-1' }]);
		await flushPromises();
		streams[0].close([{ type: 'done', executionId: 'A' }]);
		stopped.resolve({ cancelRequested: true });
		await stop;
		await flushPromises();
		expect(hook.activeExecutionId.value).toBe('B');
		expect(hook.isStreaming.value).toBe(true);
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['A', 'B']);
		expect(hook.queuedMessages.value.map(({ message }) => message)).toEqual(['C']);
		expect(cancelAgentChatExecutionMock.mock.calls.map((args) => args[4])).toEqual(['A']);

		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		await hook.removeQueuedMessage('3');
		await flushPromises();
		expect(hook.queuedMessages.value).toEqual([]);
		expect(signals[2]?.aborted).toBe(true);
		expect(signals[1]?.aborted).toBe(false);
		expect(hook.activeExecutionId.value).toBe('B');
		streams[1].close([{ type: 'done', executionId: 'B' }]);
	});

	it.each([
		{ settled: false, unavailable: false },
		{ settled: true, unavailable: false },
		{ settled: false, unavailable: true },
	])(
		'ignores an older start with a stale queue (B settled: $settled, history unavailable: $unavailable)',
		async ({ settled, unavailable }) => {
			const queued = { id: '1', message: 'A', createdAt: new Date().toISOString() };
			getAgentChatQueueMock.mockResolvedValue({ items: [queued] });
			const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
			const signals: Array<AbortSignal | null> = [];
			vi.stubGlobal(
				'fetch',
				vi.fn(async (_url, init: RequestInit) => {
					const id = String(streams.length + 1);
					// Deliver A's buffered events even after the request is detached.
					const stream = makeControllableSseResponse(
						[{ type: 'message-queued', queueId: id, sessionId: 'thread-1' }],
						id === '1' ? null : (init.signal ?? null),
					);
					streams.push(stream);
					signals.push(init.signal ?? null);
					return stream.response;
				}),
			);
			const hook = buildHook('thread-1');
			await hook.sendMessage('A');
			await hook.sendMessage('B');
			getChatMessagesMock.mockResolvedValue({
				messages: [],
				openSuspensions: [],
				activeExecutionId: 'B',
			});
			streams[1].emit([{ type: 'execution-started', executionId: 'B', sessionId: 'thread-1' }]);
			await flushPromises();
			expect(hook.queuedMessages.value).toEqual([queued]);
			if (settled) {
				getChatMessagesMock.mockResolvedValue({
					messages: [],
					openSuspensions: [],
					activeExecutionId: null,
				});
				streams[1].close([{ type: 'done', executionId: 'B' }]);
				await flushPromises();
			}
			if (unavailable) getChatMessagesMock.mockRejectedValueOnce(new Error('History unavailable'));
			streams[0].emit([{ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' }]);
			await flushPromises();
			expect(signals[0]?.aborted).toBe(true);
			expect(hook.activeExecutionId.value).toBe(settled ? null : 'B');
			if (!settled) {
				streams[1].emit([{ type: 'text-delta', id: 'b-text', delta: 'B output' }]);
				await flushPromises();
				expect(hook.messages.value.map(({ content }) => content)).toEqual(['B', 'B output']);
				await hook.stopGenerating();
				expect(cancelAgentChatExecutionMock.mock.lastCall?.[4]).toBe('B');
			}
			streams[0].close();
			hook.detachStream();
		},
	);

	it.each([false, true])(
		'ignores a delayed ownership response after C starts (history recovery: %s)',
		async (recovered) => {
			const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
			const fetchMock = vi.fn(async (_url, init: RequestInit) => {
				const stream = makeControllableSseResponse(
					[{ type: 'message-queued', queueId: String(streams.length + 1), sessionId: 'thread-1' }],
					init.signal ?? null,
				);
				streams.push(stream);
				return stream.response;
			});
			vi.stubGlobal('fetch', fetchMock);
			const hook = buildHook('thread-1');
			await hook.sendMessage('A');
			await hook.sendMessage('B');
			streams[1].emit([{ type: 'execution-started', executionId: 'B', sessionId: 'thread-1' }]);
			await flushPromises();
			await hook.sendMessage('C');
			if (recovered) {
				streams[1].close([{ type: 'done', executionId: 'B' }]);
				await flushPromises();
			}

			const validation = Promise.withResolvers<AgentChatMessagesResponse>();
			getChatMessagesMock.mockReturnValueOnce(validation.promise);
			streams[0].emit([{ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' }]);
			await flushPromises();
			expect(hook.activeExecutionId.value).toBe(recovered ? null : 'B');

			getChatMessagesMock.mockResolvedValue({
				messages: ['B', 'C'].map((text) => ({
					id: text,
					executionId: text,
					role: 'user',
					content: [{ type: 'text', text }],
				})),
				openSuspensions: [],
				activeExecutionId: 'C',
			});
			if (recovered) hook.refresh();
			else
				streams[2].emit([{ type: 'execution-started', executionId: 'C', sessionId: 'thread-1' }]);
			await flushPromises();
			validation.resolve({ messages: [], openSuspensions: [], activeExecutionId: 'A' });
			await flushPromises();
			expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true);
			expect(hook.activeExecutionId.value).toBe('C');
			if (recovered)
				streams[2].emit([{ type: 'execution-started', executionId: 'C', sessionId: 'thread-1' }]);
			streams[2].emit([{ type: 'text-delta', id: 'c-text', delta: 'C output' }]);
			await flushPromises();
			expect(hook.messages.value.map(({ content }) => content)).toEqual(['B', 'C', 'C output']);
			await hook.stopGenerating();
			expect(cancelAgentChatExecutionMock.mock.lastCall?.[4]).toBe('C');
			hook.detachStream();
		},
	);

	it('stops validating a delayed start after repeated ownership changes', async () => {
		const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
		const fetchMock = vi.fn(async (_url, init: RequestInit) => {
			const executionId = ['A', 'B', 'C', 'D', 'E'][streams.length];
			const event: AgentSseEvent =
				streams.length < 2
					? { type: 'message-queued', queueId: executionId, sessionId: 'thread-1' }
					: { type: 'execution-started', executionId, sessionId: 'thread-1' };
			const stream = makeControllableSseResponse([event], init.signal ?? null);
			streams.push(stream);
			return stream.response;
		});
		vi.stubGlobal('fetch', fetchMock);
		const hook = buildHook('thread-1');
		await hook.sendMessage('A');
		await hook.sendMessage('B');
		streams[1].emit([{ type: 'execution-started', executionId: 'B', sessionId: 'thread-1' }]);
		await flushPromises();

		let validation = Promise.withResolvers<AgentChatMessagesResponse>();
		getChatMessagesMock.mockReturnValueOnce(validation.promise);
		streams[0].emit([{ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' }]);
		await flushPromises();
		for (const executionId of ['C', 'D', 'E']) {
			await hook.sendMessage(executionId);
			const nextValidation = Promise.withResolvers<AgentChatMessagesResponse>();
			getChatMessagesMock.mockReturnValueOnce(nextValidation.promise);
			validation.resolve({ messages: [], openSuspensions: [], activeExecutionId: 'A' });
			await flushPromises();
			expect(hook.activeExecutionId.value).toBe(executionId);
			validation = nextValidation;
		}

		expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true);
		streams[4].emit([{ type: 'text-delta', id: 'e-text', delta: 'E output' }]);
		await flushPromises();
		expect(hook.messages.value.map(({ content }) => content)).toEqual([
			'B',
			'C',
			'D',
			'E',
			'E output',
		]);
		await hook.stopGenerating();
		expect(cancelAgentChatExecutionMock.mock.lastCall?.[4]).toBe('E');
		hook.detachStream();
	});

	it('handles start before acceptance and preserves the original stream after a removal conflict', async () => {
		let stream: ReturnType<typeof makeControllableSseResponse>;
		const signals: Array<AbortSignal | null> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				signals.push(init.signal ?? null);
				stream = makeControllableSseResponse(
					[
						{ type: 'execution-started', executionId: 'A', sessionId: 'thread-1' },
						{ type: 'message-queued', queueId: '1', sessionId: 'thread-1' },
					],
					init.signal ?? null,
				);
				return stream.response;
			}),
		);
		const accepted = vi.fn();
		const hook = buildHook('thread-1');
		await hook.sendMessage('A', undefined, accepted);
		await flushPromises();
		expect(accepted).toHaveBeenCalledOnce();
		expect(hook.queuedMessages.value).toEqual([]);
		expect(hook.messages.value.filter(({ role }) => role === 'user')).toHaveLength(1);
		removeAgentQueuedMessageMock.mockRejectedValueOnce({ httpStatusCode: 409 });
		await hook.removeQueuedMessage('1');
		expect(signals[0]?.aborted).toBe(false);
		expect(hook.activeExecutionId.value).toBe('A');
		expect(cancelAgentChatExecutionMock).not.toHaveBeenCalled();
		hook.detachStream();
	});

	it('bounds waiting connections and keeps approval and history recovery available', async () => {
		const queued = { id: '2', message: 'Later', createdAt: new Date().toISOString() };
		const signals: Array<AbortSignal | null> = [];
		getAgentChatQueueMock.mockResolvedValue({ items: [queued] });
		const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
			if (url.endsWith('/resume'))
				return makeSseResponse([
					{ type: 'execution-started', executionId: 'resumed', sessionId: 'thread-1' },
					{ type: 'done', executionId: 'resumed' },
				]);
			signals.push(init.signal ?? null);
			return makeAbortableSseResponse(
				[{ type: 'message-queued', queueId: String(signals.length), sessionId: 'thread-1' }],
				init.signal ?? null,
			);
		});
		vi.stubGlobal('fetch', fetchMock);
		const hook = buildHook('thread-1');
		for (let i = 0; i < 8; i++) {
			const accepted = vi.fn();
			await hook.sendMessage('Later', undefined, accepted);
			await flushPromises();
			expect(accepted).toHaveBeenCalledOnce();
			expect(signals.filter((signal) => !signal?.aborted).length).toBeLessThanOrEqual(2);
		}
		expect(hook.isStreaming.value).toBe(false);
		getChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'prior',
					role: 'assistant',
					content: [{ type: 'text', text: 'Waiting for approval' }],
				},
			],
			openSuspensions: [],
			activeExecutionId: null,
		});
		hook.refresh();
		await flushPromises();
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['Waiting for approval']);
		expect(
			await hook.resume({ runId: 'approval', toolCallId: 'tc-1', resumeData: { approved: true } }),
		).toBe('sent');
		expect(fetchMock.mock.lastCall?.[0]).toMatch(/\/resume$/);
		expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(false);
		expect(hook.queuedMessages.value).toEqual([queued]);
		hook.detachStream();
	});

	it.each(['http', 'sse', 'disconnect', 'misconfigured'])(
		'keeps the draft unaccepted after an intake %s failure',
		async (failure) => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => {
					if (failure === 'http') return new Response(null, { status: 503 });
					if (failure === 'disconnect') throw new Error('Disconnected');
					if (failure === 'misconfigured')
						return makeSseResponse(
							[
								{
									type: 'error',
									message: 'Missing model',
									errorCode: 'agent_misconfigured',
									missing: ['model'],
								},
							],
							false,
						);
					return makeSseResponse([{ type: 'error', message: 'Cannot accept message' }], false);
				}),
			);
			const accepted = vi.fn();
			const hook = buildHook('thread-1');
			await hook.sendMessage('Keep this draft', undefined, accepted);
			await flushPromises();
			expect(accepted).not.toHaveBeenCalled();
			expect(hook.isSubmitting.value).toBe(false);
			if (failure === 'misconfigured')
				expect(hook.fatalError.value).toEqual({ message: 'Missing model', missing: ['model'] });
			expect(hook.messages.value).toEqual([]);
			expect(hook.queuedMessages.value).toEqual([]);
		},
	);

	it('shows the accepted edit on start even when the waiting stream and queue snapshot have old text', async () => {
		const item = { id: '1', message: 'original', createdAt: new Date().toISOString() };
		getAgentChatQueueMock.mockResolvedValue({ items: [item] });
		updateAgentQueuedMessageMock.mockResolvedValueOnce(undefined);
		let stream: ReturnType<typeof makeControllableSseResponse>;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				stream = makeControllableSseResponse(
					[{ type: 'message-queued', queueId: '1', sessionId: 'thread-1' }],
					init.signal ?? null,
				);
				return stream.response;
			}),
		);
		const hook = buildHook('thread-1');
		await hook.sendMessage('original');
		expect(await hook.updateQueuedMessage('1', 'edited')).toBe('updated');
		expect(updateAgentQueuedMessageMock).toHaveBeenLastCalledWith(
			expect.anything(),
			'p1',
			'a1',
			'thread-1',
			'1',
			{ message: 'edited' },
			'chat',
		);
		stream!.emit([
			{
				type: 'execution-started',
				executionId: 'A',
				inputMessageIds: ['stored-input'],
				sessionId: 'thread-1',
				message: 'edited in another tab',
			},
		]);
		await flushPromises();
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['edited in another tab']);
		expect(hook.messages.value[0].id).toBe('stored-input');
		hook.detachStream();
	});

	it.each([404, 409, 500])(
		'reports edit failure %i without replacing the queued input',
		async (status) => {
			const item = { id: '1', message: 'original', createdAt: new Date().toISOString() };
			getAgentChatQueueMock.mockResolvedValue({ items: [item] });
			updateAgentQueuedMessageMock.mockRejectedValueOnce({ httpStatusCode: status });
			const hook = buildHook('thread-1');
			await hook.loadHistory();
			expect(await hook.updateQueuedMessage('1', 'unsaved')).toBe(
				status === 500 ? 'failed' : 'unavailable',
			);
			expect(hook.queuedMessages.value).toEqual([item]);
		},
	);

	it('keeps live output once after reordering, history recovery, and timeline updates', async () => {
		const items = ['A', 'B'].map((message, index) => ({
			id: String(index + 1),
			message,
			createdAt: new Date().toISOString(),
		}));
		getAgentChatQueueMock.mockResolvedValue({ items });
		const streams: Array<ReturnType<typeof makeControllableSseResponse>> = [];
		const fetchMock = vi.fn(async (_url, init: RequestInit) => {
			const event: AgentSseEvent =
				streams.length === 0
					? { type: 'execution-started', executionId: 'active', sessionId: 'thread-1' }
					: { type: 'message-queued', queueId: String(streams.length), sessionId: 'thread-1' };
			const stream = makeControllableSseResponse([event], init.signal ?? null);
			streams.push(stream);
			return stream.response;
		});
		vi.stubGlobal('fetch', fetchMock);
		const hook = buildHook('thread-1');
		await hook.sendMessage('Current turn');
		await hook.sendMessage('A');
		await hook.sendMessage('B');
		await flushPromises();
		const saved = Promise.withResolvers<void>();
		reorderAgentQueuedMessageMock.mockReturnValueOnce(saved.promise);
		const reordering = hook.reorderQueuedMessage('1', '2', ['1', '2']);
		expect(reorderAgentQueuedMessageMock).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'a1',
			'thread-1',
			'1',
			{ targetQueueId: '2', expectedQueueIds: ['1', '2'] },
			'chat',
		);
		expect(hook.isReorderingQueue.value).toBe(true);
		expect(hook.queuedMessages.value.map(({ id }) => id)).toEqual(['1', '2']);
		getAgentChatQueueMock.mockResolvedValue({ items: [items[1], items[0]] });
		saved.resolve();
		await reordering;
		expect(hook.queuedMessages.value.map(({ id }) => id)).toEqual(['2', '1']);
		expect(hook.isReorderingQueue.value).toBe(false);
		expect(hook.activeExecutionId.value).toBe('active');
		expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(false);

		getAgentChatQueueMock.mockResolvedValue({ items: [items[0]] });
		streams[2].emit([
			{ type: 'execution-started', executionId: 'B', sessionId: 'thread-1' },
			{ type: 'text-delta', id: 'b-text', delta: 'B output' },
		]);
		await flushPromises();
		expect(fetchMock.mock.calls[1][1].signal?.aborted).toBe(false);
		expect(hook.activeExecutionId.value).toBe('B');
		expect(hook.queuedMessages.value.map(({ id }) => id)).toEqual(['1']);
		expect(hook.messages.value.map(({ content }) => content)).toEqual([
			'Current turn',
			'B',
			'B output',
		]);

		const recovered: AgentChatMessagesResponse = {
			messages: ['Current turn', 'B', 'B output', 'A'].map((text, index) => ({
				id: `saved-${index}`,
				role: index === 2 ? 'assistant' : 'user',
				executionId: ['active', 'B', 'B', 'A'][index],
				content: [{ type: 'text', text }],
			})),
			openSuspensions: [],
			activeExecutionId: 'A',
		};
		getChatMessagesMock.mockResolvedValue(recovered);
		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		streams[2].close([{ type: 'done', executionId: 'B' }]);
		await flushPromises();
		const validation = Promise.withResolvers<AgentChatMessagesResponse>();
		getChatMessagesMock.mockReturnValueOnce(validation.promise);
		streams[1].emit([
			{
				type: 'execution-started',
				executionId: 'A',
				sessionId: 'thread-1',
				inputMessageIds: ['saved-3'],
			},
			{ type: 'text-delta', id: 'a-text', delta: 'A output' },
		]);
		await flushPromises();
		getChatMessagesMock.mockResolvedValue({
			...recovered,
			messages: [
				...recovered.messages,
				{
					id: 'a-partial',
					role: 'assistant',
					executionId: 'A',
					content: [{ type: 'text', text: 'A out' }],
				},
			],
		});
		for (let update = 0; update < 3; update++) {
			for (const listener of [...pushListeners])
				listener({
					type: 'agentExecutionUpdated',
					data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-1', executionId: 'A' },
				});
			await flushPromises();
		}
		expect(hook.messages.value.at(-1)?.content).toBe('A out');
		getChatMessagesMock.mockReturnValue(Promise.withResolvers<AgentChatMessagesResponse>().promise);
		validation.resolve(recovered);
		await flushPromises();
		streams[1].emit([{ type: 'text-delta', id: 'a-text', delta: ' continues' }]);
		await flushPromises();
		expect(hook.activeExecutionId.value).toBe('A');
		expect(hook.queuedMessages.value).toEqual([]);
		expect(hook.messages.value.map(({ content }) => content)).toEqual([
			'Current turn',
			'B',
			'B output',
			'A',
			'A output continues',
		]);
		expect(hook.messages.value[3].id).toBe('saved-3');
		await hook.stopGenerating();
		expect(cancelAgentChatExecutionMock.mock.lastCall?.[4]).toBe('A');
		hook.detachStream();
	});

	it('keeps a new session reorder busy when the previous session refresh completes', async () => {
		const stale = Promise.withResolvers<{ items: [] }>();
		getAgentChatQueueMock.mockReturnValueOnce(stale.promise);
		const scope = effectScope();
		hookScopes.push(scope);
		const threadId = ref('thread-1');
		const hook = scope.run(() =>
			useAgentChatStream({ projectId: ref('p1'), agentId: ref('a1'), continueSessionId: threadId }),
		)!;
		const first = hook.reorderQueuedMessage('1', '2', ['1', '2']);
		await flushPromises();
		threadId.value = 'thread-2';
		await flushPromises();
		const saved = Promise.withResolvers<void>();
		reorderAgentQueuedMessageMock.mockReturnValueOnce(saved.promise);
		const second = hook.reorderQueuedMessage('3', '4', ['3', '4']);
		stale.resolve({ items: [] });
		await first;
		expect(hook.isReorderingQueue.value).toBe(true);
		saved.resolve();
		await second;
		expect(hook.isReorderingQueue.value).toBe(false);
	});

	it.each([
		[409, 'agents.chat.queue.reorderUnavailable'],
		[500, 'agents.chat.queue.reorderError'],
	])('refreshes the queue and explains reorder failure %i', async (status, errorKey) => {
		const item = { id: '2', message: 'Still pending', createdAt: new Date().toISOString() };
		getAgentChatQueueMock.mockResolvedValue({ items: [item] });
		const error = { httpStatusCode: status };
		reorderAgentQueuedMessageMock.mockRejectedValueOnce(error);
		const hook = buildHook('thread-1');
		await hook.reorderQueuedMessage('1', '2', ['1', '2']);
		expect(hook.queuedMessages.value).toEqual([item]);
		expect(hook.isReorderingQueue.value).toBe(false);
		expect(showQueueErrorMock).toHaveBeenCalledWith(error, errorKey);
	});

	it('restores pending inputs after reload and ignores a queue snapshot invalidated by removal', async () => {
		const item = { id: '1', message: 'Queued', createdAt: new Date().toISOString() };
		getAgentChatQueueMock.mockResolvedValue({ items: [item] });
		const hook = buildHook('thread-1');
		await hook.loadHistory();
		expect(hook.queuedMessages.value).toEqual([item]);
		const stale = Promise.withResolvers<{ items: (typeof item)[] }>();
		getAgentChatQueueMock.mockReturnValueOnce(stale.promise).mockResolvedValue({ items: [] });
		hook.refresh();
		await flushPromises();
		await hook.removeQueuedMessage('1');
		stale.resolve({ items: [item] });
		await flushPromises();
		expect(hook.queuedMessages.value).toEqual([]);
		expect(hook.messages.value).toEqual([]);
	});
});

describe('useAgentChatStream — system channel', () => {
	beforeEach(() => {
		pushListeners.length = 0;
		connectionState.isConnected = false;
		getChatMessagesMock.mockReset().mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		getTestChatMessagesMock.mockReset();
		getAgentChatQueueMock.mockReset().mockResolvedValue({ items: [] });
		vi.stubGlobal('localStorage', { getItem: vi.fn(() => '') });
	});
	afterEach(() => vi.unstubAllGlobals());

	it('starts a new session in the project of the query', async () => {
		globalThis.fetch = vi.fn(async () => makeSseResponse([{ type: 'done' }])) as typeof fetch;

		const hook = buildHook('thread-1', { channel: ref('system'), newSession: ref(true) });
		await hook.sendMessage('hi');
		await flushPromises();

		expect(fetch).toHaveBeenCalledWith(
			'http://localhost:5678/agents/system/a1/chat?projectId=p1',
			expect.objectContaining({
				body: expect.stringContaining('"sessionId":"thread-1"'),
			}),
		);
	});

	it('omits the project when it continues an existing session', async () => {
		globalThis.fetch = vi.fn(async () => makeSseResponse([{ type: 'done' }])) as typeof fetch;

		const hook = buildHook('thread-1', { channel: ref('system') });
		await hook.sendMessage('hi');
		await flushPromises();

		expect(fetch).toHaveBeenCalledWith(
			'http://localhost:5678/agents/system/a1/chat',
			expect.objectContaining({
				body: expect.stringContaining('"sessionId":"thread-1"'),
			}),
		);
	});

	it('does not fall back to the builder test chat without a session', async () => {
		const hook = buildHook(undefined, { channel: ref('system') });
		await hook.loadHistory();

		expect(getTestChatMessagesMock).not.toHaveBeenCalled();
		expect(hook.messages.value).toEqual([]);
	});
});

describe('useAgentChatStream — n8n Chat channel', () => {
	beforeEach(() => {
		pushListeners.length = 0;
		connectionState.isConnected = false;
		getChatMessagesMock.mockReset().mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		getTestChatMessagesMock.mockReset();
		getAgentChatQueueMock.mockReset().mockResolvedValue({ items: [] });
		cancelAgentChatExecutionMock.mockReset().mockResolvedValue({ cancelRequested: true });
		cancelAgentChatRunMock.mockReset().mockResolvedValue({ cancelled: true });
		steerAgentQueuedMessageMock.mockReset().mockResolvedValue(undefined);
		vi.stubGlobal('localStorage', { getItem: vi.fn(() => '') });
	});
	afterEach(() => vi.unstubAllGlobals());

	function buildN8nChatHook(continueSessionId?: string) {
		return buildHook(continueSessionId, { channel: ref('n8n-chat') });
	}

	it('posts a new message to n8n-chat instead of chat', async () => {
		globalThis.fetch = vi.fn(async () => makeSseResponse([{ type: 'done' }])) as typeof fetch;

		const hook = buildN8nChatHook();
		await hook.sendMessage('hi');
		await flushPromises();

		expect(fetch).toHaveBeenCalledWith(
			'http://localhost:5678/projects/p1/agents/v2/a1/n8n-chat',
			expect.anything(),
		);
	});

	it('posts a resume to n8n-chat/resume instead of chat/resume', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				makeSseResponse([
					{
						type: 'tool-call',
						toolCallId: 'tc-1',
						toolName: 'calculator',
						input: { input: '2 + 2' },
					},
					{
						type: 'tool-call-suspended',
						payload: {
							toolCallId: 'tc-1',
							runId: 'run-1',
							toolName: 'calculator',
							input: { type: 'approval', toolName: 'calculator', args: {} },
						},
					},
					{ type: 'done' },
				]),
			)
			.mockResolvedValueOnce(makeSseResponse([{ type: 'done' }]));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildN8nChatHook();
		await hook.sendMessage('calculate 2 + 2');
		await flushPromises();
		await hook.resume({ runId: 'run-1', toolCallId: 'tc-1', resumeData: { approved: true } });

		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			'http://localhost:5678/projects/p1/agents/v2/a1/n8n-chat/resume',
			expect.anything(),
		);
	});

	it('loads history and queue, and routes queue removal, through the n8n-chat channel', async () => {
		const hook = buildN8nChatHook('thread-1');
		await hook.loadHistory();

		expect(getChatMessagesMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'n8n-chat',
			{ limit: 20 },
		);
		expect(getAgentChatQueueMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'n8n-chat',
		);

		await hook.removeQueuedMessage('q1');
		expect(removeAgentQueuedMessageMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			'thread-1',
			'q1',
			'n8n-chat',
		);
	});

	it('reorders on the n8n-chat channel, routed through the n8n-chat queue route', async () => {
		getAgentChatQueueMock.mockResolvedValue({
			items: [
				{ id: 'q1', message: 'one', createdAt: new Date().toISOString() },
				{ id: 'q2', message: 'two', createdAt: new Date().toISOString() },
			],
		});
		const hook = buildN8nChatHook('thread-1');
		await hook.loadHistory();

		await hook.reorderQueuedMessage('q1', 'q2', ['q1', 'q2']);
		expect(reorderAgentQueuedMessageMock).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'a1',
			'thread-1',
			'q1',
			{ targetQueueId: 'q2', expectedQueueIds: ['q1', 'q2'] },
			'n8n-chat',
		);
	});

	it('skips the history fetch entirely for a fresh n8n Chat with no thread', async () => {
		const hook = buildN8nChatHook();
		await hook.loadHistory();

		expect(getChatMessagesMock).not.toHaveBeenCalled();
		expect(getTestChatMessagesMock).not.toHaveBeenCalled();
		expect(hook.messages.value).toEqual([]);
	});

	it('offers steer and calls the n8n-chat steer route for a steerable execution', async () => {
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: 'exec-1',
		});
		getAgentChatQueueMock.mockResolvedValue({
			items: [{ id: 'q1', message: 'queued', createdAt: new Date().toISOString() }],
			steerableExecutionId: 'exec-1',
		});
		const hook = buildN8nChatHook('thread-1');
		await hook.loadHistory();

		expect(hook.canSteer.value).toBe(true);

		await hook.steerQueuedMessage('q1');
		expect(steerAgentQueuedMessageMock).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'a1',
			'thread-1',
			'q1',
			{ executionId: 'exec-1' },
			'n8n-chat',
		);
	});
});

describe('useAgentChatStream — client context', () => {
	let originalFetch: typeof fetch;

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		getTestChatMessagesMock.mockReset();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.restoreAllMocks();
	});

	function mockChatFetch() {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
			makeSseResponse([{ type: 'done' }]),
		);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const sentBody = () => {
			const init = fetchMock.mock.calls[0]?.[1];
			return JSON.parse(String(init?.body)) as Record<string, unknown>;
		};
		return { fetchMock, sentBody };
	}

	it('sends the client context with the message when it is set', async () => {
		const { fetchMock, sentBody } = mockChatFetch();
		const hook = buildHook();

		await hook.sendMessage('hello', undefined, undefined, { timeZone: 'Europe/Helsinki' });
		await flushPromises();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(sentBody()).toEqual({
			message: 'hello',
			clientContext: { timeZone: 'Europe/Helsinki' },
		});
	});

	it('leaves the client context out of the request body when it is not set', async () => {
		const { fetchMock, sentBody } = mockChatFetch();
		const hook = buildHook();

		await hook.sendMessage('hello');
		await flushPromises();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(sentBody()).toEqual({ message: 'hello' });
		expect(sentBody()).not.toHaveProperty('clientContext');
	});

	it('gives the sent message the references that the host reads from its client context', async () => {
		mockChatFetch();
		const references = [{ type: 'workflow', id: 'wf-1' }];
		const messageReferences = vi.fn(() => references);
		const hook = buildHook('thread-1', { newSession: ref(true), messageReferences });
		const clientContext = { attachments: references };

		void hook.sendMessage('hello', undefined, undefined, clientContext);

		expect(messageReferences).toHaveBeenCalledWith(clientContext);
		expect(hook.messages.value[0]).toMatchObject({ role: 'user', content: 'hello', references });
		await flushPromises();
	});
});

describe('useAgentChatStream — interaction extensions', () => {
	let originalFetch: typeof fetch;
	let originalLocalStorage: typeof globalThis.localStorage | undefined;

	const suspendEvents: AgentSseEvent[] = [
		{ type: 'tool-call', toolCallId: 'tc-ext', toolName: 'ask_host', input: {} },
		{
			type: 'tool-call-suspended',
			payload: {
				toolCallId: 'tc-ext',
				runId: 'run-ext',
				toolName: 'ask_host',
				input: testCardSuspendPayload,
			},
		},
		{ type: 'done' },
	];

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		originalLocalStorage = globalThis.localStorage;
		vi.stubGlobal('localStorage', {
			getItem: vi.fn(() => ''),
		});
		getChatMessagesMock.mockReset();
		getTestChatMessagesMock.mockReset();
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		vi.stubGlobal('localStorage', originalLocalStorage);
		vi.restoreAllMocks();
	});

	it('maps a live suspension to the extension card and resolves it on resume', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(makeSseResponse(suspendEvents))
			.mockResolvedValueOnce(
				makeSseResponse([
					{
						type: 'tool-result',
						toolCallId: 'tc-ext',
						toolName: 'ask_host',
						output: { answer: 'yes' },
					},
					{ type: 'done' },
				]),
			);
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const hook = buildHook(undefined, { interactionExtensions: testInteractionExtensions });
		await hook.sendMessage('ask me');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value[1];
		expect(assistant.status).toBe('awaitingUser');
		expect(assistant.interactive).toEqual({
			toolCallId: 'tc-ext',
			toolName: INTERACTION_EXTENSION_TOOL_NAME,
			extensionKey: TEST_EXTENSION_KEY,
			input: { question: 'Continue?', tool: 'ask_host' },
			runId: 'run-ext',
		});

		await hook.resume({ runId: 'run-ext', toolCallId: 'tc-ext', resumeData: { answer: 'yes' } });

		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			'http://localhost:5678/projects/p1/agents/v2/a1/chat/resume',
			expect.objectContaining({
				body: JSON.stringify({
					runId: 'run-ext',
					toolCallId: 'tc-ext',
					resumeData: { answer: 'yes' },
				}),
			}),
		);
		const interactive = hook.messages.value[1].interactive;
		expect(interactive).toMatchObject({ extensionKey: TEST_EXTENSION_KEY });
		expect(interactive?.resolvedAt).toBeDefined();
		expect(interactive).not.toHaveProperty('resolvedValue');
	});

	it('does not map the suspension in a chat without the extension', async () => {
		globalThis.fetch = vi.fn(async () => makeSseResponse(suspendEvents)) as typeof fetch;

		const hook = buildHook();
		await hook.sendMessage('ask me');
		await flushPromises();
		await nextTick();

		const assistant = hook.messages.value[1];
		expect(assistant.toolCalls?.[0]).toMatchObject({ state: 'suspended', runId: 'run-ext' });
		expect(assistant.interactive).toBeUndefined();
		expect(assistant.status).not.toBe('awaitingUser');
	});

	it('restores an open extension card from history with its run id', async () => {
		getTestChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'm1',
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolName: 'ask_host',
							toolCallId: 'tc-ext',
							input: {},
							state: 'pending',
						},
					],
				},
			],
			openSuspensions: [
				{ toolCallId: 'tc-ext', runId: 'run-ext', suspendPayload: testCardSuspendPayload },
			],
		});

		const hook = buildHook(undefined, { interactionExtensions: testInteractionExtensions });
		await hook.loadHistory();

		const message = hook.messages.value.at(-1)!;
		expect(message.status).toBe('awaitingUser');
		expect(message.interactive).toMatchObject({
			toolName: INTERACTION_EXTENSION_TOOL_NAME,
			extensionKey: TEST_EXTENSION_KEY,
			runId: 'run-ext',
		});
	});

	it('drops simulation metadata that fails validation and keeps the tool call', async () => {
		const events = [
			{ type: 'execution-started', executionId: 'exec-sim-2', sessionId: 'thread-sim' },
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'call-email',
				toolName: 'gmail_send',
				input: { to: 'ana@example.com' },
			},
			{
				type: 'tool-result',
				toolCallId: 'call-email',
				toolName: 'gmail_send',
				output: { sent: true },
				// The reason does not belong to the route.
				simulation: { route: 'blocked', reason: 'served_from_world' },
			},
			{
				type: 'tool-call',
				toolCallId: 'call-slack',
				toolName: 'slack_post_message',
				input: { channel: '#support' },
			},
			{
				type: 'tool-result',
				toolCallId: 'call-slack',
				toolName: 'slack_post_message',
				output: { ok: true },
				simulation: { route: 'not_a_route' },
			},
			{ type: 'finish-step' },
		] as AgentSseEvent[];
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => makeSseResponse(events)),
		);
		const hook = buildHook('thread-sim');

		await hook.sendMessage('Send the refund email and notify Slack');
		await flushPromises();

		const assistant = hook.messages.value.find((m) => m.role === 'assistant');
		expect(assistant?.toolCalls).toHaveLength(2);
		for (const toolCall of assistant?.toolCalls ?? []) {
			expect(toolCall.state).toBe(TOOL_CALL_STATE.DONE);
			expect(toolCall.simulation).toBeUndefined();
		}
		expect(assistant?.toolCalls?.[0].output).toEqual({ sent: true });
	});
});

describe('useAgentChatStream — first message of a new session', () => {
	beforeEach(() => {
		pushListeners.length = 0;
		vi.stubGlobal('localStorage', { getItem: vi.fn(() => '') });
	});
	afterEach(() => vi.unstubAllGlobals());

	it('shows the message when it is sent and keeps it until its run starts', async () => {
		let stream!: ReturnType<typeof makeControllableSseResponse>;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				stream = makeControllableSseResponse([], init.signal ?? null);
				return stream.response;
			}),
		);
		// Before the run starts, the server holds the message in its queue, not in history.
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		getAgentChatQueueMock.mockResolvedValue({
			items: [{ id: 'q-1', message: 'Hello', createdAt: new Date().toISOString() }],
		});
		const hook = buildHook('thread-new', { newSession: ref(true) });

		const sending = hook.sendMessage('Hello');
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['Hello']);
		expect(hook.messagingState.value).toBe('waitingFirstChunk');

		stream.emit([{ type: 'message-queued', queueId: 'q-1', sessionId: 'thread-new' }]);
		await sending;
		await flushPromises();
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['Hello']);
		expect(hook.queuedMessages.value).toEqual([]);

		stream.emit([
			{
				type: 'execution-started',
				executionId: 'A',
				sessionId: 'thread-new',
				inputMessageIds: ['server-id'],
			},
		]);
		await flushPromises();
		expect(hook.messages.value).toEqual([
			expect.objectContaining({ id: 'server-id', content: 'Hello', executionId: 'A' }),
		]);
		stream.close([{ type: 'done', executionId: 'A' }]);
		hook.detachStream();
	});

	it('shows the message once when history holds its run before the run starts', async () => {
		let stream!: ReturnType<typeof makeControllableSseResponse>;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				stream = makeControllableSseResponse([], init.signal ?? null);
				return stream.response;
			}),
		);
		// The run starts on the server before its stream event reaches the chat.
		getChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'server-id',
					role: 'user',
					content: [{ type: 'text', text: 'Hello' }],
					executionId: 'A',
				},
			],
			openSuspensions: [],
			activeExecutionId: 'A',
		});
		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		const hook = buildHook('thread-new', { newSession: ref(true) });

		const sending = hook.sendMessage('Hello');
		stream.emit([{ type: 'message-queued', queueId: 'q-1', sessionId: 'thread-new' }]);
		await sending;
		await flushPromises();
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['Hello']);

		stream.emit([
			{
				type: 'execution-started',
				executionId: 'A',
				sessionId: 'thread-new',
				inputMessageIds: ['server-id'],
			},
		]);
		await flushPromises();
		expect(hook.messages.value).toEqual([
			expect.objectContaining({ id: 'server-id', content: 'Hello', executionId: 'A' }),
		]);
		stream.close([{ type: 'done', executionId: 'A' }]);
		hook.detachStream();
	});

	it('shows the message once when its run starts before the history refresh', async () => {
		let stream!: ReturnType<typeof makeControllableSseResponse>;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				stream = makeControllableSseResponse([], init.signal ?? null);
				return stream.response;
			}),
		);
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		const hook = buildHook('thread-new', { newSession: ref(true) });

		// Like the panel, an accepted send clears the credits stop, which rebuilds the list.
		const sending = hook.sendMessage('Hello', undefined, () =>
			hook.clearBudgetNotices(new Set(['budget.credits'])),
		);
		stream.emit([
			{ type: 'message-queued', queueId: 'q-1', sessionId: 'thread-new' },
			{
				type: 'execution-started',
				executionId: 'A',
				sessionId: 'thread-new',
				inputMessageIds: ['server-id'],
			},
		]);
		await sending;
		await flushPromises();
		expect(hook.messages.value).toEqual([
			expect.objectContaining({ id: 'server-id', content: 'Hello', executionId: 'A' }),
		]);
		stream.close([{ type: 'done', executionId: 'A' }]);
		hook.detachStream();
	});

	it('keeps an accepted message when the stream drops before its run starts', async () => {
		let stream!: ReturnType<typeof makeControllableSseResponse>;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				stream = makeControllableSseResponse([], init.signal ?? null);
				return stream.response;
			}),
		);
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		const queued = { id: 'q-1', message: 'Hello', createdAt: new Date().toISOString() };
		getAgentChatQueueMock.mockResolvedValue({ items: [queued] });
		const hook = buildHook('thread-new', { newSession: ref(true) });

		const sending = hook.sendMessage('Hello');
		stream.emit([{ type: 'message-queued', queueId: 'q-1', sessionId: 'thread-new' }]);
		await sending;
		await flushPromises();

		stream.close();
		await flushPromises();
		expect(hook.messages.value.map(({ content }) => content)).toEqual(['Hello']);
		expect(hook.queuedMessages.value).toEqual([]);
		expect(hook.messagingState.value).toBe('waitingFirstChunk');

		// The run starts on the server, and a push refresh brings its history.
		getChatMessagesMock.mockResolvedValue({
			messages: [
				{
					id: 'server-id',
					role: 'user',
					content: [{ type: 'text', text: 'Hello' }],
					executionId: 'A',
				},
			],
			openSuspensions: [],
			activeExecutionId: null,
		});
		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		for (const listener of [...pushListeners]) {
			listener({
				type: 'agentExecutionUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 'thread-new', executionId: 'A' },
			});
		}
		await flushPromises();

		expect(hook.messages.value).toEqual([
			expect.objectContaining({ id: 'server-id', content: 'Hello' }),
		]);
		expect(hook.messagingState.value).toBe('idle');
		hook.detachStream();
	});

	it('removes the message when the stream drops before the server accepts it', async () => {
		let stream!: ReturnType<typeof makeControllableSseResponse>;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url, init: RequestInit) => {
				stream = makeControllableSseResponse([], init.signal ?? null);
				return stream.response;
			}),
		);
		getChatMessagesMock.mockResolvedValue({
			messages: [],
			openSuspensions: [],
			activeExecutionId: null,
		});
		getAgentChatQueueMock.mockResolvedValue({ items: [] });
		const hook = buildHook('thread-new', { newSession: ref(true) });

		const sending = hook.sendMessage('Hello');
		stream.close();
		await sending;
		await flushPromises();

		expect(hook.messages.value).toEqual([]);
		expect(hook.messagingState.value).toBe('idle');
	});

	it.each([
		[
			'refuses a busy turn',
			() =>
				makeSseResponse([{ type: 'error', message: 'Busy', errorCode: 'turn_already_running' }]),
		],
		[
			'answers with an HTTP error',
			() => new Response(null, { status: 500, statusText: 'Server error' }),
		],
	] as const)('removes the message when the server %s', async (_case, response) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => response()),
		);
		const hook = buildHook('thread-new', { newSession: ref(true) });

		const sending = hook.sendMessage('Hello');
		expect(hook.messages.value).toHaveLength(1);
		await sending;
		await flushPromises();

		expect(hook.messages.value).toEqual([]);
		expect(hook.messagingState.value).toBe('idle');
	});

	it('attaches validated simulation metadata from live tool-result SSE events', async () => {
		const events: AgentSseEvent[] = [
			{ type: 'execution-started', executionId: 'exec-sim-1', sessionId: 'thread-sim' },
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'call-email',
				toolName: 'gmail_send',
				input: { to: 'ana@example.com', subject: 'Refund', body: 'Issued $42.' },
			},
			{
				type: 'tool-result',
				toolCallId: 'call-email',
				toolName: 'gmail_send',
				output: { sent: true },
				simulation: {
					route: 'simulated',
					reason: 'served_from_world',
					evidence: ['world_write'],
				},
			},
			{
				type: 'tool-call',
				toolCallId: 'call-slack',
				toolName: 'slack_post_message',
				input: { channel: '#support', text: 'Refund processed.' },
			},
			{
				type: 'tool-result',
				toolCallId: 'call-slack',
				toolName: 'slack_post_message',
				output: { ok: true },
				simulation: {
					route: 'simulated_made_up',
					reason: 'invented_by_llm',
				},
			},
			{ type: 'finish-step' },
		];
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => makeSseResponse(events)),
		);
		const hook = buildHook('thread-sim');

		await hook.sendMessage('Send the refund email and notify Slack');
		await flushPromises();

		const assistant = hook.messages.value.find((m) => m.role === 'assistant');
		expect(assistant?.toolCalls).toHaveLength(2);
		expect(assistant?.toolCalls?.[0].simulation).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_write'],
		});
		expect(assistant?.toolCalls?.[1].simulation).toEqual({
			route: 'simulated_made_up',
			reason: 'invented_by_llm',
		});
	});

	it('drops simulation metadata that fails validation on a live tool-result SSE event', async () => {
		const events = [
			{ type: 'execution-started', executionId: 'exec-sim-2', sessionId: 'thread-sim' },
			{ type: 'start-step' },
			{
				type: 'tool-call',
				toolCallId: 'call-email',
				toolName: 'gmail_send',
				input: { to: 'ana@example.com' },
			},
			{
				type: 'tool-result',
				toolCallId: 'call-email',
				toolName: 'gmail_send',
				output: { sent: true },
				simulation: { route: 'not-a-route', reason: 'served_from_world' },
			},
			{ type: 'finish-step' },
		] as unknown as AgentSseEvent[];
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => makeSseResponse(events)),
		);
		const hook = buildHook('thread-sim');

		await hook.sendMessage('Send the refund email');
		await flushPromises();

		const assistant = hook.messages.value.find((m) => m.role === 'assistant');
		expect(assistant?.toolCalls).toHaveLength(1);
		expect(assistant?.toolCalls?.[0].output).toEqual({ sent: true });
		expect(assistant?.toolCalls?.[0].simulation).toBeUndefined();
	});

	it('sends mode in the preview chat body when chatMode is set and omits it when undefined', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => makeSseResponse([{ type: 'done' }]));
		vi.stubGlobal('fetch', fetchMock);

		const chatMode = ref<'test' | 'live' | undefined>('test');
		const hook = buildHook('thread-mode-1', { chatMode });
		await hook.sendMessage('Run in test mode');
		await flushPromises();

		const readBody = (callIndex: number) => {
			const raw = fetchMock.mock.calls[callIndex]?.[1]?.body;
			return JSON.parse(typeof raw === 'string' ? raw : '') as Record<string, unknown>;
		};

		const firstBody = readBody(0);
		expect(firstBody.mode).toBe('test');

		chatMode.value = 'live';
		await hook.sendMessage('Run in live mode');
		await flushPromises();
		const secondBody = readBody(1);
		expect(secondBody.mode).toBe('live');

		chatMode.value = undefined;
		await hook.sendMessage('Flag off');
		await flushPromises();
		const thirdBody = readBody(2);
		expect('mode' in thirdBody).toBe(false);
	});
});
