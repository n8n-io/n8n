import { PromptCacheParamsError, type StreamChunk } from '@n8n/agents';
import type { AgentSseEvent } from '@n8n/api-types';
import { LoggerProxy } from 'n8n-workflow';
import { EventEmitter } from 'node:events';

import {
	emitChunkEvents,
	initSseStream,
	toChatErrorEvent,
	type FlushableResponse,
} from '../agent-sse-stream';
import {
	AgentExecutionInterruptedError,
	INTERRUPTED_REPLY_TEXT,
} from '../agent-execution-interrupted.error';
import { AgentN8nChatUnavailableError } from '../agent-n8n-chat-unavailable.error';
import { AgentTurnAlreadyRunningError } from '../agent-turn-already-running.error';
import type { SteeredMessageEvent } from '../types/agent-steering';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function* toAsyncIterable<T>(items: T[]): AsyncIterable<T> {
	for (const item of items) {
		yield item;
	}
}

async function collectEvents(chunks: StreamChunk[]): Promise<AgentSseEvent[]> {
	const events: AgentSseEvent[] = [];
	for await (const chunk of toAsyncIterable(chunks)) {
		emitChunkEvents(chunk, (event) => events.push(event));
	}
	return events;
}

function createResponse() {
	const socket = {
		setTimeout: vi.fn(),
		setNoDelay: vi.fn(),
		setKeepAlive: vi.fn(),
	};
	const res = Object.assign(new EventEmitter(), {
		setHeader: vi.fn(),
		flushHeaders: vi.fn(),
		write: vi.fn(),
		flush: vi.fn(),
		end: vi.fn(),
		socket,
		writableEnded: false,
		destroyed: false,
	}) as unknown as FlushableResponse;

	return { res, socket };
}

async function collectSerializedEvents(chunks: StreamChunk[]): Promise<AgentSseEvent[]> {
	const { res } = createResponse();
	const { send } = initSseStream(res);
	for await (const chunk of toAsyncIterable(chunks)) emitChunkEvents(chunk, send);

	const events = vi.mocked(res.write).mock.calls.flatMap(([payload]) => {
		if (typeof payload !== 'string' || !payload.startsWith('data: ')) return [];
		return [JSON.parse(payload.slice('data: '.length)) as AgentSseEvent];
	});
	res.emit('close');

	return events;
}

describe('agent-sse-stream — usage', () => {
	it('sends turn totals without internal usage metadata', async () => {
		const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120, cost: 0.01 };
		const events = await collectSerializedEvents([
			{
				type: 'usage',
				model: 'openai/test',
				usage: { ...usage, additionalMetadata: { internal: true } },
			},
			{ type: 'finish', finishReason: 'stop', usage },
		]);
		expect(events).toEqual([
			{ type: 'usage', usage },
			{ type: 'finish', finishReason: 'stop', usage },
		]);
	});

	it('keeps an unavailable price absent from the event', async () => {
		const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120 };
		expect(await collectSerializedEvents([{ type: 'usage', model: 'openai/test', usage }])).toEqual(
			[{ type: 'usage', usage }],
		);
	});
});

describe('agent-sse-stream — connection setup', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('configures the response to remain open through reverse proxies', () => {
		const { res, socket } = createResponse();

		initSseStream(res);

		expect(socket.setTimeout).toHaveBeenCalledWith(0);
		expect(socket.setNoDelay).toHaveBeenCalledWith(true);
		expect(socket.setKeepAlive).toHaveBeenCalledWith(true);
		expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache, no-transform');
		expect(res.write).toHaveBeenCalledWith(':ok\n\n');
		expect(res.flush).toHaveBeenCalled();
		res.emit('close');
	});

	it('writes an SSE heartbeat after 30 seconds of inactivity', () => {
		vi.useFakeTimers();
		const { res } = createResponse();
		initSseStream(res);
		vi.mocked(res.write).mockClear();
		vi.mocked(res.flush).mockClear();

		vi.advanceTimersByTime(29_999);
		expect(res.write).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(res.write).toHaveBeenCalledWith(':ping\n\n');
		expect(res.flush).toHaveBeenCalled();
	});

	it.each(['finish', 'close'])('stops the heartbeat after the response emits %s', (event) => {
		vi.useFakeTimers();
		const { res } = createResponse();
		initSseStream(res);
		vi.mocked(res.write).mockClear();

		res.emit(event);
		vi.advanceTimersByTime(30_000);

		expect(res.write).not.toHaveBeenCalled();
	});

	it('closes completed delivery without cancelling execution', () => {
		vi.useFakeTimers();
		const { res } = createResponse();
		const { close, abortSignal } = initSseStream(res);

		close();
		res.emit('close');
		vi.mocked(res.write).mockClear();
		vi.advanceTimersByTime(30_000);

		expect(abortSignal.aborted).toBe(false);
		expect(res.end).toHaveBeenCalledOnce();
		expect(res.write).not.toHaveBeenCalled();
	});

	it('sends a steered message and keeps delivery open for the next chunk', () => {
		const { res } = createResponse();
		const { onChunk, abortSignal, close } = initSseStream(res);
		const event: SteeredMessageEvent = {
			type: 'message-steered',
			queueId: '2',
			executionId: 'execution-1',
			message: {
				id: 'message-2',
				role: 'user',
				content: [{ type: 'text', text: 'Use the second option.' }],
				createdAt: '2026-09-29T11:00:00.000Z',
			},
		};

		onChunk(event);
		onChunk({ type: 'text-delta', id: 't-1', delta: 'hello' });

		expect(abortSignal.aborted).toBe(false);
		expect(res.end).not.toHaveBeenCalled();
		expect(res.write).toHaveBeenCalledWith(`data: ${JSON.stringify(event)}\n\n`);
		expect(res.write).toHaveBeenCalledWith(
			'data: {"type":"text-delta","id":"t-1","delta":"hello"}\n\n',
		);
		close();
	});

	it('closes delivery when an event cannot be serialized', () => {
		const { res } = createResponse();
		const { onChunk, abortSignal } = initSseStream(res);
		const circular: Record<string, unknown> = {};
		circular.self = circular;

		onChunk({
			type: 'tool-result',
			toolCallId: 'tc-1',
			toolName: 'lookup',
			output: circular,
		});

		expect(abortSignal.aborted).toBe(true);
		expect(res.end).toHaveBeenCalledOnce();
	});
});

// ---------------------------------------------------------------------------
// stringifyError — tested through emitChunkEvents
// ---------------------------------------------------------------------------

vi.mock(import('n8n-workflow'), async (importOriginal) => {
	const actual = await importOriginal();
	return { ...actual, LoggerProxy: { ...actual.LoggerProxy, warn: vi.fn() } };
});

describe('agent-sse-stream — stringifyError (via error chunk)', () => {
	it('extracts .message from an Error instance', async () => {
		const events = await collectEvents([{ type: 'error', error: new Error('something broke') }]);
		expect(events).toEqual([{ type: 'error', message: 'something broke' }]);
	});

	it('shows the "send it again" text for an interrupted turn, not the internal reason', async () => {
		const error = new AgentExecutionInterruptedError('Agent turn interrupted by shutdown');
		const events = await collectEvents([{ type: 'error', error }]);
		expect(events).toEqual([{ type: 'error', message: INTERRUPTED_REPLY_TEXT }]);
	});

	it('JSON-stringifies a plain object error', async () => {
		const error = { code: 'TIMEOUT', retryAfter: 30 };
		const events = await collectEvents([{ type: 'error', error }]);
		expect(events).toEqual([{ type: 'error', message: JSON.stringify(error, null, 2) }]);
	});

	it('prefixes a string with "Error: "', async () => {
		const events = await collectEvents([{ type: 'error', error: 'rate limit exceeded' }]);
		expect(events).toEqual([{ type: 'error', message: 'Error: rate limit exceeded' }]);
	});

	it('prefixes a number with "Error: "', async () => {
		const events = await collectEvents([{ type: 'error', error: 42 }]);
		expect(events).toEqual([{ type: 'error', message: 'Error: 42' }]);
	});

	it('falls back to "Unknown error" when JSON.stringify throws (circular ref)', async () => {
		const warn = vi.mocked(LoggerProxy.warn);
		warn.mockClear();
		const circular: Record<string, unknown> = {};
		circular.self = circular;

		const events = await collectEvents([{ type: 'error', error: circular }]);
		expect(events).toEqual([{ type: 'error', message: 'Unknown error' }]);
		expect(warn).toHaveBeenCalledExactlyOnceWith('Failed to stringify agent streaming error');
	});

	it('handles null via JSON.stringify (typeof null === "object")', async () => {
		const events = await collectEvents([{ type: 'error', error: null }]);
		// null passes the typeof === 'object' branch → JSON.stringify(null) = 'null'
		expect(events).toEqual([{ type: 'error', message: 'null' }]);
	});

	it('surfaces the n8n Connect gateway message from an ai-sdk error responseBody', async () => {
		const responseBody = JSON.stringify({
			error: {
				message:
					"n8n Connect doesn't currently support this operation. Switch to using your own credential to continue.",
				type: 'ai_gateway_request_error',
			},
		});
		const error = Object.assign(new Error('Bad Request'), { responseBody });

		const events = await collectEvents([{ type: 'error', error }]);

		expect(events).toEqual([
			{
				type: 'error',
				message:
					"n8n Connect doesn't currently support this operation. Switch to using your own credential to continue.",
			},
		]);
	});

	it('shows the prompt caching guidance instead of the provider body on its cause', async () => {
		const responseBody = JSON.stringify({
			error: { message: "bedrock does not support parameters: ['prompt_cache_key']" },
		});
		const error = new PromptCacheParamsError(
			Object.assign(new Error('Bad Request'), { responseBody }),
		);

		const events = await collectEvents([{ type: 'error', error }]);

		expect(events).toEqual([
			{
				type: 'error',
				message:
					"This model endpoint doesn't accept prompt caching parameters. Turn off Prompt caching in the agent's settings.",
			},
		]);
	});

	it('surfaces the gateway message when the ai-sdk error is wrapped in error.cause', async () => {
		const responseBody = JSON.stringify({
			error: { message: 'Switch to using your own credential to continue.', type: 'x' },
		});
		const inner = Object.assign(new Error('Bad Request'), { responseBody });
		const wrapped = new Error('Bad Request', { cause: inner });

		const events = await collectEvents([{ type: 'error', error: wrapped }]);

		expect(events).toEqual([
			{ type: 'error', message: 'Switch to using your own credential to continue.' },
		]);
	});
});

describe('agent-sse-stream — stream completion', () => {
	it('forwards model check lifecycle events', async () => {
		const events = await collectEvents([
			{ type: 'model-input-check-start' },
			{ type: 'model-input-check-end' },
			{ type: 'model-output-check-start' },
			{ type: 'model-output-check-end' },
		]);

		expect(events).toEqual([
			{ type: 'model-input-check-start' },
			{ type: 'model-input-check-end' },
			{ type: 'model-output-check-start' },
			{ type: 'model-output-check-end' },
		]);
	});

	it('forwards the reasoning lifecycle with block ids and deltas', async () => {
		const events = await collectEvents([
			{ type: 'reasoning-start', id: 'reasoning-1' },
			{ type: 'reasoning-delta', id: 'reasoning-1', delta: 'Check the inputs.' },
			{ type: 'reasoning-end', id: 'reasoning-1' },
		]);

		expect(events).toEqual([
			{ type: 'reasoning-start', id: 'reasoning-1' },
			{ type: 'reasoning-delta', id: 'reasoning-1', delta: 'Check the inputs.' },
			{ type: 'reasoning-end', id: 'reasoning-1' },
		]);
	});

	it.each(['stop', 'cancelled'] as const)('forwards the %s finish reason', async (finishReason) => {
		const events = await collectEvents([
			{ type: 'text-delta', id: 't-1', delta: 'hello' },
			{ type: 'text-end', id: 't-1' },
			{
				type: 'finish',
				finishReason,
				usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
			},
		]);

		expect(events).toEqual([
			{ type: 'text-delta', id: 't-1', delta: 'hello' },
			{ type: 'text-end', id: 't-1' },
			{
				type: 'finish',
				finishReason,
				usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
			},
		]);
	});

	it('forwards the guardrail code when a hook stopped the run', async () => {
		const events = await collectEvents([
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
		]);

		expect(events).toEqual([
			{ type: 'finish', finishReason: 'guardrail', guardrail: { code: 'budget.session' } },
		]);
	});

	it('maps every suspension chunk', async () => {
		const chunks: StreamChunk[] = [
			{
				type: 'tool-call-suspended',
				runId: 'run-1',
				toolCallId: 'tc-1',
				toolName: 'agent_builder_ask_questions',
				suspendPayload: { question: 'First question' },
			},
			{
				type: 'tool-call-suspended',
				runId: 'run-1',
				toolCallId: 'tc-2',
				toolName: 'agent_builder_ask_questions',
				suspendPayload: { question: 'Second question' },
			},
			{ type: 'finish', finishReason: 'other' },
		];
		const events = await collectEvents(chunks);

		expect(events).toEqual([
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-1',
					runId: 'run-1',
					toolName: 'agent_builder_ask_questions',
					input: { question: 'First question' },
				},
			},
			{
				type: 'tool-call-suspended',
				payload: {
					toolCallId: 'tc-2',
					runId: 'run-1',
					toolName: 'agent_builder_ask_questions',
					input: { question: 'Second question' },
				},
			},
			{ type: 'finish', finishReason: 'other' },
		]);
	});
});

describe('agent-sse-stream — warning chunks', () => {
	it('forwards warning chunks as non-fatal warning SSE events', async () => {
		const events = await collectEvents([
			{
				type: 'warning',
				message: 'fetch failed',
				code: 'mcp_connection_failed',
				source: 'mcp',
				server: 'dead',
			},
		]);

		expect(events).toEqual([
			{
				type: 'warning',
				message: 'fetch failed',
				code: 'mcp_connection_failed',
				source: 'mcp',
				server: 'dead',
			},
		]);
	});

	it('omits optional warning fields when absent', async () => {
		const events = await collectEvents([{ type: 'warning', message: 'something' }]);
		expect(events).toEqual([{ type: 'warning', message: 'something' }]);
	});
});

describe('agent-sse-stream — tool execution lifecycle chunks', () => {
	it('forwards tool-execution-start with its server startTime', async () => {
		const events = await collectEvents([
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-1',
				toolName: 'delegate_subagent',
				startTime: 1_000,
			},
		]);

		expect(events).toEqual([
			{
				type: 'tool-execution-start',
				toolCallId: 'tc-1',
				toolName: 'delegate_subagent',
				startTime: 1_000,
			},
		]);
	});

	it('forwards tool-execution-end with its server endTime', async () => {
		const events = await collectEvents([
			{
				type: 'tool-execution-end',
				toolCallId: 'tc-1',
				toolName: 'delegate_subagent',
				isError: false,
				endTime: 1_014,
			},
		]);

		expect(events).toEqual([
			{
				type: 'tool-execution-end',
				toolCallId: 'tc-1',
				toolName: 'delegate_subagent',
				isError: false,
				endTime: 1_014,
			},
		]);
	});

	it('preserves successful structured tool output across SSE serialization', async () => {
		const events = await collectSerializedEvents([
			{
				type: 'tool-result',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				output: { records: 2 },
			},
		]);

		expect(events).toEqual([
			{
				type: 'tool-result',
				toolCallId: 'tc-1',
				toolName: 'lookup',
				output: { records: 2 },
			},
		]);
	});

	it('normalizes native Error tool failures across SSE serialization', async () => {
		// Regression coverage for AGENT-618: native Error properties must survive the wire format.
		const events = await collectSerializedEvents([
			{
				type: 'tool-result',
				toolCallId: 'tc-1',
				toolName: 'write_records',
				output: new Error('Column "status" no longer exists'),
				isError: true,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-2',
				toolName: 'write_records',
				output: new Error('Column "owner" no longer exists'),
				isError: true,
			},
		]);

		expect(events).toEqual([
			{
				type: 'tool-result',
				toolCallId: 'tc-1',
				toolName: 'write_records',
				output: 'Column "status" no longer exists',
				isError: true,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-2',
				toolName: 'write_records',
				output: 'Column "owner" no longer exists',
				isError: true,
			},
		]);
	});

	it('scrubs secrets from every failed tool output across SSE serialization', async () => {
		const apiKey = `sk-${'a'.repeat(20)}`;
		const events = await collectSerializedEvents([
			{
				type: 'tool-result',
				toolCallId: 'tc-error',
				toolName: 'write_records',
				output: new Error('Request failed with password=hunter2'),
				isError: true,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-string',
				toolName: 'write_records',
				output: 'Request failed with password=hunter2',
				isError: true,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-object',
				toolName: 'write_records',
				output: { message: 'Request failed', detail: apiKey },
				isError: true,
			},
		]);

		expect(events).toEqual([
			{
				type: 'tool-result',
				toolCallId: 'tc-error',
				toolName: 'write_records',
				output: 'Request failed with [REDACTED]',
				isError: true,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-string',
				toolName: 'write_records',
				output: 'Error: Request failed with [REDACTED]',
				isError: true,
			},
			{
				type: 'tool-result',
				toolCallId: 'tc-object',
				toolName: 'write_records',
				output: '{\n  "message": "Request failed",\n  "detail": "[REDACTED]"\n}',
				isError: true,
			},
		]);
	});
});

describe('agent-sse-stream — toChatErrorEvent', () => {
	it.each([
		[new AgentTurnAlreadyRunningError(), 'turn_already_running'],
		[new AgentN8nChatUnavailableError(), 'agent_unavailable'],
		[new Error('boom'), undefined],
	] as const)('maps %s to errorCode %s', (error, errorCode) => {
		expect(toChatErrorEvent(error, 'fallback')).toEqual({
			type: 'error',
			message: error.message,
			...(errorCode && { errorCode }),
		});
	});

	it('shows the chat platforms reply for an interrupted turn, also when the runtime wrapped it', () => {
		const interrupted = new AgentExecutionInterruptedError(
			'Agent execution stopped because n8n shut down',
		);
		const wrapped = new Error('This operation was aborted', { cause: interrupted });

		for (const error of [interrupted, wrapped]) {
			expect(toChatErrorEvent(error, 'fallback')).toEqual({
				type: 'error',
				message: INTERRUPTED_REPLY_TEXT,
			});
		}
	});
});

it('scrubs secrets from the error message it sends to the client', () => {
	const event = toChatErrorEvent(
		new Error('Request failed: Authorization: Bearer sk-abcdef1234567890abcdef1234567890'),
		'fallback',
	);
	expect(event.type === 'error' && event.message).not.toContain(
		'sk-abcdef1234567890abcdef1234567890',
	);
});

describe('agent-sse-stream — subagent-chunk', () => {
	it('forwards allowlisted subagent-chunk events with parentToolCallId', async () => {
		const events = await collectEvents([
			{
				type: 'subagent-chunk',
				taskName: 'research',
				taskPath: '/root/research_0',
				parentToolCallId: 'tc-parent',
				chunk: { type: 'text-delta', id: 't-1', delta: 'hello' },
			},
		]);

		expect(events).toEqual([
			{
				type: 'subagent-chunk',
				parentToolCallId: 'tc-parent',
				taskPath: '/root/research_0',
				chunk: { type: 'text-delta', id: 't-1', delta: 'hello' },
			},
		]);
	});

	it('drops subagent-chunk events without parentToolCallId', async () => {
		const events = await collectEvents([
			{
				type: 'subagent-chunk',
				taskName: 'research',
				taskPath: '/root/research_0',
				chunk: { type: 'text-delta', id: 't-1', delta: 'hello' },
			},
		]);

		expect(events).toEqual([]);
	});
});

describe('emitChunkEvents — test runs', () => {
	it('sends the route of a simulated tool call with its result', () => {
		const events: AgentSseEvent[] = [];

		emitChunkEvents(
			{
				type: 'tool-result',
				toolCallId: 'tc-1',
				toolName: 'Send_Slack',
				output: { ok: true },
				simulation: { route: 'blocked', reason: 'unsupported_by_simulator', detail: 'No Slack' },
			},
			(event) => events.push(event),
		);

		expect(events).toEqual([
			expect.objectContaining({
				type: 'tool-result',
				toolCallId: 'tc-1',
				output: { ok: true },
				simulation: { route: 'blocked', reason: 'unsupported_by_simulator', detail: 'No Slack' },
			}),
		]);
	});
});
